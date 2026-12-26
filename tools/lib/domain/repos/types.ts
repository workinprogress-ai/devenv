// domain/repos/types.ts - Repository type configuration model (zod rewrite
// of repo-types.bash, the jq/yq-heaviest bash lib). Reads
// tools/config/repo-types.yaml through a bounded YAML-subset parser, exposes
// the typed getters, validate/detect, ruleset stamping, and the configure-*
// appliers the repo-create/repo-update-config tools consume.
//
// Dependency direction: domain → core + providers (never ui).

import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { logError, logInfo, logWarn } from "../../core/logging.ts";
import { configGetRaw } from "../../core/config.ts";
import {
  orgMergePolicyGet,
  orgMergePolicySet,
  orgRulesetsList,
  orgRulesetCreate,
  orgRulesetUpdate,
} from "../../providers/facade/org.ts";
import { pipelinesCheckNames } from "../../providers/facade/pipelines.ts";
import type { MergePolicyChange, SelfMerge } from "../../providers/merge-policy.ts";
import {
  reposApplySettings,
  reposTeamPut,
  reposCollaboratorPut,
} from "../../providers/facade/repos.ts";
import { ProviderError } from "../../providers/provider-core.ts";
import { errorMessage } from "../../core/logging.ts";
import { diskTempBase } from "../../core/temp-dir.ts";

/** A settings verb's boolean outcome, with the provider's own refusal (a
 * ProviderError such as "not supported on provider 'azure'") reported as a
 * warning and a false result — the same failure channel a rejected write
 * uses. Anything else is a defect and propagates. */
async function settingOutcome(call: () => Promise<boolean>): Promise<boolean> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof ProviderError) {
      logWarn(err.message);
      return false;
    }
    throw err;
  }
}

async function applySettings(
  fullName: string,
  input: Parameters<typeof reposApplySettings>[1],
): ReturnType<typeof reposApplySettings> {
  const result = await reposApplySettings(fullName, input);
  for (const skipped of result.skipped) logWarn(`${skipped.setting} skipped: ${skipped.reason}`);
  for (const failed of result.failed) logWarn(`${failed.setting} failed: ${failed.message}`);
  return result;
}

/** The repo-creation readiness decision (the two-stage parity probe):
 * ready only when BOTH tree counts are known and equal — null (a truncated
 * or failed probe) never counts as ready. repo-create's waitForRepoReady
 * loops on this. */
export function repoTreeParityReady(newCount: number | null, templateCount: number | null): boolean {
  return newCount !== null && templateCount !== null && newCount === templateCount;
}

// ---------------------------------------------------------------------------
// Config model (zod)
// ---------------------------------------------------------------------------

export const AccessEntrySchema = z.object({
  name: z.string().min(1),
  type: z.enum(["team", "user"]).default("team"),
  permission: z.string().min(1),
});

export const RepoTypeSchema = z.object({
  description: z.string().default("No description"),
  template: z.string().nullish(),
  naming_pattern: z.string().default(""),
  naming_example: z.string().default("name.example"),
  isTemplate: z.boolean().default(false),
  docs_first: z.boolean().default(false),
  mainBranch: z.string().default("master"),
  rulesetConfigFile: z.string().nullish(),
  // Unset is not `false`: it leaves the ruleset file's own rules alone.
  allowSelfMerge: z.boolean().nullish(),
  requiredChecks: z.array(z.string().min(1)).nullish(),
  post_creation_script: z.string().nullish().default(""),
  delete_post_creation_script: z.boolean().default(true),
  post_creation_commit_handling: z.enum(["none", "amend", "new"]).default("none"),
  allowedMergeTypes: z.array(z.enum(["merge", "squash", "rebase"])).default(["merge"]),
  deletePRBranchOnMerge: z.boolean().default(true),
  hasWiki: z.boolean().default(false),
  hasIssues: z.boolean().default(true),
  hasDiscussions: z.boolean().default(false),
  hasProjects: z.boolean().default(false),
  allowAutoMerge: z.boolean().default(true),
  allowUpdateBranch: z.boolean().default(true),
  allowForking: z.boolean().default(false),
  squashMergeCommitTitle: z.string().default("PR_TITLE"),
  squashMergeCommitMessage: z.string().default("COMMIT_MESSAGES"),
  access: z.array(AccessEntrySchema).default([]),
});

export const RepoTypesConfigSchema = z.object({
  types: z.record(z.string(), RepoTypeSchema),
});

export type AccessEntry = z.infer<typeof AccessEntrySchema>;
export type RepoType = z.infer<typeof RepoTypeSchema>;
export type RepoTypesConfig = z.infer<typeof RepoTypesConfigSchema>;

// ---------------------------------------------------------------------------
// Bounded YAML-subset parser (repo-types.yaml is org-authored, fixed shape:
// nested maps, block lists of scalars and of flat maps; no anchors, no
// multi-line scalars, no flow collections beyond empty).
// ---------------------------------------------------------------------------

