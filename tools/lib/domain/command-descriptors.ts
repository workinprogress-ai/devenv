// command-descriptors.ts — reader for tools/config/builtin-command-descriptors.yaml,
// tools/config/curated-command-descriptors.yaml, and
// tools/config/org-command-descriptors.yaml (the three YAML descriptor
// layers; the file names carry the provenance — builtin ships with the
// repo, curated is upstream-maintained judgment over the generic machine
// surface, org is this organization's standards and org-specific commands).
// (the provider-declares caution surface for the commands this repo ships).
// Command-vs-caller vocabulary, one with tool-repo manifests:
// read-only | mutating | destructive (what the call does) · restricted (who
// may call — a named-skill license) · prohibited (whether at all — optional
// route: names the substitute). Unknown command names are the caller's
// problem to surface (the judgment lane), never silently defaulted.
import { load, JSON_SCHEMA } from "js-yaml";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { manifestTierResolution, allRepoManifests, type TierResolution } from "./repo-manifests.ts";

export type CommandTier = "read-only" | "mutating" | "destructive" | "restricted" | "prohibited";

export const COMMAND_TIERS: readonly CommandTier[] = [
  "read-only",
  "mutating",
  "destructive",
  "restricted",
  "prohibited",
] as const;

/** The command-vs-caller model: each tier word answers exactly one question.
 *  The three base tiers answer WHAT the call does; `restricted` answers WHO
 *  may call (a named-skill license, required: a license-less restricted is
 *  schema-invalid — that command belongs at prohibited); `prohibited` answers
 *  WHETHER the command is available at all, and its optional `route:` names
 *  the substitute when the job is still doable (no route = no agent path,
 *  hand to a human; the routed command may itself be restricted — the
 *  substitution chain). */
export interface CommandDescriptor {
  name: string;
  tier: CommandTier;
  note?: string;
  /**
   * Flag shapes where the provider declares the invocation provably demotes
   * to read-only (e.g. "--dry-run"). The declared tier is the ceiling: the
   * worst state reachable without a built-in guard. Consumers demote only
   * on a provider-declared form — never the reverse.
   */
  "read-only-forms"?: string[];
  /**
   * Curated/manifest: long or short flags that consume the next argument
   * as their value (kubectl's -n, git's -C). Subcommand resolution skips
   * these values — without the declaration, a value arg could be mistaken
   * for a subcommand name and demote the ceiling for a mutating call.
   */
  valueFlags?: string[];
  /** Restricted only (required): the skills whose sessions may invoke this
   * command. A license, not a danger grade — the command itself is fine. */
  "restricted-to"?: string[];
  /** Prohibited only (optional): the sanctioned substitute for the JOB —
   * the blessed command or wrapper that does what this command would have. */
  route?: string;
  /** Curated only: marks network data flow orthogonal to state mutation —
   * the admission generator never auto-allows egress-bearing entries. */
  egress?: boolean;
  /** Provenance: provider (self-description), curated (upstream judgment),
   *  or org (this org's ruling — the deployment authority). */
  source?: "provider" | "curated" | "org";
}

function descriptorsPath(): string {
  // tools/lib/domain/command-descriptors.ts → tools/config/builtin-command-descriptors.yaml
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "config", "builtin-command-descriptors.yaml");
}

function curatedPath(): string {
  // tools/lib/domain/command-descriptors.ts → tools/config/curated-command-descriptors.yaml
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "config", "curated-command-descriptors.yaml");
}

function orgPath(): string {
  // tools/lib/domain/command-descriptors.ts → tools/config/org-command-descriptors.yaml
  // DEVENV_ORG_DESCRIPTORS overrides the location (the DEVENV_ROOT
  // precedent): a deployment redirect, and the test seam that keeps org
  // fixtures process-local — vitest workers run files in separate
  // processes, so a fixture file under this override never races the
  // shared tracked file another worker reads.
  const override = process.env["DEVENV_ORG_DESCRIPTORS"];
  if (override !== undefined && override !== "") return override;
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "config", "org-command-descriptors.yaml");
}

