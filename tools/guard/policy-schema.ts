// policy-schema.ts — the schema of the command guard's policy data and of its
// conformance fixtures. It depends on nothing but Node's built-ins: it is loaded by the guard
// engine inside a hook process, where a slow or crashing import would cost every
// tool call. Validators never throw; they return a list of error strings, empty
// when the data is valid, so a caller can report every problem at once.
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** The guard's policy data, as policy.json holds it (validated by validatePolicy before use). */
export interface Policy {
  schema: number;
  tiers: { denyText: string; denyTextNoRoute: string };
  parse: { onProblem: string; problemDenyText: string; onDynamicProgram: string; dynamicDenyText: string };
  unlisted: { denyText: string };
  scope: { workspaceRoot: string; outsideWorkspace: string; unresolvableTarget: string; insideSubpaths: string[] };
  heredoc: { mode: string; denyText: string; interpreters: string[]; dataConsumers: string[] };
  /** The programs whose stand-ins refuse; the others only report what they would have refused. */
  standIns: { refuse: "all" | string[] };
}

export const EXPECTATIONS = ["allow", "deny"];
export const RULES = ["tiers", "heredoc", "parse"];
const POLICY_SECTIONS = ["schema", "tiers", "parse", "unlisted", "scope", "heredoc", "standIns"];
export const CWD_KINDS = ["workspace", "outside", "unresolvable"];
const OUTSIDE_VALUES = ["allow", "deny"];
const UNRESOLVABLE_VALUES = ["inside", "outside"];
const HEREDOC_MODES = ["observe", "deny"];
const PARSE_STANCES = ["deny", "allow"];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNonBlankString = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** Read the policy file. The result is not trusted until validatePolicy returns no errors. */
export function loadPolicy(file?: string): Policy {
  return JSON.parse(readFileSync(file || join(import.meta.dirname, "policy.json"), "utf8")) as Policy;
}

function checkTiers(t: unknown, errors: string[]): void {
  if (!isObject(t)) {
    errors.push("tiers: must be an object");
    return;
  }
  // The deny text is a guard-owned template: the descriptor carries the route, the guard
  // owns the words around it. Placeholders are filled by rules-tiers.ts.
  if (!isNonBlankString(t.denyText)) errors.push("tiers.denyText: must be a non-blank string");
  else {
    if (!t.denyText.includes("{program}")) errors.push("tiers.denyText: must contain {program}");
    if (!t.denyText.includes("{route}")) errors.push("tiers.denyText: must contain {route}");
  }
  if (!isNonBlankString(t.denyTextNoRoute)) errors.push("tiers.denyTextNoRoute: must be a non-blank string");
  else {
    if (!t.denyTextNoRoute.includes("{program}")) errors.push("tiers.denyTextNoRoute: must contain {program}");
    if (t.denyTextNoRoute.includes("{route}")) errors.push("tiers.denyTextNoRoute: must not contain {route} (there is no route to fill in)");
  }
}

function checkParse(p: unknown, errors: string[]): void {
  if (!isObject(p)) {
    errors.push("parse: must be an object");
    return;
  }
  if (!PARSE_STANCES.includes(p.onProblem as string)) errors.push(`parse.onProblem: must be one of ${PARSE_STANCES.join(", ")}`);
  if (!PARSE_STANCES.includes(p.onDynamicProgram as string)) errors.push(`parse.onDynamicProgram: must be one of ${PARSE_STANCES.join(", ")}`);
  if (!isNonBlankString(p.problemDenyText)) errors.push("parse.problemDenyText: must be a non-blank string");
  if (!isNonBlankString(p.dynamicDenyText)) errors.push("parse.dynamicDenyText: must be a non-blank string");
}

function checkUnlisted(u: unknown, errors: string[]): void {
  if (!isObject(u)) {
    errors.push("unlisted: must be an object");
    return;
  }
  if (!isNonBlankString(u.denyText)) errors.push("unlisted.denyText: must be a non-blank string");
  else if (!u.denyText.includes("{program}")) errors.push("unlisted.denyText: must contain {program}");
}

function checkScope(s: unknown, errors: string[]): void {
  if (!isObject(s)) {
    errors.push("scope: must be an object");
    return;
  }
  if (s.workspaceRoot !== "derived") errors.push('scope.workspaceRoot: must be "derived" (the root is computed, never hardcoded)');
  if (!OUTSIDE_VALUES.includes(s.outsideWorkspace as string)) errors.push(`scope.outsideWorkspace: must be one of ${OUTSIDE_VALUES.join(", ")}`);
  if (!UNRESOLVABLE_VALUES.includes(s.unresolvableTarget as string)) errors.push(`scope.unresolvableTarget: must be one of ${UNRESOLVABLE_VALUES.join(", ")}`);
  const ok = (p: unknown): boolean => typeof p === "string" && p !== "" && !isAbsolute(p) && !p.split(/[\\/]/).includes("..");
  if (!Array.isArray(s.insideSubpaths) || !s.insideSubpaths.every(ok)) {
    errors.push("scope.insideSubpaths: must be an array of relative paths that stay inside the workspace");
  }
}

