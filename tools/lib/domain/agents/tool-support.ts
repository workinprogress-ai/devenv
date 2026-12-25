// tool-support.ts — what the agent-* tools share: where the run folder is, how
// a worker is looked up, and one look at the workers of a run.
import { join } from "node:path";
import type { ToolCliResult } from "../../core/cli.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../../core/exit-codes.ts";
import { errorMessage, logError } from "../../core/logging.ts";
import { selfRoot } from "../../core/self-root.ts";
import { adapterFor, type AgentAdapter, type LiveWorker } from "./adapter.ts";
import { AgentRecordError, agentsDir, listAllRecords, listRecords, withAgentsLock, readRecord, updateRecord, type WorkerRecord } from "./records.ts";
import { readReportsAfter, reportNumbers } from "./reports.ts";
import type { WorkerView } from "./wait.ts";

export interface AgentContext {
  /** The devenv checkout the running tool belongs to. */
  root: string;
  toolsDir: string;
  /** The folder that holds all runs. */
  agents: string;
}

export function agentContext(toolUrl: string): AgentContext {
  const root = selfRoot(toolUrl);
  return { root, toolsDir: join(root, "tools"), agents: agentsDir(root) };
}

export function requireRecord(agents: string, run: string, worker: string): WorkerRecord {
  const record = readRecord(agents, run, worker);
  if (record === null) {
    const known = listRecords(agents, run).map((r) => r.worker);
    throw new AgentRecordError(known.length === 0 ? `run "${run}" has no workers` : `run "${run}" has no worker "${worker}" (it has: ${known.join(", ")})`);
  }
  return record;
}

/** A live state plus the session ID it belongs to, which a cut-off start never recorded. */
export interface ResolvedWorker extends LiveWorker {
  sessionId: string;
}

/** A start that has not recorded its session ID after this time was cut off. */
const START_MS = 3 * 60_000;

/** A killed worker restarts by itself within seconds, so one without a process and without a log entry for this long is taken as stopped. After a quiet stretch that can be early; continuing it is safe, because the adapter cancels the restart first. */
const RESTART_MS = 60_000;

/** A worker listed as working without a process counts as stopped once its log is quiet, so that it can be continued. */
function settled(adapter: AgentAdapter, r: WorkerRecord, sessionId: string, live: LiveWorker): LiveWorker {
  if (live.state !== "working" || live.hasProcess) return live;
  let last: number | null = null;
  try {
    last = adapter.lastActivity(sessionId, r.repo);
  } catch {
    last = null;
  }
  if (Date.now() - (last ?? Date.parse(r.startedAt)) <= RESTART_MS) return live;
  return { state: "stopped", detail: "its process is gone and did not restart", hasProcess: false };
}

/** The live state of each record, with one listing per CLI. A CLI that cannot be asked gives "unknown" with the reason. */
export function liveStates(records: WorkerRecord[]): Map<string, ResolvedWorker> {
  const snapshots = new Map<string, { adapter: AgentAdapter; snapshot: unknown } | { error: string }>();
  const out = new Map<string, ResolvedWorker>();
  for (const r of records) {
    const key = `${r.run}/${r.worker}`;
    if (!snapshots.has(r.cli)) {
      try {
        const adapter = adapterFor(r.cli);
        snapshots.set(r.cli, { adapter, snapshot: adapter.snapshot() });
      } catch (e) {
        snapshots.set(r.cli, { error: errorMessage(e) });
      }
    }
    const s = snapshots.get(r.cli)!;
    if ("error" in s) {
      out.set(key, { state: "unknown", detail: s.error, hasProcess: false, sessionId: r.sessionId });
      continue;
    }
    const sessionId = r.sessionId || (s.adapter.findByName(s.snapshot, r) ?? "");
    if (sessionId !== "") out.set(key, { ...settled(s.adapter, r, sessionId, s.adapter.liveState(s.snapshot, sessionId)), sessionId });
    else if (Date.now() - Date.parse(r.startedAt) < START_MS) out.set(key, { state: "working", detail: "starting", hasProcess: false, sessionId });
    else out.set(key, { state: "missing", detail: "its start was cut off; end it with agent-stop", hasProcess: false, sessionId });
  }
  return out;
}

/** A worker that has just reported needs a moment to end its turn. */
const TURN_END_MS = 60_000;

