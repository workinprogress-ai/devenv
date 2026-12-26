// tier-resolve.ts — the one tier resolver: a declared entry plus an invocation in, a tier out.
//
// Dependency-free by design: it imports nothing, reads no file and keeps no state. The
// descriptor reader (command-descriptors.ts) reads and merges the YAML layers and hands
// the answering entry here; the command guard hands it the same entry out of the tier
// snapshot. Both therefore answer the same way, which is the point of having one function.
//
// The declared tier is the fallback. An entry may also declare `forms`: each is a form in the
// ReadForm grammar with its own tier, and optionally a route and `grantable`. The form that
// matches an invocation answers for it, the most specific first (more literal words, then a
// closed form over an open one, then declaration order); no matching form leaves the entry's
// own tier. `read-only-forms` is shorthand for forms with the tier read-only, and the layer
// decides which of its demotions apply:
//   - a flag form (`--dry-run`) demotes a mutating ceiling in the org and builtin layers;
//   - a read form (see ReadForm) demotes a prohibited ceiling in the org and curated layers;
//   - restricted and destructive never demote.
// A demoted answer carries no route (nothing is being refused), and only the org and
// curated layers carry the egress mark. A prohibited answer says whether it is grantable.
// The manifest layer (the commands cloned repos declare) is the one place a form may grade
// below its entry: a repo's own `verify` is read-only under a destructive CLI, so there the
// declared forms answer whatever the entry's tier. Every other layer's restricted and
// destructive entries never demote.

export type CommandTier = "read-only" | "mutating" | "destructive" | "restricted" | "prohibited";

/** The layer that answers for a name. */
export type ResolverLayer = "org" | "builtin" | "curated" | "manifest";

/** One declared form of a command: the words after the command name (the ReadForm
 *  grammar), the tier of an invocation that matches it, for a prohibited form the
 *  route that names its substitute and whether a grant may open it, and for a
 *  restricted form the skills licensed to use it. */
export interface ResolverForm {
  form: string;
  tier: CommandTier;
  route?: string;
  /** Prohibited forms with no route: why no tool covers the form, stated on the refusal. */
  reason?: string;
  grantable?: boolean;
  "restricted-to"?: string[];
}

/** The fields of a declared entry the resolver reads. */
export interface ResolverEntry {
  tier: CommandTier;
  route?: string;
  /** Prohibited only: whether a grant may open the command (absent means it may not). */
  grantable?: boolean;
  forms?: ResolverForm[];
  "restricted-to"?: string[];
  egress?: boolean;
  "read-only-forms"?: string[];
  valueFlags?: string[];
}

export interface ResolvedTier {
  tier: CommandTier;
  source: ResolverLayer;
  matched: string;
  /** Restricted only: the licensed skills. */
  license?: string[];
  /** Prohibited only, and only when not demoted: the sanctioned substitute for the job. */
  route?: string;
  /** Prohibited only, when the answering form has no route: why no tool covers it. */
  reason?: string;
  egress?: true;
  /** Prohibited only: whether a grant may open what was refused. */
  grantable?: boolean;
  /** The form that answered, when one did. */
  matchedForm?: string;
}

/** One parsed read form of the prohibited-command grammar (curated and org
 *  layers). A form is the words after the command name:
 *    literal words      the leading positionals (`stash list`, `issue view`)
 *    `-x`               a REQUIRED flag: it must be present
 *    `[-x]`             an OPTIONAL flag: it may be present
 *    `[-<n>]`           an OPTIONAL count flag: `-` followed by digits
 *    `<arg>`            exactly one further positional
 *    `...`              any number of further positionals (must be last)
 *  A form with no flag, `<arg>` or `...` is OPEN: the literal words alone
 *  demote, whatever else follows (`log`, `stash list`). Any other form is
 *  CLOSED: every flag after the subcommand must be one the form lists, every
 *  required flag must be present, and further positionals are accepted only
 *  as the form says — a flag or a position that could change what the command
 *  does is never admitted by omission. */
export interface ReadForm {
  literals: string[];
  required: string[];
  optional: string[];
  /** Number of `<arg>` slots. */
  slots: number;
  rest: boolean;
  closed: boolean;
  /** A form with no subcommand word, only required flags. A prohibited one (`--self-approve`) matches a call that
   *  carries every one of those flags anywhere, before or after the subcommand. A read form (`--version`) matches a
   *  call made of exactly those flags, so it never opens a call that also names a subcommand. */
  flagOnly: boolean;
}