function checkHeredoc(h: unknown, errors: string[]): void {
  if (!isObject(h)) {
    errors.push("heredoc: must be an object");
    return;
  }
  if (!HEREDOC_MODES.includes(h.mode as string)) errors.push(`heredoc.mode: must be one of ${HEREDOC_MODES.join(", ")}`);
  if (!isNonBlankString(h.denyText)) errors.push("heredoc.denyText: must be a non-blank string");
  else if (!h.denyText.includes("{program}")) errors.push("heredoc.denyText: must contain {program}");
  const lower = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && /^[a-z][a-z0-9]*$/.test(x));
  if (!lower(h.interpreters)) errors.push("heredoc.interpreters: must be a non-empty array of lowercase program names");
  if (!lower(h.dataConsumers)) errors.push("heredoc.dataConsumers: must be a non-empty array of lowercase program names");
  if (lower(h.interpreters) && lower(h.dataConsumers)) {
    for (const x of h.interpreters) if (h.dataConsumers.includes(x)) errors.push(`heredoc: "${x}" is both an interpreter and a data consumer`);
  }
}

function checkStandIns(s: unknown, errors: string[]): void {
  if (!isObject(s)) {
    errors.push("standIns: must be an object");
    return;
  }
  if (s.refuse !== "all" && !(Array.isArray(s.refuse) && s.refuse.every(isNonBlankString))) {
    errors.push('standIns.refuse: must be "all" or an array of program names');
  }
}

/** Validate the policy data. Returns a list of errors; empty means valid. */
export function validatePolicy(policy: unknown): string[] {
  if (!isObject(policy)) return ["policy: must be a JSON object"];
  const errors: string[] = [];
  if (policy.schema !== 1) errors.push("schema: must be 1");
  // The policy holds the guard's own rulings only. Command lists live in the tier snapshot,
  // so a leftover section would be silently ignored: refuse it instead.
  for (const key of Object.keys(policy)) {
    if (!POLICY_SECTIONS.includes(key)) errors.push(`unknown section: ${key} (command lists come from the tier snapshot, not the policy)`);
  }
  checkTiers(policy.tiers, errors);
  checkParse(policy.parse, errors);
  checkUnlisted(policy.unlisted, errors);
  checkScope(policy.scope, errors);
  checkHeredoc(policy.heredoc, errors);
  checkStandIns(policy.standIns, errors);
  return errors;
}

const FIXTURE_FIELDS = ["id", "command", "expect", "rule", "cwd", "tags", "note"];

/** Validate one conformance fixture: a command and the decision the guard must reach. */
export function validateFixture(fx: unknown): string[] {
  if (!isObject(fx)) return ["fixture: must be an object"];
  const errors: string[] = [];
  if (typeof fx.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(fx.id)) errors.push("id: must be a lowercase kebab-case string");
  if (!isNonBlankString(fx.command)) errors.push("command: must be a non-empty string");
  if (!EXPECTATIONS.includes(fx.expect as string)) errors.push(`expect: must be one of ${EXPECTATIONS.join(", ")}`);
  if (fx.rule !== undefined && !RULES.includes(fx.rule as string)) errors.push(`rule: must be one of ${RULES.join(", ")}`);
  if (fx.expect === "deny" && fx.rule === undefined) errors.push("rule: a deny fixture must name the rule that denies it");
  if (fx.cwd !== undefined && !CWD_KINDS.includes(fx.cwd as string)) errors.push(`cwd: must be one of ${CWD_KINDS.join(", ")}`);
  if (fx.tags !== undefined && (!Array.isArray(fx.tags) || !fx.tags.every(isNonBlankString))) errors.push("tags: must be an array of strings");
  if (fx.note !== undefined && !isNonBlankString(fx.note)) errors.push("note: must be a non-blank string when present");
  // An unsupported cell is a command the guard cannot judge. It records what the guard does today (allow),
  // so the suite notices the day that changes, and it says what is not supported.
  if (Array.isArray(fx.tags) && fx.tags.includes("unsupported")) {
    if (fx.expect !== "allow") errors.push("expect: an unsupported cell records what the guard does today, which is allow");
    if (!isNonBlankString(fx.note)) errors.push("note: an unsupported cell must say what is not supported");
  }
  for (const key of Object.keys(fx)) if (!FIXTURE_FIELDS.includes(key)) errors.push(`unknown field: ${key}`);
  return errors;
}

/** Validate a list of fixtures: each one valid, ids unique. Errors name the entry's index. */
export function validateFixtureSet(list: unknown): string[] {
  if (!Array.isArray(list)) return ["fixtures: must be an array"];
  const errors: string[] = [];
  const ids = new Set<string>();
  list.forEach((fx, i) => {
    for (const e of validateFixture(fx)) errors.push(`[${i}] ${e}`);
    if (isObject(fx) && typeof fx.id === "string") {
      if (ids.has(fx.id)) errors.push(`[${i}] duplicate id "${fx.id}"`);
      ids.add(fx.id);
    }
  });
  return errors;
}