/** Like liveStateOf, but give a worker that has already reported in this turn time to end the turn. */
export function liveStateAfterReport(agents: string, record: WorkerRecord): ResolvedWorker {
  const reported = (reportNumbers(agents, record.run, record.worker).at(-1) ?? 0) > record.reportsAtSend;
  const deadline = Date.now() + TURN_END_MS;
  for (;;) {
    const live = liveStateOf(record);
    if (live.state !== "working" || !reported || Date.now() >= deadline) return live;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
}

/** One worker's live state; fails when the CLI cannot be asked, because nothing may be decided on a guess. */
export function liveStateOf(record: WorkerRecord): ResolvedWorker {
  const live = liveStates([record]).get(`${record.run}/${record.worker}`)!;
  if (live.state === "unknown") throw new Error(`cannot ask ${record.cli} for the state of worker ${record.worker}: ${live.detail}`);
  return live;
}

/**
 * After a launch or a resume: was the worker ended with agent-stop in the
 * meantime? Then its session must not go on, because no active record names it.
 */
export function stopIfEnded(agents: string, record: WorkerRecord, sessionId: string): void {
  const now = withAgentsLock(agents, () => readRecord(agents, record.run, record.worker));
  if (now !== null && !now.ended) return;
  adapterFor(record.cli).stop(sessionId);
  throw new AgentRefusal(`worker ${record.worker} was ended with agent-stop in the meantime; its session was stopped`);
}

/** Workers report; only the orchestrating session steers workers. */
export function refuseWorkerCaller(agents: string): void {
  // The user can reopen a worker's session without the variable; its session ID still gives it away.
  const session = process.env["CLAUDE_CODE_SESSION_ID"] ?? "";
  const caller = process.env["DEVENV_AGENT_WORKER"] || (session === "" ? "" : (listAllRecords(agents).find((r) => r.sessionId === session)?.worker ?? ""));
  if (caller !== "") throw new AgentRefusal(`this session is worker "${caller}"; a worker reports with agent-report and does not steer workers`);
}

/** @param read replaces the reader of reports, for a caller that goes on when one cannot be read. */
export function workerViews(agents: string, records: WorkerRecord[], read = readReportsAfter): WorkerView[] {
  const live = liveStates(records.filter((r) => !r.ended));
  return records.map((record) => {
    const numbers = reportNumbers(agents, record.run, record.worker);
    const state = live.get(`${record.run}/${record.worker}`) ?? { state: "stopped" as const, detail: "ended", hasProcess: false, sessionId: record.sessionId };
    let lastActivity: number | null = null;
    if (!record.ended) {
      try {
        lastActivity = adapterFor(record.cli).lastActivity(state.sessionId, record.repo);
      } catch {
        lastActivity = null;
      }
    }
    return {
      record,
      live: state,
      unhandled: read(agents, record.run, record.worker, record.handledReports),
      lastReport: numbers.at(-1) ?? 0,
      lastActivity,
    };
  });
}

/**
 * Numbers of the reports that still wait for the user's answer: questions and
 * handbacks since the last message to the worker. A later "user-present" or
 * "done" settles them, because the user was in the session or the work is over.
 */
export function openReports(agents: string, record: WorkerRecord, read = readReportsAfter): number[] {
  if (record.ended) return [];
  const since = read(agents, record.run, record.worker, record.reportsAtSend);
  const settledAt = since.findLastIndex((r) => r.state === "user-present" || r.state === "done");
  return since.slice(settledAt + 1).map((r) => r.number);
}

/**
 * Mark what agent-wait has returned as handled: the orchestrator is acting on
 * it. A report that arrived since then stays new, so the next wait returns it.
 */
export function markHandled(agents: string, record: WorkerRecord, change: (r: WorkerRecord) => void = () => {}): WorkerRecord {
  return updateRecord(agents, record.run, record.worker, (r) => {
    r.handledReports = Math.max(r.handledReports, r.shownReports);
    change(r);
  });
}

/** "3 h 05 min", "12 min", "40 s". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** A request the tool understood and will not carry out; exit code 3. */
export class AgentRefusal extends Error {}

/** A call the tool cannot read; exit code 2. */
export class AgentUsageError extends Error {}

export const EXIT_REFUSED = 3;

/** Run the tool's toolCli call; a parse failure is a usage error. */
export function parsed(parse: () => ToolCliResult): ToolCliResult {
  try {
    return parse();
  } catch (e) {
    throw new AgentUsageError(errorMessage(e));
  }
}

/** A required text option. */
export function need(cli: ToolCliResult, name: string): string {
  const v = cli.values[name];
  if (typeof v !== "string" || v === "") throw new AgentUsageError(`--${name} is required`);
  return v;
}

export const text = (cli: ToolCliResult, name: string): string => (typeof cli.values[name] === "string" ? (cli.values[name] as string) : "");

/** The values of an option that may be given several times. */
export const many = (cli: ToolCliResult, name: string): string[] => ((cli.values[name] as unknown as string[] | undefined) ?? []).slice();

/** Run a tool body and turn its errors into the house exit codes. */
export function runAgentTool(body: () => number): never {
  let code: number;
  try {
    code = body();
  } catch (e) {
    if (e instanceof AgentUsageError) {
      logError(e.message);
      console.error("Use --help for usage information");
      code = EXIT_MISUSE;
    } else if (e instanceof AgentRefusal) {
      console.error(e.message);
      code = EXIT_REFUSED;
    } else {
      logError(errorMessage(e));
      code = EXIT_GENERAL_ERROR;
    }
  }
  process.exit(code);
}
