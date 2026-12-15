// grants.ts — the command guard's grant store: what the user has temporarily opened.
//
// A grant opens exactly one prohibited unit for a bounded time: a whole command ("kubectl"),
// which opens every prohibited use of it, or one form of a command ("az pipelines"), which
// opens only that form. The user is the only grantor (through devenv-guard-grant, from a terminal);
// the engine only reads. Grants live in one per-user file beside the observe log,
// <state home>/devenv/guard-grants.json, and expire on time alone: no use counts.
//
// Reading is a pure validator over the file's text and a clock, and it only ever grants less
// than the file seems to say: a file that is missing, unreadable, malformed or in another
// shape grants nothing, and a single grant that is expired, beyond the ceiling or not of one
// unit is skipped while the others stand. A read failure never denies anything by itself.
//
// Node built-ins only: the engine loads this inside the guarded path.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, posix } from "node:path";

export const SCHEMA = 1;
/** How long a grant lasts when the user names no duration. */
export const DEFAULT_TTL_SECONDS = 30 * 60;
/** The longest a grant may last, however it got into the file. */
export const MAX_TTL_SECONDS = 4 * 60 * 60;

/** The tool that writes grants. The engine refuses it from every agent call, whatever the descriptors say. */
export const GRANT_TOOL = "devenv-guard-grant";

/** The name of the tool's library module, which is refused the way the tool is: it holds the grant logic. */
export const GRANT_MODULE = "guard-grant";

export interface Grant {
  /** One prohibited unit: "kubectl", or "az pipelines". */
  unit: string;
  /** When the grant stops applying, in milliseconds since the epoch. */
  expiresAt: number;
}

export class GrantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GrantError";
  }
}

/** Where the grants go: <state home>/devenv/guard-grants.json, beside the observe log. */
export function grantsPath(env: NodeJS.ProcessEnv, home: string = homedir()): string {
  const state = typeof env.XDG_STATE_HOME === "string" && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(home, ".local", "state");
  return join(state, "devenv", "guard-grants.json");
}

// A command word, then up to three form words: subcommand words, or a flag (`pr-merge --self-approve`).
const WORD = "[A-Za-z0-9][A-Za-z0-9._+-]*";
const UNIT = new RegExp(`^${WORD}( (?:--)?${WORD}){0,3}$`);

/** True when the text names one unit: a command, or a command and its form words. */
export function isUnit(unit: unknown): unit is string {
  return typeof unit === "string" && UNIT.test(unit);
}

/** The unit a use of a prohibited command falls under: the command, and its form when one answered. */
export function unitsOf(name: string, matchedForm?: string): string[] {
  return matchedForm !== undefined && matchedForm !== "" ? [name, `${name} ${matchedForm}`] : [name];
}

/** True when a word names the grant tool: its stub or its source, or its library module, by any path
 *  (`devenv-guard-grant`, `tools/devenv-guard-grant`, `tools/ts/devenv-guard-grant.ts`, `tools/lib/domain/guard-grant.ts`).
 *  Only the file name counts, so `guard-grant.test.ts` and `guard-grants.ts` are other files. */
export function namesGrantTool(word: string): boolean {
  const base = posix.basename(word);
  return [GRANT_TOOL, GRANT_MODULE].some((name) => base === name || [".ts", ".js", ".mjs", ".cjs", ".sh"].some((ext) => base === `${name}${ext}`));
}

/** True when a word names the grants file itself, by any path. */
export function namesGrantFile(word: string): boolean {
  const base = posix.basename(word);
  return base === "guard-grants.json" || base === "guard-grants.json.part";
}

/** True when text, such as the program string of `awk` or `python3 -c`, mentions the grant tool as a
 *  token: the name, optionally with a script extension, not part of a longer name
 *  (`guard-grants.ts`, `guard-grant.test.ts` are other files). */
export function mentionsGrantTool(text: string): boolean {
  return /(^|[^A-Za-z0-9_.-])(devenv-)?guard-grant(\.(ts|js|mjs|cjs|sh))?(?![A-Za-z0-9_.-])/.test(text);
}

const GRANT_FILE_NAMES = ["guard-grants.json", "guard-grants.json.part"];

