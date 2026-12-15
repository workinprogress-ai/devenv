// domain/kube/kube.ts — Kubernetes listing + resolution primitives (listing
// lives here; interactive pickers are ui flows in the calling tools).
//
// Every context-bearing kubectl call goes through this module, so the explicit
// --context a wrapper was given reaches resolution and the final call alike
// (the single exception is kubectl's client-version probe, which targets no
// cluster). All commands are argv arrays (never shell strings), so
// user-supplied patterns/namespaces are never interpolated into a shell; regex
// filters reach kubectl's JSON output through jq's --arg binding exactly as
// the bash lib did (metacharacter-safe).

import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { errorMessage } from "../../core/logging.ts";
import { SPAWN_MAX_BUFFER, assertSpawnCompleted } from "../../core/spawn.ts";

// ---------------------------------------------------------------------------
// Explicit context
// ---------------------------------------------------------------------------

let explicitContext: string | undefined;

/** Pin every kubectl call this process makes to one context (`--context NAME`).
 * Unset (undefined) keeps kubectl's own active-context behaviour. */
export function setKubeContext(name: string | undefined): void {
  explicitContext = name;
}

/** The explicit context set for this process, if any. */
export function kubeContext(): string | undefined {
  return explicitContext;
}

/** Apply a wrapper's parsed `--context` value: an empty value or a `--context`
 * forwarded to the child command is a usage error (throws), because the
 * forwarded copy would target a different cluster than resolution did. */
export function applyKubeContext(value: unknown, forwarded: readonly string[] = []): void {
  if (forwarded.some((a) => a === "--context" || a.startsWith("--context="))) {
    throw new Error("--context belongs before the resource word (or before the forwarded command), not among the forwarded arguments");
  }
  if (value === undefined) return;
  if (typeof value !== "string" || value === "") throw new Error("--context requires a context name");
  setKubeContext(value);
}

/** kubeconfig-only verbs: they read or edit the kubeconfig itself and take no target. */
const KUBECONFIG_VERBS = new Set(["current-context", "get-contexts", "use-context"]);

/** Insert the explicit context after the verb's arguments and before any `--`
 * separator (what follows `--` belongs to the child command). */
function withContext(args: string[]): string[] {
  if (explicitContext === undefined) return args;
  if (args[0] === "config" && KUBECONFIG_VERBS.has(args[1] ?? "")) return args;
  const sep = args.indexOf("--");
  const at = sep === -1 ? args.length : sep;
  return [...args.slice(0, at), "--context", explicitContext, ...args.slice(at)];
}

/** The one seam for kubectl in this module: tests assert the argv through
 * this function; the recording-stub suites drive it via PATH. */
export function spawnKubectl(args: string[], opts?: { input?: string }): { stdout: string; stderr: string; status: number } {
  const argv = withContext(args);
  const r = spawnSync("kubectl", argv, { encoding: "utf8", maxBuffer: SPAWN_MAX_BUFFER, ...(opts?.input === undefined ? {} : { input: opts.input }) });
  assertSpawnCompleted(r, ["kubectl", ...argv]);
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status ?? 1 };
}

/** Streaming kubectl run (stdio inherited — kubectl's live output reaches
 * the terminal). The complement of spawnKubectl for the tools whose kubectl
 * calls are interactive or long-running (exec/logs/delete/scale). */
export function spawnKubectlInherit(args: string[], opts?: { input?: string }): { ok: boolean; status: number } {
  const r = spawnSync("kubectl", withContext(args), opts?.input === undefined ? { stdio: "inherit" } : { stdio: ["pipe", "inherit", "inherit"], input: opts.input });
  return { ok: r.status === 0, status: r.status ?? 1 };
}

/** Long-lived kubectl child with piped output (port-forward): the asynchronous
 * complement of spawnKubectl, carrying the same explicit context. */
export function spawnKubectlStream(args: string[]): ChildProcess {
  return spawn("kubectl", withContext(args), { stdio: ["ignore", "pipe", "pipe"] });
}

/** Exit status when the user declines a destructive-action confirmation */
export const KUBE_CONFIRM_DECLINED_STATUS = 130;

/** True when interactive picking is allowed: TTY on stdin and
 * KUBE_NO_INTERACTIVE unset/0 (the bash `_kube_interactive` contract). */
export function kubeInteractive(): boolean {
  return process.env.KUBE_NO_INTERACTIVE !== "1" && process.stdin.isTTY === true;
}

// ---------------------------------------------------------------------------
// Namespaces
// ---------------------------------------------------------------------------

/** List all namespace names. Throws (caller decides) when kubectl fails. */
export function listNamespaces(): string[] {
  const { stdout, status } = spawnKubectl(["get", "namespaces", "-o", "json"]);
  if (status !== 0) throw new Error("kubectl get namespaces failed");
  return namesFromJson(stdout);
}

/** True when the namespace exists. */
export function namespaceExists(ns: string): boolean {
  if (ns === "") throw new Error("Namespace name is required");
  return spawnKubectl(["get", "namespace", ns]).status === 0;
}

// ---------------------------------------------------------------------------
// Resource listing (one implementation for pods/deployments/statefulsets)
// ---------------------------------------------------------------------------

/** Extract `.items[].metadata.name` from kubectl JSON output. */
function namesFromJson(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as { items?: Array<{ metadata?: { name?: string } }> };
    return (parsed.items ?? [])
      .map((it) => it.metadata?.name ?? "")
      .filter((n) => n !== "");
  } catch {
    return [];
  }
}