/** Parse one read form; returns the form, or a string describing what is wrong. */
export function parseReadForm(form: string, allowFlagOnly = false): ReadForm | string {
  const tokens = form.split(" ").filter((t) => t !== "");
  const out: ReadForm = { literals: [], required: [], optional: [], slots: 0, rest: false, closed: false, flagOnly: false };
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
  if (out.literals.length === 0) {
    const flagOnly = allowFlagOnly && out.required.length > 0 && out.optional.length === 0 && out.slots === 0 && !out.rest;
    if (!flagOnly) return `the form '${form}' must start with a subcommand word`;
    out.flagOnly = true;
  }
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

/** Every flag in an invocation, wherever it stands (`--flag=value` counts as `--flag`); words after `--` are not flags. */
function allFlags(args: readonly string[]): string[] {
  const out: string[] = [];
  for (const a of args) {
    if (a === "--") break;
    if (a.startsWith("-") && a !== "-") out.push(a.includes("=") ? a.slice(0, a.indexOf("=")) : a);
  }
  return out;
}

const FORM_KEYS = ["form", "tier", "route", "reason", "grantable", "restricted-to"];
const FORM_TIERS: readonly string[] = ["read-only", "mutating", "destructive", "restricted", "prohibited"];

/** Why a declared `forms` list cannot be trusted, or null. The reader and the guard's
 *  snapshot loader both apply it, so a form is judged the same way wherever it is read.
 *  A restricted or destructive entry never demotes, so outside the manifest layer it
 *  carries no forms. */
export function formsProblem(forms: unknown, entryTier: CommandTier, layer: ResolverLayer = "curated"): string | null {
  if (!Array.isArray(forms)) return "forms must be a list";
  if (layer !== "manifest" && (entryTier === "restricted" || entryTier === "destructive")) {
    return `forms are not allowed on a ${entryTier} entry, which never demotes`;
  }
  // Two flag-only forms would tie, and the first declared would answer for a call that carries both flags.
  const flagOnly = (forms as unknown[]).filter((f) => typeof f === "object" && f !== null && typeof (f as Record<string, unknown>)["form"] === "string" && ((f as Record<string, unknown>)["form"] as string).trim().startsWith("-"));
  if (flagOnly.length > 1) return "an entry may declare at most one flag-only form";
  for (const f of forms as unknown[]) {
    if (typeof f !== "object" || f === null || Array.isArray(f)) return "a forms entry must be an object";
    const o = f as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      if (!FORM_KEYS.includes(k)) return `a form has the unknown key '${k}'`;
    }
    if (typeof o["form"] !== "string") return "a forms entry needs a 'form' string";
    const parsed = parseReadForm(o["form"], o["tier"] === "prohibited");
    if (typeof parsed === "string") return parsed;
    const label = `the form '${o["form"]}'`;
    if (o["tier"] === undefined) return `${label} has no tier`;
    if (typeof o["tier"] !== "string" || !FORM_TIERS.includes(o["tier"])) {
      return `${label} has tier '${String(o["tier"])}', outside ${FORM_TIERS.join(" | ")}`;
    }
    if (o["route"] !== undefined && typeof o["route"] !== "string") return `${label} has a route that is not a string`;
    if (o["route"] !== undefined && o["tier"] !== "prohibited") return `${label} has a route, which belongs on prohibited forms only`;
    if (o["reason"] !== undefined && (typeof o["reason"] !== "string" || o["reason"].trim() === "")) return `${label} has a reason that is not a non-blank string`;
    if (o["reason"] !== undefined && o["tier"] !== "prohibited") return `${label} has a reason, which belongs on prohibited forms only`;
    if (o["reason"] !== undefined && o["route"] !== undefined) return `${label} has both a route and a reason, and a reason explains why there is no route`;
    if (o["grantable"] !== undefined && typeof o["grantable"] !== "boolean") return `${label} has a grantable that is not true or false`;
    if (o["grantable"] !== undefined && o["tier"] !== "prohibited") return `${label} is grantable, which belongs on prohibited forms only`;
    const license = o["restricted-to"];
    if (license !== undefined && (!Array.isArray(license) || !license.every((x) => typeof x === "string"))) {
      return `${label} has a restricted-to that is not a list of strings`;
    }
    if (Array.isArray(license) && license.length === 0) {
      return `${label} has an empty restricted-to: name the licensed skills, or leave it out when no skill is licensed`;
    }
    if (license !== undefined && o["tier"] !== "restricted") return `${label} has a restricted-to, which belongs on restricted forms only`;
  }
  return null;
}