/** The regular expression a shell glob pattern stands for, or null when it is not a usable pattern. */
export function globRegExp(pattern: string): RegExp | null {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (c === "*") source += ".*";
    else if (c === "?") source += ".";
    else if (c === "[" && pattern.indexOf("]", i + 2) !== -1) {
      const end = pattern.indexOf("]", i + 2);
      source += `[${pattern.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
      i = end;
    } else source += c.replace(/[.+^${}()|\\[\]]/g, "\\$&");
  }
  try {
    return new RegExp(`^${source}$`);
  } catch {
    return null;
  }
}

/** True when a glob pattern could expand to the grants file's name. A pattern with fewer than eight literal
 *  characters (`*`, `g*`) is too loose to say anything about and is not counted. */
function globCouldNameGrantFile(pattern: string): boolean {
  if (!/[?*[]/.test(pattern) || pattern.replace(/[?*[\]\\]/g, "").length < 8) return false;
  const re = globRegExp(pattern);
  return re !== null && GRANT_FILE_NAMES.some((n) => re.test(n));
}

/** True when text mentions the grants file (or its write-in-progress file) anywhere in it, by name or
 *  by a glob in one of its path segments that could expand to it. */
export function mentionsGrantFile(text: string): boolean {
  if (text.includes("guard-grants.json")) return true;
  return text.split(/[/=\s'":,;]+/).some(globCouldNameGrantFile);
}

function grantProblem(g: unknown, now: number): string | null {
  if (typeof g !== "object" || g === null || Array.isArray(g)) return "not an object";
  const r = g as Record<string, unknown>;
  const keys = Object.keys(r).sort().join(",");
  if (keys !== "expiresAt,unit") return `unexpected keys '${keys}'`;
  if (!isUnit(r["unit"])) return "unit is not one command or one form";
  const at = r["expiresAt"];
  if (typeof at !== "number" || !Number.isFinite(at)) return "expiresAt is not a number";
  if (at <= now) return "expired";
  if (at > now + MAX_TTL_SECONDS * 1000) return "beyond the ceiling";
  return null;
}

/** The valid grants in a file's text at a given time; nothing when the text is absent or unusable. */
export function parseGrants(text: string | null, now: number): Grant[] {
  if (text === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [];
  const doc = parsed as Record<string, unknown>;
  if (doc["schema"] !== SCHEMA || !Array.isArray(doc["grants"])) return [];
  const out: Grant[] = [];
  for (const g of doc["grants"] as unknown[]) {
    if (grantProblem(g, now) === null) {
      const { unit, expiresAt } = g as Grant;
      out.push({ unit, expiresAt });
    }
  }
  return out;
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The valid grants in the file now; nothing when it cannot be read. */
export function readGrants(file: string, now: number = Date.now()): Grant[] {
  return parseGrants(readText(file), now);
}

/** True when a valid grant covers this use of a prohibited command (the command, or its matched form). */
export function grantCovers(grants: readonly Grant[], name: string, matchedForm?: string): boolean {
  const units = unitsOf(name, matchedForm);
  return grants.some((g) => units.includes(g.unit));
}

function writeGrants(file: string, grants: readonly Grant[]): void {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const part = `${file}.part`;
    writeFileSync(part, `${JSON.stringify({ schema: SCHEMA, grants }, null, 2)}\n`, { mode: 0o600 });
    renameSync(part, file);
  } catch (err) {
    throw new GrantError(`cannot write ${file}: ${(err as Error).message}`);
  }
}

/** Add a grant (replacing one for the same unit). A duration outside 1 second to the ceiling is refused, never clamped. */
export function addGrant(file: string, unit: string, ttlSeconds: number, now: number = Date.now()): Grant {
  if (!isUnit(unit)) throw new GrantError(`'${unit}' is not one command or one form`);
  if (!Number.isFinite(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_TTL_SECONDS) {
    throw new GrantError(`a duration must be between 1 second and ${MAX_TTL_SECONDS} seconds`);
  }
  const grant: Grant = { unit, expiresAt: now + Math.round(ttlSeconds) * 1000 };
  writeGrants(file, [...readGrants(file, now).filter((g) => g.unit !== unit), grant]);
  return grant;
}

/** Remove the grant for a unit; false when there was none. Expired and invalid grants are dropped on the way. */
export function revokeGrant(file: string, unit: string, now: number = Date.now()): boolean {
  const all = readGrants(file, now);
  const kept = all.filter((g) => g.unit !== unit);
  if (kept.length === all.length) return false;
  writeGrants(file, kept);
  return true;
}