export interface ListOptions {
  namespace?: string;
  /** Regex pattern matched against resource names (jq test() semantics). */
  filter?: string;
}

/** List resource names of KIND (pods/deployments/statefulsets/...). The
 * filter rides as a jq --arg variable — never interpolated into the program
 * — so regex metacharacters in user input are safe (bash parity). */
export function listResources(kind: string, opts: ListOptions = {}): string[] {
  const args = ["get", kind];
  if (opts.namespace) args.push("-n", opts.namespace);
  args.push("-o", "json");
  const { stdout, status } = spawnKubectl(args);
  if (status !== 0) throw new Error(`kubectl get ${kind} failed`);
  const names = namesFromJson(stdout);
  if (!opts.filter) return names;
  let re: RegExp;
  try {
    re = new RegExp(opts.filter, "i");
  } catch {
    throw new Error(`invalid filter pattern: ${opts.filter}`);
  }
  return names.filter((n) => re.test(n));
}

export function listPods(opts: ListOptions = {}): string[] {
  return listResources("pods", opts);
}

export function listDeployments(opts: ListOptions = {}): string[] {
  return listResources("deployments", opts);
}

export function listStatefulsets(opts: ListOptions = {}): string[] {
  return listResources("statefulsets", opts);
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** Case-insensitive substring matches of CANDIDATE against NAMES. */
export function partialMatches(candidate: string, names: string[]): string[] {
  const c = candidate.toLowerCase();
  return names.filter((n) => n.toLowerCase().includes(c));
}

/** Resolve a namespace: explicit arg → KUBE_NAMESPACE env → exact match →
 * partial-match (unique auto-selects) → [caller handles ambiguity/picker]
 * → current-context default. The interactive legs live in the calling
 * tools (ui flows); this returns either a resolved name or a structured
 * "needs interaction" result. */
export type NamespaceResolution =
  | { kind: "resolved"; ns: string }
  | { kind: "unreachable"; message: string }
  | { kind: "ambiguous"; candidate: string; matches: string[] }
  | { kind: "no-match"; candidate: string; available: string[] };

export function resolveNamespace(argNs: string): NamespaceResolution {
  const candidate = argNs || process.env.KUBE_NAMESPACE || "";
  if (candidate !== "" && namespaceExists(candidate)) {
    return { kind: "resolved", ns: candidate };
  }
  let all: string[];
  try {
    all = listNamespaces();
  } catch {
    return { kind: "unreachable", message: "Could not list namespaces (kubectl cluster unreachable?)" };
  }
  if (all.length === 0) {
    return { kind: "unreachable", message: "No namespaces returned by cluster" };
  }
  if (candidate !== "") {
    const matches = partialMatches(candidate, all);
    if (matches.length === 1) return { kind: "resolved", ns: matches[0] as string };
    if (matches.length > 1) return { kind: "ambiguous", candidate, matches };
    return { kind: "no-match", candidate, available: all };
  }
  // Nothing given: the caller decides interactive-vs-default; expose the
  // context default for the non-interactive leg here.
  return { kind: "resolved", ns: currentNamespaceDefault() };
}

/** The context kubectl calls target — the explicit one when set, otherwise the
 * kubeconfig current-context, or "unknown" when it cannot be read — shown in
 * confirmation prompts so the target cluster is never implicit. */
export function currentContext(): string {
  if (explicitContext !== undefined) return explicitContext;
  const { stdout, status } = spawnKubectl(["config", "current-context"]);
  return status === 0 && stdout.trim() !== "" ? stdout.trim() : "unknown";
}

/** The kubectl current-context default namespace (or "default"), with the
 * trailing hint text owned by the caller. */
export function currentNamespaceDefault(): string {
  const { stdout } = spawnKubectl(["config", "view", "--minify", "--output", "jsonpath={..namespace}"]);
  return stdout.trim() !== "" ? stdout.trim() : "default";
}

/** Resolve a name fragment to exactly one resource: refuses on zero matches
 * (candidates would be unhelpfully empty) and on multiple matches so a
 * partial name can never touch an unintended resource. Returns the single
 * name, or a structured refusal with the candidates. */
export type SingleMatchResolution =
  | { kind: "single"; name: string }
  | { kind: "none"; message: string }
  | { kind: "ambiguous"; matches: string[] };

export function resolveSingleMatch(
  listFn: (opts: ListOptions) => string[],
  opts: ListOptions,
): SingleMatchResolution {
  let matches: string[];
  try {
    matches = listFn(opts);
  } catch (err) {
    return { kind: "none", message: errorMessage(err) };
  }
  if (matches.length === 0) {
    return { kind: "none", message: `No matching resources found for pattern: ${opts.filter ?? ""}` };
  }
  if (matches.length > 1) {
    return { kind: "ambiguous", matches };
  }
  return { kind: "single", name: matches[0] as string };
}

/** Get a pod/deployment's JSON description (get_pod_info/get_deployment_info
 * parity). Caller decides output. */
export function getResourceJson(kind: string, name: string, ns?: string): string {
  const args = ["get", kind, name];
  if (ns) args.push("-n", ns);
  args.push("-o", "json");
  const { stdout, status } = spawnKubectl(args);
  if (status !== 0) throw new Error(`kubectl get ${kind} ${name} failed`);
  return stdout;
}
