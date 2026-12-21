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
import { formsProblem, parseReadForm, resolveEntry, type CommandTier, type ResolverForm } from "./tier-resolve.ts";

export type { CommandTier };

export const COMMAND_TIERS: readonly CommandTier[] = [
  "read-only",
  "mutating",
  "destructive",
  "restricted",
  "prohibited",
] as const;

/** The command-vs-caller model: each tier word answers exactly one question.
 *  The three base tiers answer WHAT the call does; `restricted` answers WHO
 *  may call (a named-skill license; a restricted entry that names no skill is
 *  licensed to none, so every skill asks the user's permission first);
 *  `prohibited` answers
 *  WHETHER the command is available at all, and its optional `route:` names
 *  the substitute when the job is still doable (no route = no agent path,
 *  hand to a human; the routed command may itself be restricted — the
 *  substitution chain). */
export interface CommandDescriptor {
  name: string;
  tier: CommandTier;
  note?: string;
  /** Builtin only: one line saying what the tool is for, so an agent can find the tool that does a job.
   *  Discovery data. A tool's call shape belongs to its `--help`, and the caution rationale to `note`. */
  summary?: string;
  /** Builtin only: `mutating` declares that calling the tool with no arguments does its real work. Every
   *  other tool prints usage when called bare. A reviewed declaration, confirmed by reading the source;
   *  the `--help` test never runs a tool bare, so it cannot verify this. */
  "bare-call"?: "mutating";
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
  /** Per-form tiers: each form (the read-form grammar, the words after the command name) has
   *  its own tier and, when prohibited, its own route and `grantable`. The most specific
   *  matching form answers; the entry's own tier answers when none matches. */
  forms?: ResolverForm[];
  /** Prohibited only (optional): a grant may open this command. Absent means it may not. */
  grantable?: boolean;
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

/** The YAML files the descriptor layers are read from, by layer name. The tier snapshot
 *  digests their contents, so a changed layer makes a snapshot built before it stale. */
export function descriptorLayerFiles(): { layer: "builtin" | "curated" | "org"; path: string }[] {
  return [
    { layer: "builtin", path: descriptorsPath() },
    { layer: "curated", path: curatedPath() },
    { layer: "org", path: orgPath() },
  ];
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

/** Every entry that fails validation, in the org, built-in and curated layers. The reader fails a lookup
 *  of such a name; a consumer that flattens the layers (the guard's tier snapshot) has no way to carry
 *  that failure, so it must refuse to build while any exist. */
export function invalidDescriptorEntries(): Array<{ layer: "org" | "builtin" | "curated"; name: string; reason: string; path: string }> {
  const layers: Array<["org" | "builtin" | "curated", string, "provider" | "curated" | "org"]> = [
    ["org", orgPath(), "org"],
    ["builtin", descriptorsPath(), "provider"],
    ["curated", curatedPath(), "curated"],
  ];
  return layers.flatMap(([layer, path, source]) => [...readLayer(path, source).invalid].map(([name, reason]) => ({ layer, name, reason, path })));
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
 *  - `restricted-to` is optional on a restricted entry (absent: no skill is
 *    licensed, every skill asks the user); when present it is a non-empty list.
 *  - `route`/`restricted-to` on a tier they don't belong to is a modeling
 *    mistake, not a hint.
 *  - `read-only-forms` only demotes a mutating ceiling.
 *  - `grantable` belongs on prohibited entries; `forms` must pass formsProblem
 *    (the tier-resolve.ts check the guard's snapshot loader applies too).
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
  if (d.summary !== undefined && (typeof d.summary !== "string" || d.summary.trim() === "" || d.summary.includes("\n"))) {
    return "summary must be one non-empty line";
  }
  if (d["bare-call"] !== undefined) {
    if (d["bare-call"] !== "mutating") return "bare-call must be 'mutating' (the only exception; every other tool prints usage when called bare)";
    if (d.tier === "read-only") return "bare-call: mutating contradicts a read-only tier";
  }
  if (d.tier === "restricted") {
    if (d["restricted-to"] !== undefined && d["restricted-to"].length === 0) {
      return "restricted-to is empty: name the licensed skills, or leave it out when no skill is licensed";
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
  if (d.grantable !== undefined) {
    if (typeof d.grantable !== "boolean") return "grantable must be true or false";
    if (d.tier !== "prohibited") return "grantable belongs on prohibited entries and forms only";
  }
  if (d.forms !== undefined) {
    const problem = formsProblem(d.forms, d.tier);
    if (problem !== null) return problem;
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
      // modeling mistake here. The form syntax is documented at ReadForm in tier-resolve.ts.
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
  if (o !== null) return resolveEntry(o.name, o, "org", args);
  // 1. devenv's own descriptors (layer precedence: ours first).
  const d = commandDescriptor(name);
  if (d !== null) return resolveEntry(d.name, d, "builtin", args);
  // 2. The curated layer (org judgment; subcommand-shaped read-only-forms
  //    match the first non-flag arg — the git/kubectl read grammars).
  const c = curatedDescriptor(name);
  if (c !== null) return resolveEntry(c.name, c, "curated", args);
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