type YamlValue = string | boolean | number | null | YamlValue[] | { [k: string]: YamlValue };

interface Line {
  indent: number;
  text: string;
}

function yamlLines(raw: string): Line[] {
  const out: Line[] = [];
  for (const line of raw.split("\n")) {
    if (/^\s*(#|$)/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    out.push({ indent, text: stripInlineComment(line.trim()) });
  }
  return out;
}

/** Strip a trailing ` # comment` outside quotes (bash yq tolerated these
 * inline; the config carries them). */
function stripInlineComment(text: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" && !inDouble) inSingle = !inSingle;
    else if (c === '"' && !inSingle) inDouble = !inDouble;
    else if (c === "#" && !inSingle && !inDouble && i > 0 && text[i - 1] === " ") {
      return text.slice(0, i).trimEnd();
    }
  }
  return text;
}

function parseScalar(text: string): YamlValue {
  if (text === "" || text === "null" || text === "~") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "[]") return [];
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^-?\d+\.\d+$/.test(text)) return Number(text);
  const q = text[0];
  if ((q === '"' || q === "'") && text.endsWith(q)) return text.slice(1, -1);
  return text;
}

function parseBlock(lines: Line[], pos: { i: number }, indent: number): YamlValue {
  if (pos.i >= lines.length) return null;
  const first = lines[pos.i];
  if (first === undefined) return null;
  if (first.text.startsWith("- ") || first.text === "-") {
    // Block list
    const arr: YamlValue[] = [];
    while (pos.i < lines.length) {
      const line = lines[pos.i];
      if (line === undefined || line.indent < indent || !(line.text.startsWith("- ") || line.text === "-")) break;
      const rest = line.text === "-" ? "" : line.text.slice(2);
      if (rest === "") {
        pos.i++;
        const next = lines[pos.i];
        arr.push(next !== undefined && next.indent > line.indent ? parseBlock(lines, pos, next.indent) : null);
      } else if (/^[^:\s"']+:(\s|$)/.test(rest)) {
        // Inline first key of a map item; subsequent keys sit at indent+2.
        const itemIndent = line.indent + 2;
        const map: { [k: string]: YamlValue } = {};
        const kv = rest.indexOf(":");
        const k = rest.slice(0, kv);
        const v = rest.slice(kv + 1).trim();
        if (v === "") {
          pos.i++;
          map[k] = parseBlock(lines, pos, line.indent + 2);
        } else {
          map[k] = parseScalar(v);
          pos.i++;
        }
        while (pos.i < lines.length) {
          const sub = lines[pos.i];
          if (sub === undefined || sub.indent < itemIndent) break;
          const sk = sub.text.indexOf(":");
          if (sk === -1) break;
          const key = sub.text.slice(0, sk);
          const sv = sub.text.slice(sk + 1).trim();
          if (sv === "") {
            pos.i++;
            map[key] = parseBlock(lines, pos, sub.indent + 1);
          } else {
            map[key] = parseScalar(sv);
            pos.i++;
          }
        }
        arr.push(map);
      } else {
        arr.push(parseScalar(rest));
        pos.i++;
      }
    }
    return arr;
  }
  // Map
  const map: { [k: string]: YamlValue } = {};
  while (pos.i < lines.length) {
    const line = lines[pos.i];
    if (line === undefined || line.indent < indent) break;
    const sk = line.text.indexOf(":");
    if (sk === -1) {
      pos.i++;
      continue;
    }
    const key = line.text.slice(0, sk);
    const sv = line.text.slice(sk + 1).trim();
    if (sv === "") {
      pos.i++;
      // Child block: its indent is whatever the next line actually carries
      // (2-space steps are conventional, not guaranteed).
      const next = lines[pos.i];
      map[key] = next !== undefined && next.indent > line.indent
        ? parseBlock(lines, pos, next.indent)
        : null;
    } else {
      map[key] = parseScalar(sv);
      pos.i++;
    }
  }
  return map;
}

/** Parse the bounded YAML subset; throws naming the failure on shapes the
 * parser does not cover (fail loud — the config is org-authored). */
export function parseYamlSubset(raw: string): YamlValue {
  const lines = yamlLines(raw);
  const pos = { i: 0 };
  return parseBlock(lines, pos, 0);
}

// ---------------------------------------------------------------------------
// Config loading
// ---------------------------------------------------------------------------

/** The repo-types config path: explicit override → REPO_TYPES_CONFIG →
 * the default tools/config/repo-types.yaml. */
export function repoTypesConfigPath(override?: string, devenvTools?: string): string {
  if (override !== undefined && override !== "") return override;
  const env = process.env.REPO_TYPES_CONFIG ?? "";
  if (env !== "") return env;
  return join(devenvTools ?? toolsRootFallback(), "config", "repo-types.yaml");
}

function toolsRootFallback(): string {
  // scripts/x.ts → tools (the module's own tools root, self-root contract).
  return join(import.meta.dirname ?? ".", "..", "..");
}

/** Load and validate the repo types config. Throws on a missing file or a
 * shape violation (zod names the path). `devenvTools` resolves the default
 * config location when no explicit path/env override applies. */
export function loadRepoTypesConfig(configPath?: string, devenvTools?: string): RepoTypesConfig {
  const path = repoTypesConfigPath(configPath, devenvTools);
  if (!existsSync(path)) {
    throw new Error(`Repo types config not found: ${path}`);
  }
  const parsed = RepoTypesConfigSchema.parse(parseYamlSubset(readFileSync(path, "utf8")));
  return parsed;
}

// ---------------------------------------------------------------------------
// Getters (typed over the parsed config; defaults live in the schema)
// ---------------------------------------------------------------------------

export function getType(repoType: string, config: RepoTypesConfig): RepoType | undefined {
  return config.types[repoType];
}

export const getTypeMainBranch = (t: RepoType): string => t.mainBranch;
export const getTypeTemplate = (t: RepoType): string | null => t.template ?? null;
export const getTypeRulesetConfigFile = (t: RepoType): string | null => t.rulesetConfigFile ?? null;
export const getTypeAllowedMergeTypes = (t: RepoType): string[] => t.allowedMergeTypes;
export const getTypeIsTemplate = (t: RepoType): boolean => t.isTemplate;
export const getTypeDocsFirst = (t: RepoType): boolean => t.docs_first;
export const getTypePostCreationScript = (t: RepoType): string => t.post_creation_script ?? "";
export const getTypeDeletePostCreationScript = (t: RepoType): boolean => t.delete_post_creation_script;
export const getTypePostCreationCommitHandling = (t: RepoType): string => t.post_creation_commit_handling;
export const getTypeDescription = (t: RepoType): string => t.description;
export const getTypeNamingPattern = (t: RepoType): string => t.naming_pattern;
export const getTypeNamingExample = (t: RepoType): string => t.naming_example;
export const getTypeDeletePrBranchOnMerge = (t: RepoType): boolean => t.deletePRBranchOnMerge;
export const getTypeHasWiki = (t: RepoType): boolean => t.hasWiki;
export const getTypeHasIssues = (t: RepoType): boolean => t.hasIssues;
export const getTypeHasDiscussions = (t: RepoType): boolean => t.hasDiscussions;
export const getTypeHasProjects = (t: RepoType): boolean => t.hasProjects;
export const getTypeAllowAutoMerge = (t: RepoType): boolean => t.allowAutoMerge;
export const getTypeAllowUpdateBranch = (t: RepoType): boolean => t.allowUpdateBranch;
export const getTypeAllowForking = (t: RepoType): boolean => t.allowForking;
export const getTypeSquashMergeCommitTitle = (t: RepoType): string => t.squashMergeCommitTitle;
export const getTypeSquashMergeCommitMessage = (t: RepoType): string => t.squashMergeCommitMessage;
export const getTypeAccess = (t: RepoType): AccessEntry[] => t.access;

// ---------------------------------------------------------------------------
// Validate / detect
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// template_repo stamping (.repo/update-config.json)
// ---------------------------------------------------------------------------

/** The template_repo value a newly created repo's .repo/update-config.json
 * must carry: the type's template for instances, or the repo's own name for
 * type `template` (type-templates self-point). Empty string means the type
 * has no template and no self-pointer applies — nothing to stamp. */
export function resolveTemplateStamp(
  repoName: string,
  repoType: string,
  config: RepoTypesConfig,
): string {
  const type = config.types[repoType];
  if (type === undefined) return "";
  if (type.isTemplate) return repoName;
  return type.template ?? "";
}

/** Stamp .repo/update-config.json's template_repo in a freshly cloned repo.
 * Returns true when the stamp was written; false when there is nothing to
 * stamp (type without a template, or no .repo/update-config.json in the
 * clone — plain types) — a skip, never an error. A malformed config file is
 * an error: the file exists and must stay machine-writable. */
export function stampTemplateRepo(
  repoDir: string,
  repoName: string,
  repoType: string,
  config: RepoTypesConfig,
): boolean {
  const stamp = resolveTemplateStamp(repoName, repoType, config);
  const configPath = join(repoDir, ".repo", "update-config.json");
  if (stamp === "" || !existsSync(configPath)) return false;

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (err) {
    throw new Error(`update-config.json is not valid JSON: ${errorMessage(err)}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("update-config.json must be a JSON object");
  }
  const value = (raw as { template_repo?: unknown }).template_repo;
  if (typeof value !== "string") {
    throw new Error("update-config.json is missing the template_repo key");
  }
  if (value === stamp) return false; // already correct — nothing to write

  writeFileSync(
    configPath,
    `${JSON.stringify({ template_repo: stamp }, null, 4)}\n`,
  );
  return true;
}

// ---------------------------------------------------------------------------
// Validate / detect
// ---------------------------------------------------------------------------

/** Enforce a repo name against its type's naming pattern (owner/repo form is
 * accepted; the repo segment is matched). Throws naming the violation. */
export function validateRepoType(repoName: string, repoType: string, config: RepoTypesConfig): void {
  if (repoType === "none") return;
  const type = config.types[repoType];
  if (type === undefined || type.naming_pattern === "") {
    logError(`Unknown repository type '${repoType}'`);
    logInfo("Valid types:");
    for (const key of Object.keys(config.types)) console.error(`  ${key}`);
    throw new Error(`Unknown repository type '${repoType}'`);
  }
  const extracted = repoName.includes("/") ? (repoName.split("/").pop() ?? repoName) : repoName;
  if (!new RegExp(type.naming_pattern).test(extracted)) {
    logError(`Repository name '${extracted}' does not match pattern for type '${repoType}'`);
    logInfo(`Expected pattern: ${type.naming_example}`);
    throw new Error(`Repository name '${extracted}' does not match pattern for type '${repoType}'`);
  }
}

/** Detect the repo type by matching the name against each type's pattern.
 * Returns the type key, or null when nothing matches (silent mode). */
export function detectRepoType(fullName: string, config: RepoTypesConfig): string | null {
  const repoName = fullName.includes("/") ? (fullName.split("/").pop() ?? fullName) : fullName;
  for (const [key, type] of Object.entries(config.types)) {
    if (type.naming_pattern !== "" && new RegExp(type.naming_pattern).test(repoName)) return key;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Ruleset stamping
// ---------------------------------------------------------------------------

/** Token-replacement over every string in the ruleset template, one pass:
 * {{owner}}, {{repo_name}}, {{email_domain}}, {{type_name}},
 * {{type_description}}. Unknown tokens are left as written; substituted
 * values are never re-expanded. An empty email_domain drops the
 * email-pattern rules (they would read ends_with "@" and reject every
 * author). */
export function buildRulesetPayload(
  template: string,
  tokens: { repo_name: string; owner: string; email_domain: string; type_name: string; type_description: string },
): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(template);
  } catch (err) {
    logWarn(`Ruleset template did not produce valid JSON: ${errorMessage(err)}`);
    return "{}";
  }
  const named: Record<string, string> = {
    owner: tokens.owner,
    repo_name: tokens.repo_name,
    email_domain: tokens.email_domain,
    type_name: tokens.type_name,
    type_description: tokens.type_description,
  };
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = walk(val);
      return out;
    }
    if (typeof v === "string") {
      return v.replace(/\{\{([a-z_]+)\}\}/g, (match, k: string) => named[k] ?? match);
    }
    return v;
  };
  const payload: unknown = walk(parsed);
  if (tokens.email_domain === "" && payload !== null && typeof payload === "object") {
    const obj = payload as { rules?: unknown };
    if (Array.isArray(obj.rules)) {
      obj.rules = obj.rules.filter((r) => {
        const ruleType = (r as { type?: unknown })?.type;
        return typeof ruleType === "string" && !ruleType.includes("email_pattern");
      });
    }
  }
  try {
    return JSON.stringify(payload);
  } catch {
    return "{}";
  }
}

/** Outcome of applying a type's ruleset. `applied` is true only when a
 * ruleset was really created or updated; every reason it was not goes in
 * `failures` (an empty `failures` with `applied: false` means the type
 * configures no ruleset, so there was nothing to do). */
export interface RulesetsResult {
  applied: boolean;
  failures: string[];
}

/** Options shared by the configure appliers. `dryRun` reports every setting
 * that would be applied and writes nothing (read-only lookups still run).
 * `selfMerge` is an explicit merge setting, which wins over the repository's
 * present one and the type's. */
export interface ConfigureOptions {
  dryRun?: boolean;
  selfMerge?: SelfMerge;
}

/** Split `gh api --paginate` output into its records. A paginated list prints
 * one JSON array per page back to back (`[..][..]`), which is not one valid
 * JSON document; a single page parses directly. Throws on malformed output. */
export function parsePaginatedArrays(text: string): unknown[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  try {
    const whole = JSON.parse(trimmed) as unknown;
    if (Array.isArray(whole)) return whole;
  } catch {
    // fall through to the page scanner
  }
  const records: unknown[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[" || ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "]" || ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        const page = JSON.parse(trimmed.slice(start, i + 1)) as unknown;
        if (!Array.isArray(page)) throw new Error("ruleset list page is not an array");
        records.push(...page);
        start = -1;
      }
    } else if (depth === 0 && !/\s/.test(ch)) {
      throw new Error("unexpected text between ruleset list pages");
    }
  }
  if (depth !== 0) throw new Error("truncated ruleset list");
  return records;
}

/** The type's required checks that the repository really has. Requiring a
 * check nothing reports would leave every pull request waiting, so a missing
 * one is left out with a warning. `present` names the checks required now; one
 * the type does not list is named too. Undefined when the type sets no list. */
async function requiredChecksFor(fullName: string, type: RepoType | undefined, present: string[]): Promise<string[] | undefined> {
  const wanted = type?.requiredChecks ?? undefined;
  const unlisted = wanted === undefined ? [] : present.filter((name) => !wanted.includes(name));
  if (unlisted.length > 0) {
    logWarn(`${fullName} requires checks its type does not list, so they may stop being required: ${unlisted.join(", ")}`);
  }
  if (wanted === undefined || wanted.length === 0) return wanted;
  const available = await pipelinesCheckNames(fullName);
  const missing = wanted.filter((name) => !available.includes(name));
  if (missing.length > 0) {
    logWarn(`${fullName} does not report these checks on every pull request, so they are not required: ${missing.join(", ")}`);
  }
  return wanted.filter((name) => available.includes(name));
}

function logMergePolicy(fullName: string, change: MergePolicyChange, present: string[], dryRun: boolean): void {
  const checks = change.requiredChecks;
  logInfo(
    `${dryRun ? "[dry-run] would set" : "Setting"} merge policy on ${fullName}: self-merge ${change.selfMerge ?? "unchanged"}, required checks ${checks === undefined ? "unchanged" : checks.join(", ") || "none"}`,
  );
  if (change.selfMerge === "allowed" && (checks ?? present).length === 0) {
    logWarn(`${fullName} requires no checks: an author can merge a failing build`);
  }
}

/** Change only the merge policy of a repository that is already protected:
 * self-merge when `opts.selfMerge` is given, and the type's required checks.
 * An unprotected repository is reported and left alone. */
export async function configureMergePolicyOnly(
  fullName: string,
  type: RepoType | undefined,
  opts: ConfigureOptions = {},
): Promise<RulesetsResult> {
  try {
    const current = await orgMergePolicyGet(fullName);
    if (!current.protected) {
      logWarn(`${fullName} has no protection of its own on its default branch; nothing was changed`);
      return { applied: false, failures: [] };
    }
    const requiredChecks = await requiredChecksFor(fullName, type, current.requiredChecks);
    const change: MergePolicyChange = {
      ...(opts.selfMerge !== undefined ? { selfMerge: opts.selfMerge } : {}),
      ...(requiredChecks !== undefined ? { requiredChecks } : {}),
    };
    if (Object.keys(change).length === 0) {
      logWarn(`${fullName}: no merge flag and no required checks for its type; nothing to change`);
      return { applied: false, failures: [] };
    }
    logMergePolicy(fullName, change, current.requiredChecks, opts.dryRun === true);
    const set = await orgMergePolicySet(fullName, change, { dryRun: opts.dryRun === true });
    if (set.ok) return { applied: opts.dryRun !== true, failures: [] };
    return { applied: false, failures: [`merge policy not fully applied: ${set.message.trim()}`] };
  } catch (err) {
    return { applied: false, failures: [`merge policy not fully applied: ${errorMessage(err)}`] };
  }
}

/** Apply the type's ruleset to the repo: build the payload, update the
 * existing ruleset via PUT when one of the same name exists, else create. A
 * failed lookup of the existing rulesets is an error, never "absent" (a
 * create would then collide with the ruleset that is really there).
 *
 * Self-merge comes from `opts.selfMerge`, else from the repository's present
 * setting, else (nothing protects it yet) from the type; required checks come
 * from the type. */
export async function configureRulesetsForType(
  fullName: string,
  repoType: string,
  config: RepoTypesConfig,
  devenvTools: string,
  opts: ConfigureOptions = {},
): Promise<RulesetsResult> {
  const failures: string[] = [];
  const fail = (message: string): RulesetsResult => {
    failures.push(message);
    return { applied: false, failures };
  };
  const type = config.types[repoType];
  if (type === undefined) return fail(`unknown repository type '${repoType}'`);
  const rulesetFile = getTypeRulesetConfigFile(type);
  if (rulesetFile === null || rulesetFile === "") {
    if (opts.selfMerge !== undefined) {
      return fail(`type '${repoType}' has no ruleset to change the merge setting in`);
    }
    logInfo("No ruleset configured for this type");
    return { applied: false, failures };
  }
  logInfo(`Configuring repository ruleset from ${rulesetFile}...`);
  const rulesetJsonPath = join(devenvTools, "config", rulesetFile);
  if (!existsSync(rulesetJsonPath)) {
    logWarn(`Ruleset file not found: ${rulesetJsonPath}`);
    return fail(`ruleset file not found: ${rulesetJsonPath}`);
  }
  const owner = fullName.includes("/") ? fullName.slice(0, fullName.indexOf("/")) : "";
  const repoName = fullName.includes("/") ? (fullName.split("/").pop() ?? "") : fullName;
  const payloadJson = buildRulesetPayload(readFileSync(rulesetJsonPath, "utf8"), {
    repo_name: repoName,
    owner,
    email_domain: readEmailDomain(),
    type_name: repoType,
    type_description: getTypeDescription(type),
  });
  if (payloadJson === "{}" || payloadJson === "") {
    logWarn(
      `Failed to generate valid ruleset payload from ${rulesetFile} for repo type '${repoType}' (type description: '${getTypeDescription(type)}')`,
    );
    return fail(`could not generate a ruleset payload from ${rulesetFile}`);
  }
  let rulesetName = "Unknown";
  try {
    rulesetName = (JSON.parse(payloadJson) as { name?: unknown }).name as string ?? "Unknown";
  } catch {
    // payload was valid above; keep the default name on the unlikely failure
  }

  let existingId = "";
  try {
    const list = parsePaginatedArrays(await orgRulesetsList(fullName)) as Array<{ name?: unknown; id?: unknown }>;
    const found = list.find((r) => r.name === rulesetName);
    if (found !== undefined && found.id !== undefined && found.id !== null) existingId = String(found.id);
  } catch (err) {
    logWarn(`Could not list the existing rulesets of ${fullName}: ${errorMessage(err)}`);
    return fail(`could not list existing rulesets: ${errorMessage(err)}`);
  }

  let wasProtected: boolean;
  let present: string[] = [];
  const policy: MergePolicyChange = {};
  try {
    const current = await orgMergePolicyGet(fullName);
    wasProtected = current.protected;
    const fromType = type.allowSelfMerge == null ? undefined : type.allowSelfMerge ? "allowed" : "restricted";
    const selfMerge = opts.selfMerge ?? (wasProtected ? current.selfMerge : fromType);
    if (selfMerge === "allowed" && current.inheritedRestriction) {
      const inherited = `protection inherited by ${fullName} keeps authors from merging; it cannot be changed from the repository`;
      if (opts.selfMerge !== undefined) return fail(inherited);
      logWarn(inherited);
    }
    const requiredChecks = await requiredChecksFor(fullName, type, current.requiredChecks);
    present = current.requiredChecks;
    if (selfMerge !== undefined) policy.selfMerge = selfMerge;
    if (requiredChecks !== undefined) policy.requiredChecks = requiredChecks;
  } catch (err) {
    return fail(`could not work out the merge policy: ${errorMessage(err)}`);
  }
  if (Object.keys(policy).length > 0) logMergePolicy(fullName, policy, present, opts.dryRun === true);

  if (opts.dryRun === true) {
    logInfo(
      existingId !== ""
        ? `[dry-run] would update ruleset '${rulesetName}' (id ${existingId}) on ${fullName}`
        : `[dry-run] would create ruleset '${rulesetName}' on ${fullName}`,
    );
    return { applied: false, failures };
  }

  // The policy has to hold for the branch as a whole: a ruleset under another
  // name can still restrict it or require a check that is gone.
  const settlePolicy = async (): Promise<RulesetsResult> => {
    const change: MergePolicyChange = {
      ...(opts.selfMerge !== undefined ? { selfMerge: opts.selfMerge } : {}),
      ...(policy.requiredChecks !== undefined ? { requiredChecks: policy.requiredChecks } : {}),
    };
    if ((!wasProtected && present.length === 0) || Object.keys(change).length === 0) return { applied: true, failures };
    let problem: string;
    try {
      const set = await orgMergePolicySet(fullName, change);
      if (set.ok) return { applied: true, failures };
      problem = set.message.trim();
    } catch (err) {
      problem = errorMessage(err);
    }
    return fail(`ruleset '${rulesetName}' was written, but the merge policy is not applied to every ruleset: ${problem}`);
  };

  // The payload lives in a private, freshly created directory (never a fixed
  // path another process or a planted symlink could redirect) and is removed
  // whatever the outcome.
  const payloadDir = mkdtempSync(join(diskTempBase(), "ruleset-payload-"));
  try {
    const tmp = join(payloadDir, "payload.json");
    writeFileSync(tmp, payloadJson);
    if (existingId !== "") {
      const updated = await orgRulesetUpdate(fullName, existingId, tmp, policy);
      if (updated.ok) {
        logInfo(`✓ Ruleset '${rulesetName}' updated`);
        return await settlePolicy();
      }
      if (updated.hint !== undefined) {
        logWarn(`${updated.hint}; the ruleset was NOT applied`);
        return fail(`ruleset '${rulesetName}' not updated: ${updated.hint}`);
      }
      logWarn(`Ruleset update failed for '${rulesetName}'`);
      if (updated.message.trim() !== "") logWarn(`API Response: ${updated.message.trim()}`);
      return fail(`ruleset '${rulesetName}' update failed: ${updated.message.trim()}`);
    }
    const created = await orgRulesetCreate(fullName, tmp, policy);
    if (created.ok) {
      logInfo(`✓ Ruleset '${rulesetName}' configured`);
      return await settlePolicy();
    }
    if (created.hint !== undefined) {
      logWarn(`${created.hint}; the ruleset was NOT applied`);
      return fail(`ruleset '${rulesetName}' not created: ${created.hint}`);
    }
    logWarn(`Ruleset configuration failed for '${rulesetName}'`);
    if (created.message.trim() !== "") logWarn(`API Response: ${created.message.trim()}`);
    return fail(`ruleset '${rulesetName}' creation failed: ${created.message.trim()}`);
  } finally {
    rmSync(payloadDir, { recursive: true, force: true });
  }
}

/** organization.email_domain from devenv.config; empty means "accept any
 * valid email" in the ruleset stamp. */
function readEmailDomain(): string {
  const configPath = process.env.DEVENV_ROOT !== undefined && process.env.DEVENV_ROOT !== ""
    ? join(process.env.DEVENV_ROOT, "devenv.config")
    : "devenv.config";
  return configGetRaw(configPath, "organization", "email_domain") ?? "";
}

// ---------------------------------------------------------------------------
// Configure appliers (repository settings for a type)
// ---------------------------------------------------------------------------

/** Configure allowed merge types (repo-level merge buttons). Returns false
 * when the API call fails (bash parity: failure is reported, not swallowed). */
export async function configureMergeTypesForType(fullName: string, repoType: string, config: RepoTypesConfig, opts: ConfigureOptions = {}): Promise<boolean> {
  const type = config.types[repoType];
  if (type === undefined) {
    logError("Repository name and type required");
    return false;
  }
  logInfo("Configuring merge types for repository...");
  const merges = getTypeAllowedMergeTypes(type);
  const allowMerge = merges.includes("merge");
  const allowSquash = merges.includes("squash");
  const allowRebase = merges.includes("rebase");
  if (opts.dryRun === true) {
    logInfo(`[dry-run] would set merge types on ${fullName} (merge: ${allowMerge}, squash: ${allowSquash}, rebase: ${allowRebase})`);
    return true;
  }
  const result = await applySettings(fullName, {
    mergeTypes: { merge: allowMerge, squash: allowSquash, rebase: allowRebase },
  });
  if (result.skipped.some(({ setting }) => setting === "mergeTypes")) {
    return true;
  }
  if (result.failed.length === 0) {
    logInfo(`✓ Merge types configured (merge: ${allowMerge}, squash: ${allowSquash}, rebase: ${allowRebase})`);
    return true;
  }
  logWarn("Could not configure merge types (may require admin access or Pro account)");
  return false;
}

/** Mark the repository as a GitHub template when the type says so. */
export async function configureTemplateSettingForType(
  fullName: string,
  repoType: string,
  config: RepoTypesConfig,
  opts: ConfigureOptions = {},
): Promise<boolean> {
  const type = config.types[repoType];
  if (type === undefined) return false;
  if (getTypeIsTemplate(type)) {
    if (opts.dryRun === true) {
      logInfo(`[dry-run] would mark ${fullName} as a template`);
      return true;
    }
    const result = await applySettings(fullName, { templateFlag: true });
    if (result.skipped.some(({ setting }) => setting === "templateFlag")) {
      return true;
    }
    logInfo("Marking repository as a template...");
    if (result.failed.length === 0) {
      logInfo("✓ Repository marked as template");
      return true;
    }
    logWarn("Could not mark repository as template (may require admin access)");
    return false;
  }
  logInfo("Repository template setting: not a template");
  return true;
}

/** Configure PR branch deletion on merge. */
export async function configurePrBranchDeletionForType(
  fullName: string,
  repoType: string,
  config: RepoTypesConfig,
  opts: ConfigureOptions = {},
): Promise<boolean> {
  const type = config.types[repoType];
  if (type === undefined) {
    logError("Repository name and type required");
    return false;
  }
  const deletePrBranch = getTypeDeletePrBranchOnMerge(type);
  if (opts.dryRun === true) {
    logInfo(`[dry-run] would set delete_branch_on_merge=${deletePrBranch} on ${fullName}`);
    return true;
  }
  logInfo("Configuring PR branch deletion on merge...");
  const result = await applySettings(fullName, { deleteBranchOnMerge: deletePrBranch });
  if (result.skipped.some(({ setting }) => setting === "deleteBranchOnMerge")) {
    return true;
  }
  if (result.failed.length === 0) {
    logInfo(`✓ PR branch deletion on merge configured (enabled: ${deletePrBranch})`);
    return true;
  }
  logWarn("Could not configure PR branch deletion (may require admin access)");
  return false;
}

/** Configure repository features in one PATCH (wiki/issues/discussions/
 * projects, auto-merge/update-branch/forking, squash title/message). */
export async function configureRepositoryFeaturesForType(
  fullName: string,
  repoType: string,
  config: RepoTypesConfig,
  opts: ConfigureOptions = {},
): Promise<boolean> {
  const type = config.types[repoType];
  if (type === undefined) {
    logError("Repository name and type required");
    return false;
  }
  logInfo("Configuring repository features...");
  const merges = getTypeAllowedMergeTypes(type);
  // GitHub's invariant: the squash commit title/message defaults are only
  // settable while the squash merge strategy is enabled. For types whose
  // merge strategy set excludes squash, the values are inert (the squash
  // button is off) and GitHub rejects the PATCH outright
  // (no_squash_merge_strategy) — omit them instead of failing.
  const squashSettable = merges.includes("squash");
  const repositoryFeatures = {
    wiki: getTypeHasWiki(type),
    issues: getTypeHasIssues(type),
    discussions: getTypeHasDiscussions(type),
    projects: getTypeHasProjects(type),
    autoMerge: getTypeAllowAutoMerge(type),
    updateBranch: getTypeAllowUpdateBranch(type),
    forking: getTypeAllowForking(type),
    ...(squashSettable
      ? {
          squashMergeCommitTitle: getTypeSquashMergeCommitTitle(type),
          squashMergeCommitMessage: getTypeSquashMergeCommitMessage(type),
        }
      : {}),
  };
  if (opts.dryRun === true) {
    logInfo(
      `[dry-run] would set features on ${fullName}: wiki=${getTypeHasWiki(type)}, issues=${getTypeHasIssues(type)}, ` +
        `discussions=${getTypeHasDiscussions(type)}, projects=${getTypeHasProjects(type)}, ` +
        `auto-merge=${getTypeAllowAutoMerge(type)}, update-branch=${getTypeAllowUpdateBranch(type)}, ` +
        `forking=${getTypeAllowForking(type)}, ` +
        (squashSettable
          ? `squash title=${getTypeSquashMergeCommitTitle(type)}, squash message=${getTypeSquashMergeCommitMessage(type)}`
          : `squash title/message: omitted (squash merge strategy disabled — unsettable, no_squash_merge_strategy)`),
    );
    return true;
  }
  const result = await applySettings(fullName, { repositoryFeatures });
  if (result.failed.length === 0 && result.applied.length === 0 && result.skipped.length > 0) return true;
  if (result.failed.length === 0) {
    logInfo("✓ Repository features configured:");
    logInfo(`  - Wiki: ${getTypeHasWiki(type)}, Issues: ${getTypeHasIssues(type)}, Discussions: ${getTypeHasDiscussions(type)}, Projects: ${getTypeHasProjects(type)}`);
    logInfo(`  - Auto-merge: ${getTypeAllowAutoMerge(type)}, Update branch: ${getTypeAllowUpdateBranch(type)}, Forking: ${getTypeAllowForking(type)}`);
    if (squashSettable) {
      logInfo(`  - Squash merge: title=${getTypeSquashMergeCommitTitle(type)}, message=${getTypeSquashMergeCommitMessage(type)}`);
    } else {
      logInfo("  - Squash merge defaults: not set (squash merge strategy disabled — unsettable per GitHub)");
    }
    return true;
  }
  for (const failed of result.failed) {
    if (failed.setting === "forking") {
      logWarn(`  - Forking: NOT applied — ${failed.message}`);
    } else {
      logWarn(`  - ${failed.setting}: NOT applied — ${failed.message}`);
    }
  }
  if (result.applied.length > 0) {
    logInfo(`Repository features partially configured (${result.applied.length} applied)`);
    return true;
  }
  logWarn("Could not configure repository features");
  return false;
}

/** Configure team/user access entries (idempotent PUTs). */
export async function configureRepositoryPermissionsForType(
  fullName: string,
  repoType: string,
  config: RepoTypesConfig,
  opts: ConfigureOptions = {},
): Promise<boolean> {
  const type = config.types[repoType];
  if (type === undefined) {
    logError("Repository name and type required");
    return false;
  }
  logInfo("Configuring repository permissions...");
  const access = getTypeAccess(type);
  if (access.length === 0) {
    logInfo("No access configuration specified");
    return true;
  }
  const owner = fullName.includes("/") ? fullName.slice(0, fullName.indexOf("/")) : "";
  let success = 0;
  let skipped = 0;
  let failed = 0;
  if (opts.dryRun === true) {
    for (const entry of access) {
      logInfo(`[dry-run] would grant ${entry.type} '${entry.name}' '${entry.permission}' permission on ${fullName}`);
    }
    return true;
  }
  for (const entry of access) {
    if (entry.name === "" || entry.permission === "") {
      logWarn(`  ⊘ Skipping invalid access entry: name=${entry.name}, permission=${entry.permission}`);
      skipped++;
      continue;
    }
    if (entry.type === "team") {
      if (await settingOutcome(() => reposTeamPut(owner, entry.name, fullName, entry.permission))) {
        logInfo(`  ✓ Team '${entry.name}' granted '${entry.permission}' permission`);
        success++;
      } else {
        logWarn(`  ✗ Failed to grant team '${entry.name}' permission (may not exist or lack admin access)`);
        failed++;
      }
    } else if (entry.type === "user") {
      if (await settingOutcome(() => reposCollaboratorPut(fullName, entry.name, entry.permission))) {
        logInfo(`  ✓ User '${entry.name}' granted '${entry.permission}' permission`);
        success++;
      } else {
        logWarn(`  ✗ Failed to grant user '${entry.name}' permission (may not exist or lack admin access)`);
        failed++;
      }
    } else {
      logWarn(`  ⊘ Unknown access type '${entry.type}' for '${entry.name}'`);
      skipped++;
    }
  }
  logInfo(`Permission configuration complete: ${success} succeeded, ${failed} failed, ${skipped} skipped`);
  return failed === 0;
}
