// tiers.ts — the command guard's tier resolver, over the generated snapshot.
//
// tools/guard/tiers.json is the resolved built-in, curated and organization layers
// (tools/lib/domain/tier-snapshot.ts writes it; bootstrap, the repo clone and update
// tools and the descriptor-outputs generator's --write produce it on each machine, and it
// is never committed). This module answers "what tier is this invocation?" from that
// file alone, because it runs in a hook process on every terminal command. The answer
// comes from the shared resolver (tools/lib/domain/tier-resolve.ts), the same function the
// descriptor reader answers through, so there is one resolver and nothing to keep equal.
//
// The guard never encodes the layer order and never reads a descriptor file: the
// snapshot already holds, for each name, the entry of the layer that answers for it.
//
// loadSnapshot throws a TierSnapshotError (kind: missing | unreadable | invalid) for a
// snapshot that cannot be trusted; the engine turns that into a deny, never an allow.
// resolve returns the answer for one invocation, or null when no layer declares the
// command (an undeclared command is never given a default tier).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formsProblem, parseReadForm, resolveEntry, type ResolvedTier, type ResolverEntry, type ResolverLayer } from "../lib/domain/tier-resolve.ts";

export { parseReadForm };

export const SCHEMA = 1;
const TIERS = ["read-only", "mutating", "destructive", "restricted", "prohibited"];
const LAYERS = ["org", "builtin", "curated", "manifest"];
export const DEFAULT_FILE = join(import.meta.dirname, "tiers.json");
// DEVENV_TIER_SNAPSHOT names the file instead, the same variable the generator writes to:
// the test seam that lets the suite use a snapshot it generated itself.
const ENV_FILE = "DEVENV_TIER_SNAPSHOT";

export interface SnapshotEntry extends ResolverEntry {
  layer: ResolverLayer;
  /** The manifest layer only: the repository whose manifest declares the command. */
  source?: string;
}

export interface Snapshot {
  schema: number;
  commands: Record<string, SnapshotEntry>;
}

export class TierSnapshotError extends Error {
  kind: "missing" | "unreadable" | "invalid";
  constructor(kind: "missing" | "unreadable" | "invalid", message: string) {
    super(message);
    this.name = "TierSnapshotError";
    this.kind = kind;
  }
}

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringList = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === "string");

// ---------------------------------------------------------------------------
// The snapshot
// ---------------------------------------------------------------------------

/** Why an entry cannot be trusted, or null. */
function entryProblem(name: string, e: unknown): string | null {
  if (name === "") return "an entry has an empty name";
  if (!isObject(e)) return `'${name}' is not an object`;
  if (!TIERS.includes(e["tier"] as string)) return `'${name}' has tier '${String(e["tier"])}', outside the vocabulary`;
  if (!LAYERS.includes(e["layer"] as string)) return `'${name}' has layer '${String(e["layer"])}', outside org | builtin | curated | manifest`;
  for (const field of ["read-only-forms", "valueFlags", "restricted-to"]) {
    if (hasOwn(e, field) && !isStringList(e[field])) return `'${name}' field ${field} is not a list of strings`;
  }
  if (hasOwn(e, "route") && typeof e["route"] !== "string") return `'${name}' field route is not a string`;
  if (hasOwn(e, "egress") && typeof e["egress"] !== "boolean") return `'${name}' field egress is not a boolean`;
  if (hasOwn(e, "source") && typeof e["source"] !== "string") return `'${name}' field source is not a string`;
  if (hasOwn(e, "grantable") && typeof e["grantable"] !== "boolean") return `'${name}' field grantable is not a boolean`;
  if (hasOwn(e, "forms")) {
    const bad = formsProblem(e["forms"], e["tier"] as ResolverEntry["tier"], e["layer"] as ResolverLayer);
    if (bad !== null) return `'${name}' has invalid forms: ${bad}`;
  }
  for (const f of (e["read-only-forms"] as string[] | undefined) ?? []) {
    const parsed = e["tier"] === "prohibited" && e["layer"] !== "builtin" ? parseReadForm(f, true) : null;
    if (typeof parsed === "string") return `'${name}' has the read form '${f}': ${parsed}`;
  }
  return null;
}

/** Validate a parsed snapshot; throws TierSnapshotError(invalid), returns it when sound. */
export function validateSnapshot(snapshot: unknown, file: string): Snapshot {
  const fail = (why: string): never => {
    throw new TierSnapshotError("invalid", `tier snapshot ${file} is invalid: ${why}`);
  };
  if (!isObject(snapshot)) return fail("not a JSON object");
  if (snapshot["schema"] !== SCHEMA) fail(`schema is ${String(snapshot["schema"])}, expected ${SCHEMA}`);
  const commands = snapshot["commands"];
  if (!isObject(commands)) return fail("no 'commands' object");
  for (const name of Object.keys(commands)) {
    const problem = entryProblem(name, commands[name]);
    if (problem !== null) fail(problem);
  }
  return snapshot as unknown as Snapshot;
}

/** Read and validate the snapshot. Throws TierSnapshotError(missing | unreadable | invalid). */
export function loadSnapshot(file?: string): Snapshot {
  const fromEnv = process.env[ENV_FILE];
  const target = file !== undefined ? file : fromEnv !== undefined && fromEnv !== "" ? fromEnv : DEFAULT_FILE;
  let raw: string;
  try {
    raw = readFileSync(target, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      throw new TierSnapshotError("missing", `tier snapshot ${target} does not exist`);
    }
    throw new TierSnapshotError("unreadable", `tier snapshot ${target} cannot be read: ${(err as Error | null)?.message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new TierSnapshotError("invalid", `tier snapshot ${target} is not valid JSON: ${(err as Error | null)?.message}`);
  }
  return validateSnapshot(parsed, target);
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * The answer for one invocation, or null when no layer declares the command: the
 * shared resolver's answer for the entry the snapshot holds, whichever layer wrote it
 * (the manifest layer's entries are in the snapshot too; the guard reads no manifest).
 */
export function resolve(snapshot: Snapshot, name: string, args?: readonly string[]): ResolvedTier | null {
  if (typeof name !== "string" || !hasOwn(snapshot.commands, name)) return null;
  const e = snapshot.commands[name] as SnapshotEntry;
  return resolveEntry(name, e, e.layer, Array.isArray(args) ? args : []);
}
