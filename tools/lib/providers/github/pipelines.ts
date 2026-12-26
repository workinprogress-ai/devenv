// github/pipelines.ts - GitHub implementation of the pipelines domain facade.
//
// Ports the full provider_pipelines_* verb set (module-complete: run list /
// view / watch / artifacts, workflow list / run, run rerun / cancel / download).
// Optional-repo verbs carry the bash positional-repo convention: a first
// argument that is not an option/numeric rides as the repository (gh's -R);
// flags forward verbatim — the facade adds nothing.

import { load } from "js-yaml";
import { ProviderError, providerDeclareCapability, type GhOptions } from "../provider-core.ts";
import { ghApi, ghApiSync } from "./transport.ts";
import { applyJq } from "./repos.ts";

// Capability declaration (bash pipelines.bash's declaration, carried over).
providerDeclareCapability("pipelines");

export interface GhResult {
  stdout: string;
  stderr: string;
  status: number;
}

/** `-R owner/repo` when a spec is present; empty array otherwise. */
function repoArgs(spec?: string): string[] {
  const repo = spec ?? "";
  return repo === "" ? [] : ["-R", repo];
}

/** Strip an optional leading repository positional (not an option, not the
 * run id). Returns [repo, rest]. */
function splitOptionalRepo(args: string[], allowNumeric = false): { repo?: string; rest: string[] } {
  if (args.length > 0) {
    const first = args[0] as string;
    if (!first.startsWith("--") && (allowNumeric ? !/^[0-9]+$/.test(first) : true)) {
      return { repo: first, rest: args.slice(1) };
    }
  }
  return { rest: [...args] };
}

/** List workflow runs for a repository. Seam field mapping covers id →
 * databaseId (per `_gh_json_run`'s map on run list). */
export async function pipelinesRunList(
  spec: string | undefined,
  opts: { limit?: number; json?: string; jq?: string; status?: string; branch?: string } = {},
): Promise<string> {
  const { repo, rest } = splitOptionalRepo(spec !== undefined ? [spec] : []);
  const args = ["run", "list", ...repoArgs(repo)];
  if (opts.limit !== undefined) args.push("--limit", String(opts.limit));
  if (opts.status !== undefined) args.push("--status", opts.status);
  if (opts.branch !== undefined) args.push("--branch", opts.branch);
  if (opts.json !== undefined) {
    const seamMap: Record<string, string> = { id: "databaseId" };
    args.push("--json", opts.json.split(",").map((f) => seamMap[f] ?? f).join(","));
    const raw = (await ghApi(args)).stdout;
    const inverse: Record<string, string> = {};
    for (const [seam, ghName] of Object.entries(seamMap)) inverse[ghName] = seam;
    const renamed = renameJsonKeys(raw, inverse);
    // Bash order-of-operations parity (_gh_json_run): the caller's jq
    // projection applies to the renamed records, after the seam rename-back.
    if (opts.jq !== undefined) return applyJq(renamed, opts.jq);
    return renamed;
  }
  if (opts.jq !== undefined) args.push("--jq", opts.jq);
  void rest;
  return (await ghApi(args)).stdout;
}

/** View a workflow run. `json` (fields) and `jq` (program) ride to gh as
 * `--json`/`-q`; the remaining options are transport options. */
export async function pipelinesRunView(
  spec: string | undefined,
  runId: string,
  opts: GhOptions & { json?: string; jq?: string } = {},
): Promise<string> {
  const { json, jq, ...transport } = opts;
  const parts = spec !== undefined ? [spec, runId] : [runId];
  const { repo, rest } = splitOptionalRepo(parts, true);
  const runIdArg = rest[0] ?? runId;
  const args = ["run", "view", runIdArg, ...repoArgs(repo)];
  if (json !== undefined && json !== "") args.push("--json", json);
  if (jq !== undefined && jq !== "") args.push("-q", jq);
  return (await ghApi(args, transport)).stdout;
}

