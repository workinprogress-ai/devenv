// tiers.cjs — the command guard's tier resolver, over the generated snapshot.
//
// tools/guard/tiers.json is the resolved built-in, curated and organization layers
// (tools/lib/domain/tier-snapshot.ts writes it; the descriptor-outputs generator
// keeps it current). This module answers "what tier is this invocation?" from that
// file alone, with no dependency and no TypeScript, because it runs in a hook process
// on every terminal command. It is the same function as resolveTier in
// tools/lib/domain/command-descriptors.ts: tools/tests/ts/guard-tiers.test.ts proves
// the two equal over every declared name and every invocation in the replay corpus,
// so a change to either one that is not made to both fails the suite.
//
// The guard never encodes the layer order and never reads a descriptor file: the
// snapshot already holds, for each name, the entry of the layer that answers for it.
//
// loadSnapshot throws a TierSnapshotError (kind: missing | unreadable | invalid) for a
// snapshot that cannot be trusted; the engine turns that into a deny, never an allow.
// resolve returns the answer for one invocation, or null when no layer declares the
// command (an undeclared command is never given a default tier).
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SCHEMA = 1;
const TIERS = ["read-only", "mutating", "destructive", "restricted", "prohibited"];
const LAYERS = ["org", "builtin", "curated"];
const DEFAULT_FILE = path.join(__dirname, "tiers.json");

class TierSnapshotError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "TierSnapshotError";
    this.kind = kind;
  }
}

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");

// ---------------------------------------------------------------------------
// Read forms (the grammar documented at ReadForm in command-descriptors.ts)
// ---------------------------------------------------------------------------

/** Parse one read form; returns the form, or a string describing what is wrong. */
function parseReadForm(form) {
  const tokens = form.split(" ").filter((t) => t !== "");
  const out = { literals: [], required: [], optional: [], slots: 0, rest: false, closed: false };
  let seenNonLiteral = false;
  for (const t of tokens) {
    if (out.rest) return "'...' must be the last word of a form";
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
    } else if (/[[\]<>]/.test(t)) {
      return `unrecognized word '${t}'`;
    } else {
      if (seenNonLiteral) return `literal word '${t}' after a flag or placeholder`;
      out.literals.push(t);
    }
  }
  if (out.literals.length === 0) return "a form must start with a subcommand word";
  out.closed = out.required.length > 0 || out.optional.length > 0 || out.slots > 0 || out.rest;
  return out;
}

/** Positionals and post-subcommand flags of an invocation; a declared value flag
 *  also skips the value it consumes. `--flag=value` counts as `--flag`; everything
 *  after `--` is positional; flags before the first positional are global options. */
function scanInvocation(args, valueFlags) {
  const positionals = [];
  const flags = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--") {
      for (let j = i + 1; j < args.length; j += 1) positionals.push(args[j]);
      break;
    }
    if (a.startsWith("-") && a !== "-") {
      if (positionals.length > 0) flags.push(a.includes("=") ? a.slice(0, a.indexOf("=")) : a);
      if (valueFlags.includes(a) && i + 1 < args.length) i += 1;
      continue;
    }
    positionals.push(a);
  }
  return { positionals, flags };
}

/** Does any read form demote this invocation? An unparseable form never matches. */
function readFormDemotes(forms, args, valueFlags) {
  const { positionals, flags } = scanInvocation(args, valueFlags);
  return forms.some((f) => {
    const form = parseReadForm(f);
    if (typeof form === "string") return false;
    if (positionals.slice(0, form.literals.length).join(" ") !== form.literals.join(" ")) return false;
    if (!form.closed) return true;
    const allowed = form.required.concat(form.optional);
    if (!flags.every((x) => allowed.includes(x))) return false;
    if (!form.required.every((x) => flags.includes(x))) return false;
    const extra = positionals.length - form.literals.length;
    return form.rest ? true : extra === form.slots;
  });
}

// ---------------------------------------------------------------------------
// The snapshot
// ---------------------------------------------------------------------------