/** A descriptor layer could not be read reliably. Distinct from "undeclared"
 *  (null): an unjudged command is the caller's judgment lane, a broken
 *  reader is a fault — and a lookup never falls through a broken layer to
 *  a lower one, because the lower layer's answer may be weaker (a broken
 *  org override of `git` must not resolve through the curated entry). */
export class DescriptorReaderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DescriptorReaderError";
  }
}

interface DescriptorLayer {
  path: string;
  commands: CommandDescriptor[];
  /** Entries that failed validation, by name → reason. A lookup for one of
   *  these names fails; the entry never resolves and never falls through. */
  invalid: Map<string, string>;
}

function readLayer(path: string, source: "provider" | "curated" | "org"): DescriptorLayer {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { path, commands: [], invalid: new Map() }; // absent file = empty layer
    }
    throw new DescriptorReaderError(`cannot read ${path} — ${(err as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = load(raw, { schema: JSON_SCHEMA });
  } catch (err) {
    throw new DescriptorReaderError(
      `unparseable ${path} — ${(err as Error).message.split("\n")[0]}`,
    );
  }
  const list = (parsed as { commands?: unknown } | null | undefined)?.commands;
  if (!Array.isArray(list)) {
    throw new DescriptorReaderError(`${path} has no 'commands' list`);
  }
  const commands: CommandDescriptor[] = [];
  const invalid = new Map<string, string>();
  for (const entry of list as unknown[]) {
    const name = (entry as { name?: unknown } | null)?.name;
    if (typeof name !== "string" || name === "") {
      // An entry with no usable name cannot be attributed to a command, so
      // the whole file is untrustworthy.
      throw new DescriptorReaderError(`${path} has an entry without a name`);
    }
    // The file's location IS the provenance: stamp before validation so the
    // curated grammar rule can apply (subcommand forms demote a prohibited
    // curated ceiling — the read grammar is open while the command is closed).
    const d = { ...(entry as CommandDescriptor), source };
    const problem = descriptorProblem(d);
    if (problem === null) commands.push(d);
    else invalid.set(name, problem);
  }
  return { path, commands, invalid };
}

/** Listing view of a layer: valid entries only, each invalid one warned. */
function layerCommands(path: string, source: "provider" | "curated" | "org"): CommandDescriptor[] {
  const layer = readLayer(path, source);
  for (const [name, reason] of layer.invalid) {
    process.stderr.write(
      `command-descriptors: invalid entry '${name}' in ${path} — ${reason}. Lookups of '${name}' fail (reader failure), never defaulted.\n`,
    );
  }
  return layer.commands;
}

/** Lookup view of a layer: the entry, null when the layer does not declare
 *  the name, or a reader failure when the name's entry is invalid. */
function layerLookup(
  path: string,
  source: "provider" | "curated" | "org",
  name: string,
): CommandDescriptor | null {
  const layer = readLayer(path, source);
  const reason = layer.invalid.get(name);
  if (reason !== undefined) {
    throw new DescriptorReaderError(
      `the entry '${name}' in ${path} is invalid — ${reason}. It is not resolved, and no lower layer answers for it.`,
    );
  }
  return layer.commands.find((c) => c.name === name) ?? null;
}

function readDescriptors(): CommandDescriptor[] {
  return layerCommands(descriptorsPath(), "provider");
}

/** The os layer: org judgment (curated provenance) over the machine's command
 * surface — commands devenv did not author but agents invoke. */
export function curatedDescriptors(): CommandDescriptor[] {
  return layerCommands(curatedPath(), "curated");
}

/** The org layer: THIS organization's ruling over its own machines — org
 *  standards (full-replacement overrides) and org-specific commands
 * (az-class CLIs upstream has never seen). Fork-stable file, blank by
 *  default upstream; resolves FIRST (the deployment authority). */
export function orgDescriptors(): CommandDescriptor[] {
  return layerCommands(orgPath(), "org");
}

const isStringList = (v: unknown): boolean =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Command-vs-caller validation. An invalid entry is never resolved and
 * never falls through to a lower layer: a lookup of its name is a reader
 * failure (DescriptorReaderError), so the caller never gets a
 * silently-wrong or silently-weaker tier.
 *  - `tier` must be a word of the shared vocabulary.
 *  - `restricted` requires a non-empty `restricted-to` license (a
 *    license-less restricted is really a prohibited command).
 *  - `route`/`restricted-to` on a tier they don't belong to is a modeling
 *    mistake, not a hint.
 *  - `read-only-forms` only demotes a mutating ceiling.
 * Returns the reason, or null when the entry is valid.
 */
function descriptorProblem(d: CommandDescriptor): string | null {
  if (typeof d.tier !== "string" || !COMMAND_TIERS.includes(d.tier)) {
    return `tier '${String(d.tier)}' is outside the vocabulary (${COMMAND_TIERS.join(" | ")})`;
  }
  for (const field of ["read-only-forms", "valueFlags", "restricted-to"] as const) {
    if (d[field] !== undefined && !isStringList(d[field])) return `${field} must be a list of strings`;
  }
  if (d.route !== undefined && typeof d.route !== "string") return "route must be a string";
  if (d.egress !== undefined && typeof d.egress !== "boolean") return "egress must be true or false";
  if (d.tier === "restricted") {
    if (!Array.isArray(d["restricted-to"]) || (d["restricted-to"] ?? []).length === 0) {
      return "restricted requires a non-empty restricted-to license — a license-less restricted is a prohibited command";
    }
    if (d.route !== undefined) return "route belongs on prohibited, not restricted";
  }
  if (d.tier === "prohibited") {
    if (d["restricted-to"] !== undefined) return "restricted-to belongs on restricted, not prohibited";
  } else if (d.tier !== "restricted" && d["restricted-to"] !== undefined) {
    return "restricted-to belongs on restricted entries only";
  }
  if (d.tier !== "prohibited" && d.route !== undefined) {
    return "route belongs on prohibited entries only";
  }
  const forms = d["read-only-forms"];
  if (Array.isArray(forms) && forms.length > 0) {
    if (d.tier === "mutating") {
      // Flag-shaped forms (e.g. --dry-run) demote a mutating ceiling.
    } else if (
      (d.tier === "prohibited" && d.source === "curated") ||
      (d.tier === "prohibited" && d.source === "org")
    ) {
      // Curated/org-only grammar: subcommand-shaped read forms (git log,
      // kubectl get), multi-word verb+object forms (gh issue view) and
      // flag-constrained forms (git branch --list [-a]) demote a prohibited
      // ceiling — the read grammar is open while the command itself is
      // closed. Every form starts with a subcommand word; a form that is
      // only a flag (--dry-run) is the mutating-ceiling grammar and is a
      // modeling mistake here. The form syntax is documented at ReadForm.
      for (const f of forms) {
        const parsed = parseReadForm(f);
        if (typeof parsed === "string") {
          return `prohibited curated entries demote on subcommand-shaped read forms only — ${parsed}`;
        }
      }
    } else {
      return "read-only-forms only demote a mutating ceiling (or a prohibited curated grammar)";
    }
  }
  return null;
}

/** One parsed read form of the prohibited-command grammar (curated and org
 *  layers). A form is the words after the command name:
 *    literal words      the leading positionals (`stash list`, `issue view`)
 *    `-x`               a REQUIRED flag: it must be present
 *    `[-x]`             an OPTIONAL flag: it may be present
 *    `<arg>`            exactly one further positional
 *    `...`              any number of further positionals (must be last)
 *  A form with no flag, `<arg>` or `...` is OPEN: the literal words alone
 *  demote, whatever else follows (`log`, `stash list`). Any other form is
 *  CLOSED: every flag after the subcommand must be one the form lists, every
 *  required flag must be present, and further positionals are accepted only
 *  as the form says — a flag or a position that could change what the command
 *  does is never admitted by omission. */
interface ReadForm {
  literals: string[];
  required: string[];
  optional: string[];
  /** Number of `<arg>` slots. */
  slots: number;
  rest: boolean;
  closed: boolean;
}

function parseReadForm(form: string): ReadForm | string {
  const tokens = form.split(" ").filter((t) => t !== "");
  const out: ReadForm = { literals: [], required: [], optional: [], slots: 0, rest: false, closed: false };
  let seenNonLiteral = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i] as string;
    if (out.rest) return `'...' must be the last word of a form ('${form}')`;
    if (t === "...") {
      out.rest = true;
      seenNonLiteral = true;
    } else if (t === "<arg>") {
      out.slots += 1;
      seenNonLiteral = true;
    } else if (/^\[-[^\]\s]+\]$/.test(t)) {
      out.optional.push(t.slice(1, -1));
      seenNonLiteral = true;
    } else if (t.startsWith("-")) {
      out.required.push(t);
      seenNonLiteral = true;
    } else if (/[\[\]<>]/.test(t)) {
      return `unrecognized word '${t}' in the form '${form}'`;
    } else {
      if (seenNonLiteral) return `literal word '${t}' after a flag or placeholder in the form '${form}'`;
      out.literals.push(t);
    }
  }
  if (out.literals.length === 0) return `the form '${form}' must start with a subcommand word`;
  out.closed = out.required.length > 0 || out.optional.length > 0 || out.slots > 0 || out.rest;
  return out;
}

/** Positionals and post-subcommand flags of an invocation. A declared value
 *  flag also skips the value it consumes, so a flag's value never masquerades
 *  as the subcommand (`git -c log push` is `push`; `gh -R owner/repo issue
 *  view` is `issue view`); only a declared value flag is skipped, an
 *  undeclared one leaves its value in the positional list. `--flag=value`
 *  counts as `--flag`; everything after `--` is positional. Flags before the
 *  first positional are global options and are not part of any form. */
function scanInvocation(
  args: readonly string[],
  valueFlags: readonly string[],
): { positionals: string[]; flags: string[] } {
  const positionals: string[] = [];
  const flags: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (a === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("-") && a !== "-") {
      if (positionals.length > 0) flags.push(a.includes("=") ? a.slice(0, a.indexOf("=")) : a);
      if (valueFlags.includes(a) && i + 1 < args.length) i += 1; // skip its value
      continue;
    }
    positionals.push(a);
  }
  return { positionals, flags };
}

/** Does any read form demote this invocation? Forms are validated before they
 *  reach here; an unparseable one never matches (fail closed). */
function readFormDemotes(
  forms: readonly string[],
  args: readonly string[],
  valueFlags: readonly string[],
): boolean {
  const { positionals, flags } = scanInvocation(args, valueFlags);
  return forms.some((f) => {
    const form = parseReadForm(f);
    if (typeof form === "string") return false;
    if (positionals.slice(0, form.literals.length).join(" ") !== form.literals.join(" ")) return false;
    if (!form.closed) return true;
    const allowed = [...form.required, ...form.optional];
    if (!flags.every((x) => allowed.includes(x))) return false;
    if (!form.required.every((x) => flags.includes(x))) return false;
    const extra = positionals.length - form.literals.length;
    return form.rest ? true : extra === form.slots;
  });
}

/**
 * Resolve the descriptor of a shipped command by exact name.
 * Returns null when the command is not declared in the sidecar — an
 * undeclared command is an explicit "unknown", not a default tier.
 */
export function commandDescriptor(name: string): CommandDescriptor | null {
  return layerLookup(descriptorsPath(), "provider", name);
}

function orgDescriptor(name: string): CommandDescriptor | null {
  return layerLookup(orgPath(), "org", name);
}

function curatedDescriptor(name: string): CommandDescriptor | null {
  return layerLookup(curatedPath(), "curated", name);
}

/** Resolve a descriptor across ALL declared layers in precedence order:
 *  the org layer (deployment authority) → devenv's own (provider) → the
 *  curated layer (upstream judgment) → the cloned repos' manifests.
 *  Returns the descriptor plus which layer answered. */
export function descriptorWithLayer(
  name: string,
  reposRootDir?: string,
): { descriptor: CommandDescriptor; layer: "org" | "builtin" | "curated" | "manifest" } | null {
  const o = orgDescriptor(name);
  if (o !== null) return { descriptor: o, layer: "org" };
  const d = commandDescriptor(name);
  if (d !== null) return { descriptor: { ...d, source: "provider" }, layer: "builtin" };
  const c = curatedDescriptor(name);
  if (c !== null) return { descriptor: { ...c, source: "curated" }, layer: "curated" };
  const m = manifestTierResolution(name, [], reposRootDir);
  if (m !== null) {
    return {
      descriptor: {
        name: m.matched,
        tier: m.tier,
        ...(m.route !== undefined ? { route: m.route } : {}),
        ...(m.license !== undefined ? { "restricted-to": m.license } : {}),
      },
      layer: "manifest",
    };
  }
  return null;
}

/** Resolve just the tier (null when undeclared). */
export function commandTier(name: string): CommandTier | null {
  return commandDescriptor(name)?.tier ?? null;
}

/**
 * The effective tier for a concrete invocation: the declared ceiling,
 * demoted to read-only only when the invocation carries a
 * provider-declared read-only form (e.g. --dry-run).
 * Undeclared commands return null (explicit unknown).
 */
export function effectiveTier(name: string, invocationArgs: readonly string[]): CommandTier | null {
  const d = commandDescriptor(name);
  if (d === null) return null;
  const forms = d["read-only-forms"] ?? [];
  const flagForms = forms.filter((f) => f.startsWith("--"));
  if (flagForms.length > 0 && invocationArgs.some((a) => flagForms.includes(a))) {
    return "read-only";
  }
  return d.tier;
}

/**
 * The universal tier oracle: resolve a command's tier wherever it is
 * declared — the org layer first (the deployment authority: org policy
 * outranks provider self-description — "different standards"), then
 * devenv's own descriptors, then the curated layer, then the cloned repos'
 * .devenv/manifest.yaml layer. Precedence mirrors the PATH rule in the
 * generated devenvrc: devenv tools come first, so a repo tool can never
 * shadow a devenv tool of the same name — and by the same principle a
 * repo manifest can never shadow the org/builtin/curated walls. Unknown
 * commands return null — the judgment lane, never a silent default. The
 * resolution carries the license (restricted) or route (prohibited) when
 * declared — the caller reads the substitution, never invents it.
 */
export function resolveTier(
  name: string,
  args: readonly string[] = [],
  reposRootDir?: string,
): TierResolution | null {
  // 0. The org layer (deployment authority; org entries are full
  //    replacements — no field merge with the shadowed declaration).
  const o = orgDescriptor(name);
  if (o !== null) {
    const forms = o["read-only-forms"] ?? [];
    const flagForms = forms.filter((f) => f.startsWith("--"));
    // Org entries get both demotion grammars: flags demote a mutating
    // ceiling (the builtin rule), subcommands demote a prohibited ceiling
    // (the curated read-grammar rule) — the org writes complete
    // declarations, so both shapes are available to it.
    const flagDemoted =
      o.tier === "mutating" &&
      flagForms.length > 0 &&
      args.some((a) => flagForms.includes(a));
    // The same read grammar as the curated layer (see ReadForm).
    const subDemoted =
      o.tier === "prohibited" && readFormDemotes(forms, args, o.valueFlags ?? []);
    const license = o.tier === "restricted" ? o["restricted-to"] : undefined;
    const route = o.tier === "prohibited" && !subDemoted ? o.route : undefined;
    const demoted = flagDemoted || subDemoted;
    return {
      tier: demoted ? "read-only" : o.tier,
      source: "org",
      matched: o.name,
      ...(license !== undefined ? { license } : {}),
      ...(route !== undefined ? { route } : {}),
      ...(o.egress === true ? { egress: true } : {}),
    };
  }
  // 1. devenv's own descriptors (layer precedence: ours first).
  const d = commandDescriptor(name);
  if (d !== null) {
    const forms = d["read-only-forms"] ?? [];
    const flagForms = forms.filter((f) => f.startsWith("--"));
    // Demotion applies only to a mutating ceiling: read-only has nothing to
    // demote, destructive never demotes on flags (its confirm-guards are
    // interactive, not flag-shaped), and restricted/prohibited never demote
    // — the license and the route are the answer, not a flag shape.
    const demoted =
      d.tier === "mutating" &&
      flagForms.length > 0 &&
      args.some((a) => flagForms.includes(a));
    const license = d.tier === "restricted" ? d["restricted-to"] : undefined;
    const route = d.tier === "prohibited" ? d.route : undefined;
    return {
      tier: demoted ? "read-only" : d.tier,
      source: "builtin",
      matched: d.name,
      ...(license !== undefined ? { license } : {}),
      ...(route !== undefined ? { route } : {}),
    };
  }
  // 2. The curated layer (org judgment; subcommand-shaped read-only-forms
  //    match the first non-flag arg — the git/kubectl read grammars).
  const c = curatedDescriptor(name);
  if (c !== null) {
    const forms = c["read-only-forms"] ?? [];
    // The read grammar (see ReadForm): subcommand words, and the flags and
    // positionals a closed form admits. Declared valueFlags' values are
    // skipped, so a value consumed by a preceding flag (-n logs, -C status,
    // -c log, -R owner/repo) never masquerades as a word of the form.
    const subMatch = readFormDemotes(forms, args, c.valueFlags ?? []);
    const demoted = c.tier === "prohibited" && subMatch;
    // The route is actionable only on the prohibited ceiling — a demoted
    // read-only answer carries no route (nothing is being refused).
    const route = c.tier === "prohibited" && !demoted ? c.route : undefined;
    const license = c.tier === "restricted" ? c["restricted-to"] : undefined;
    return {
      tier: demoted ? "read-only" : c.tier,
      source: "curated",
      matched: c.name,
      ...(license !== undefined ? { license } : {}),
      ...(route !== undefined ? { route } : {}),
      ...(c.egress === true ? { egress: true } : {}),
    };
  }
  // 3. The manifest layer (cloned repos; subcommand-aware). A repo
  //    manifest can never shadow the org/builtin/curated layers — the
  //    PATH-rule analogy: the higher layer answers first, so a manifest
  //    entry naming a workspace-declared command is INERT. Those inert
  //    entries are surfaced by manifestCollisions() (the inventory
  //    surface: --list skips them and warns) — a resolution that reaches
  //    this step has, by construction, no collision.
  return manifestTierResolution(name, args, reposRootDir);
}

/**
 * Manifest-declared executables whose names a workspace layer
 * (org/builtin/curated) already declares — INERT manifest entries: the
 * workspace layer wins every lookup, so the repo's declaration never
 * answers. The inventory surface (--list, ops-orient) skips these and
 * warns; the repo author renames the tool or drops the entry. A repo
 * tool can never shadow a workspace declaration, same as the PATH rule.
 */
export function manifestCollisions(
  reposRootDir?: string,
): {
  name: string;
  source: string;
  tier: CommandTier;
  shadowSource: string;
  shadowTier: CommandTier;
}[] {
  const layerOf = (name: string): { source: string; tier: CommandTier } | undefined => {
    const o = orgDescriptor(name);
    if (o !== null) return { source: "org", tier: o.tier };
    const b = commandDescriptor(name);
    if (b !== null) return { source: "builtin", tier: b.tier };
    const c = curatedDescriptor(name);
    if (c !== null) return { source: "curated", tier: c.tier };
    return undefined;
  };
  const collisions: {
    name: string;
    source: string;
    tier: CommandTier;
    shadowSource: string;
    shadowTier: CommandTier;
  }[] = [];
  for (const m of allRepoManifests(reposRootDir)) {
    for (const e of m.executables) {
      const shadow = layerOf(e.name);
      if (shadow !== undefined) {
        collisions.push({
          name: e.name,
          source: m.name,
          tier: e.tier,
          shadowSource: shadow.source,
          shadowTier: shadow.tier,
        });
      }
    }
  }
  return collisions;
}

/** All declared descriptors (for inventory/listing surfaces). */
export function allCommandDescriptors(): CommandDescriptor[] {
  return readDescriptors();
}