interface Candidate {
  form: string;
  parsed: ReadForm;
  tier: CommandTier;
  route: string | undefined;
  reason: string | undefined;
  grantable: boolean;
  license: string[] | undefined;
}

/** Does this parsed form match the invocation's positionals and flags? */
function formMatches({ parsed: form, tier }: Candidate, args: readonly string[], positionals: readonly string[], flags: readonly string[], everyFlag: readonly string[]): boolean {
  if (form.flagOnly && tier !== "prohibited") return args.length === form.required.length && form.required.every((x) => args.includes(x));
  if (form.flagOnly) return form.required.every((x) => everyFlag.includes(x));
  if (positionals.slice(0, form.literals.length).join(" ") !== form.literals.join(" ")) return false;
  if (!form.closed) return true;
  const allowed = [...form.required, ...form.optional];
  const count = allowed.includes("-<n>");
  if (!flags.every((x) => allowed.includes(x) || (count && /^-\d+$/.test(x)))) return false;
  if (!form.required.every((x) => flags.includes(x))) return false;
  const extra = positionals.length - form.literals.length;
  return form.rest ? true : extra === form.slots;
}

/** The matching candidate that is most specific; a tie keeps the one declared first. Forms
 *  are validated before they reach here; an unparseable one never matches (fail closed). */
function bestMatch(
  candidates: readonly Candidate[],
  args: readonly string[],
  valueFlags: readonly string[],
): Candidate | null {
  const { positionals, flags } = scanInvocation(args, valueFlags);
  const everyFlag = allFlags(args);
  let best: Candidate | null = null;
  for (const c of candidates) {
    if (!formMatches(c, args, positionals, flags, everyFlag)) continue;
    const better =
      best === null ||
      c.parsed.literals.length > best.parsed.literals.length ||
      (c.parsed.literals.length === best.parsed.literals.length && c.parsed.closed && !best.parsed.closed);
    if (better) best = c;
  }
  return best;
}

function candidate(
  form: string,
  tier: CommandTier,
  route: string | undefined,
  reason: string | undefined,
  grantable: boolean,
  license: string[] | undefined,
  allowFlagOnly = false,
): Candidate | null {
  const parsed = parseReadForm(form, allowFlagOnly);
  return typeof parsed === "string" ? null : { form, parsed, tier, route, reason, grantable, license };
}

/** The answer for one invocation of a command declared by `entry` in `layer`. */
export function resolveEntry(
  name: string,
  entry: ResolverEntry,
  layer: ResolverLayer,
  args: readonly string[],
): ResolvedTier {
  const forms = entry["read-only-forms"] ?? [];
  const flagForms = forms.filter((f) => f.startsWith("--"));
  const canDemote = layer === "manifest" || (entry.tier !== "restricted" && entry.tier !== "destructive");
  const candidates: Candidate[] = [];
  for (const f of canDemote ? (entry.forms ?? []) : []) {
    const c = candidate(f.form, f.tier, f.route, f.reason, f.grantable === true, f["restricted-to"], f.tier === "prohibited");
    if (c !== null) candidates.push(c);
  }
  if (layer !== "builtin" && entry.tier === "prohibited") {
    for (const f of forms) {
      const c = candidate(f, "read-only", undefined, undefined, false, undefined, true);
      if (c !== null) candidates.push(c);
    }
  }
  const hit = bestMatch(candidates, args, entry.valueFlags ?? []);
  const flagMatched =
    hit === null && layer !== "curated" && entry.tier === "mutating"
      ? flagForms.find((f) => args.includes(f))
      : undefined;
  const tier: CommandTier = hit !== null ? hit.tier : flagMatched !== undefined ? "read-only" : entry.tier;
  const license = tier === "restricted" ? (hit !== null ? hit.license : entry["restricted-to"]) : undefined;
  const refused = tier === "prohibited";
  const route = refused ? (hit !== null ? hit.route : entry.route) : undefined;
  const reason = refused && route === undefined && hit !== null ? hit.reason : undefined;
  const grantable = refused ? (hit !== null ? hit.grantable : entry.grantable === true) : undefined;
  const matchedForm = hit !== null ? hit.form : flagMatched;
  return {
    tier,
    source: layer,
    matched: name,
    ...(license !== undefined ? { license } : {}),
    ...(route !== undefined ? { route } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(layer !== "builtin" && entry.egress === true ? { egress: true as const } : {}),
    ...(grantable !== undefined ? { grantable } : {}),
    ...(matchedForm !== undefined ? { matchedForm } : {}),
  };
}