/** Why an entry cannot be trusted, or null. */
function entryProblem(name, e) {
  if (name === "") return "an entry has an empty name";
  if (!isObject(e)) return `'${name}' is not an object`;
  if (!TIERS.includes(e.tier)) return `'${name}' has tier '${String(e.tier)}', outside the vocabulary`;
  if (!LAYERS.includes(e.layer)) return `'${name}' has layer '${String(e.layer)}', outside org | builtin | curated`;
  for (const field of ["read-only-forms", "valueFlags", "restricted-to"]) {
    if (hasOwn(e, field) && !isStringList(e[field])) return `'${name}' field ${field} is not a list of strings`;
  }
  if (hasOwn(e, "route") && typeof e.route !== "string") return `'${name}' field route is not a string`;
  if (hasOwn(e, "egress") && typeof e.egress !== "boolean") return `'${name}' field egress is not a boolean`;
  for (const f of e["read-only-forms"] || []) {
    const parsed = e.tier === "prohibited" && e.layer !== "builtin" ? parseReadForm(f) : null;
    if (typeof parsed === "string") return `'${name}' has the read form '${f}': ${parsed}`;
  }
  return null;
}

/** Validate a parsed snapshot; throws TierSnapshotError(invalid), returns it when sound. */
function validateSnapshot(snapshot, file) {
  const fail = (why) => {
    throw new TierSnapshotError("invalid", `tier snapshot ${file} is invalid: ${why}`);
  };
  if (!isObject(snapshot)) fail("not a JSON object");
  if (snapshot.schema !== SCHEMA) fail(`schema is ${String(snapshot.schema)}, expected ${SCHEMA}`);
  if (!isObject(snapshot.commands)) fail("no 'commands' object");
  for (const name of Object.keys(snapshot.commands)) {
    const problem = entryProblem(name, snapshot.commands[name]);
    if (problem !== null) fail(problem);
  }
  return snapshot;
}

/** Read and validate the snapshot. Throws TierSnapshotError(missing | unreadable | invalid). */
function loadSnapshot(file) {
  const target = file === undefined ? DEFAULT_FILE : file;
  let raw;
  try {
    raw = fs.readFileSync(target, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") {
      throw new TierSnapshotError("missing", `tier snapshot ${target} does not exist`);
    }
    throw new TierSnapshotError("unreadable", `tier snapshot ${target} cannot be read: ${err && err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new TierSnapshotError("invalid", `tier snapshot ${target} is not valid JSON: ${err && err.message}`);
  }
  return validateSnapshot(parsed, target);
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * The answer for one invocation, or null when no layer declares the command.
 * { tier, source, matched, license?, route?, egress? } — the same shape and
 * values as resolveTier in command-descriptors.ts with no repo-manifest layer.
 *
 * The declared tier is the ceiling. A flag form (`--dry-run`) demotes a mutating
 * ceiling in the org and builtin layers; a read form (see parseReadForm) demotes a
 * prohibited ceiling in the org and curated layers; restricted and destructive
 * never demote. A demoted answer carries no route (nothing is being refused), and
 * only the org and curated layers carry the egress mark.
 */
function resolve(snapshot, name, args) {
  if (typeof name !== "string" || !hasOwn(snapshot.commands, name)) return null;
  const argv = Array.isArray(args) ? args : [];
  const e = snapshot.commands[name];
  const forms = e["read-only-forms"] || [];
  const valueFlags = e.valueFlags || [];
  const flagForms = forms.filter((f) => f.startsWith("--"));

  const flagDemoted =
    e.layer !== "curated" && e.tier === "mutating" && flagForms.length > 0 && argv.some((a) => flagForms.includes(a));
  const readDemoted =
    e.layer !== "builtin" && e.tier === "prohibited" && readFormDemotes(forms, argv, valueFlags);

  const out = { tier: flagDemoted || readDemoted ? "read-only" : e.tier, source: e.layer, matched: name };
  if (e.tier === "restricted" && e["restricted-to"] !== undefined) out.license = e["restricted-to"];
  if (e.tier === "prohibited" && !readDemoted && e.route !== undefined) out.route = e.route;
  if (e.layer !== "builtin" && e.egress === true) out.egress = true;
  return out;
}

module.exports = { TierSnapshotError, loadSnapshot, validateSnapshot, resolve, parseReadForm, DEFAULT_FILE, SCHEMA };