/** Watch a run to completion (gh streams progress; the caller owns polling
 * policy via forwarded flags like --exit-status). Resolves on gh's exit. */
export async function pipelinesRunWatch(
  spec: string | undefined,
  runId: string,
  flags: string[] = [],
): Promise<RunResult> {
  const parts = spec !== undefined ? [spec, runId] : [runId];
  const { repo, rest } = splitOptionalRepo(parts, true);
  const runIdArg = rest[0] ?? runId;
  const r = await ghApi(["run", "watch", runIdArg, ...repoArgs(repo), ...flags], {
    tolerateFailure: true,
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

/** List workflow definitions. Flags (--json FIELDS, --all, ...) forward. */
export async function pipelinesWorkflowList(
  spec: string | undefined,
  flags: string[] = [],
): Promise<string> {
  const { repo, rest } = splitOptionalRepo(spec !== undefined ? [spec] : []);
  return (await ghApi(["workflow", "list", ...repoArgs(repo), ...rest, ...flags])).stdout;
}

/** Fetch run artifacts metadata (REST surface). */
export function pipelinesRunArtifacts(repo: string, runId: string): string {
  const r = ghApiSync(["api", `/repos/${repo}/actions/runs/${runId}/artifacts`, "--jq", ".artifacts"], {
    tolerateFailure: true,
  });
  if (r.status !== 0) throw new Error(`pipelinesRunArtifacts failed for '${repo}' ${runId}: ${r.stderr.trim()}`);
  return r.stdout;
}

/** Trigger a workflow dispatch. */
export async function pipelinesWorkflowRun(
  spec: string | undefined,
  workflow: string,
  flags: string[] = [],
): Promise<RunResult> {
  const { repo, rest } = splitOptionalRepo(spec !== undefined ? [spec] : []);
  const workflowArg = rest[0] ?? workflow;
  const r = await ghApi(["workflow", "run", workflowArg, ...repoArgs(repo), ...flags], {
    tolerateFailure: true,
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

/** Rerun a workflow run. Flags (--failed, --debug) forward. */
export async function pipelinesRunRerun(
  spec: string | undefined,
  runId: string,
  flags: string[] = [],
): Promise<RunResult> {
  const parts = spec !== undefined ? [spec, runId] : [runId];
  const { repo, rest } = splitOptionalRepo(parts, true);
  const runIdArg = rest[0] ?? runId;
  const r = await ghApi(["run", "rerun", runIdArg, ...repoArgs(repo), ...flags], {
    tolerateFailure: true,
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

/** Cancel a run. */
export function pipelinesRunCancel(repo: string, runId: string): RunResult {
  const r = ghApiSync(["run", "cancel", "-R", repo, runId], { tolerateFailure: true });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

/** Download run artifacts. Flags (--name, --dir) forward. */
export async function pipelinesRunDownload(
  spec: string | undefined,
  runId: string,
  flags: string[] = [],
): Promise<RunResult> {
  const parts = spec !== undefined ? [spec, runId] : [runId];
  const { repo, rest } = splitOptionalRepo(parts, true);
  const runIdArg = rest[0] ?? runId;
  const r = await ghApi(["run", "download", runIdArg, ...repoArgs(repo), ...flags], {
    tolerateFailure: true,
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

interface RunResult {
  stdout: string;
  stderr: string;
  status: number;
}

/** Rename JSON object keys per the inverse map, recursively. */
function renameJsonKeys(raw: string, inverse: Record<string, string>): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }
  const ren = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(ren);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        out[inverse[k] ?? k] = ren(val);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(ren(parsed));
}

/** Read the logs of a run as plain text (`gh run view --log`). Each line gh
 * prints is `job<TAB>step<TAB>text`; with `step` only the lines of the step
 * with that name (case-insensitive) are returned, and a name that matches
 * nothing is an error listing the steps seen. */
export async function pipelinesRunLogs(
  repo: string,
  runId: string,
  opts: { step?: string } = {},
): Promise<string> {
  const r = await ghApi(["run", "view", runId, "--log", ...repoArgs(repo)], { tolerateFailure: true });
  if (r.status !== 0) throw new Error(`pipelinesRunLogs failed for '${repo}' ${runId}: ${r.stderr.trim()}`);
  if (opts.step === undefined || opts.step === "") return r.stdout;
  const wanted = opts.step.toLowerCase();
  const lines = r.stdout.split("\n");
  const stepOf = (line: string): string => line.split("\t")[1] ?? "";
  const kept = lines.filter((line) => stepOf(line).toLowerCase() === wanted);
  if (kept.length === 0) {
    const names = [...new Set(lines.map(stepOf).filter((n) => n !== ""))].join(", ");
    throw new Error(`step '${opts.step}' not found on run ${runId} (steps with logs: ${names})`);
  }
  return kept.join("\n") + "\n";
}

interface WorkflowJob {
  name?: unknown;
  uses?: unknown;
  strategy?: { matrix?: unknown };
}

/** The check names a workflow reports on every pull request. A trigger with a
 * filter (paths, branches, types) does not qualify: when it filters a pull
 * request out, a required check would wait forever. Neither do jobs whose check
 * name is only known at run time (matrix, reusable workflow, expression). */
export function workflowCheckNames(text: string): string[] {
  const doc = load(text) as { on?: unknown; jobs?: Record<string, WorkflowJob | null> } | null;
  const on = doc?.on;
  const unfiltered =
    on === "pull_request" ||
    (Array.isArray(on) && on.includes("pull_request")) ||
    (typeof on === "object" &&
      on !== null &&
      "pull_request" in on &&
      Object.keys((on as { pull_request: object | null }).pull_request ?? {}).length === 0);
  if (!unfiltered) return [];
  return Object.entries(doc?.jobs ?? {})
    .filter(([, job]) => job?.uses === undefined && job?.strategy?.matrix === undefined)
    .map(([id, job]) => String(job?.name ?? id))
    .filter((name) => !name.includes("${{"));
}

/** Names of the checks every pull request of the repository reports, read from
 * the workflow files on its default branch. A disabled workflow reports
 * nothing, so it is left out. No workflow folder is an empty list; anything
 * unreadable is an error. */
export async function pipelinesCheckNames(repo: string): Promise<string[]> {
  const [owner = "", name = ""] = repo.split("/");
  const query =
    'query($o:String!,$r:String!){repository(owner:$o,name:$r){object(expression:"HEAD:.github/workflows"){... on Tree{entries{name object{... on Blob{text isTruncated}}}}}}}';
  const r = await ghApi(["api", "graphql", "-f", `query=${query}`, "-f", `o=${owner}`, "-f", `r=${name}`]);
  interface Entry {
    name: string;
    object: { text?: string | null; isTruncated?: boolean } | null;
  }
  const data = JSON.parse(r.stdout) as { data?: { repository?: { object?: { entries?: Entry[] } | null } | null } };
  const repository = data.data?.repository;
  if (repository === undefined || repository === null) throw new ProviderError(`could not read the workflows of '${repo}'`);
  const listed = (repository.object?.entries ?? []).filter((e) => /\.ya?ml$/.test(e.name));
  if (listed.length === 0) return [];
  // GitHub registers a pushed file with a delay, so one it does not list yet counts as enabled.
  const off = await ghApi(["api", `repos/${repo}/actions/workflows`, "--paginate", "--jq", '.workflows[] | select(.state != "active") | .path']);
  const disabled = new Set(off.stdout.split("\n"));
  const files = listed.filter((f) => !disabled.has(`.github/workflows/${f.name}`));
  const names = files.flatMap((f) => {
    if (typeof f.object?.text !== "string" || f.object.isTruncated === true) {
      throw new ProviderError(`could not read workflow '${f.name}' of '${repo}'`);
    }
    try {
      return workflowCheckNames(f.object.text);
    } catch (err) {
      throw new ProviderError(`could not parse workflow '${f.name}' of '${repo}': ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  return [...new Set(names)];
}
