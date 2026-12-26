// tool-support.ts — what the agent-* tools share: where the run folder is, how
// a worker is looked up, and one look at the workers of a run.
import { join } from "node:path";
import type { ToolCliResult } from "../../core/cli.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../../core/exit-codes.ts";
import { errorMessage, logError } from "../../core/logging.ts";
import { readLineStdin } from "../../core/stdin-line.ts";
import { bashQuote } from "../../core/shell-quote.ts";
import { selfRoot } from "../../core/self-root.ts";
import { adapterFor, AgentCliError, type AgentAdapter, type LiveWorker } from "./adapter.ts";
import { claimedBy, releaseClaim, takeClaim, userTool } from "./claims.ts";
import { AgentRecordError, agentsDir, listAllRecords, listRecords, withAgentsLock, readRecord, updateRecord, type WorkerRecord } from "./records.ts";
import { lastTurnReport, readReport, readReportsAfter, reportNumbers, type Report, type ReportNote } from "./reports.ts";
import { readAnswersAfter } from "./answers.ts";
import type { WorkerView } from "./wait.ts";
import { workerEnv } from "./worker-env.ts";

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
    const holder = claimedBy(r);
    const sessionId = r.sessionId || (s.adapter.findByName(s.snapshot, r) ?? "");
    // While another tool has the worker, what the CLI lists is only an intermediate state.
    if (holder !== null && userTool(holder) !== null) {
      const { state, inTurn } = s.adapter.liveState(s.snapshot, sessionId);
      out.set(key, { state: "with-user", detail: `the user has it open with ${userTool(holder)}`, hasProcess: true, inTerminal: true, ...(inTurn || state === "working" ? { inTurn: true as const } : {}), sessionId });
    }
    else if (holder !== null) out.set(key, { state: "working", detail: `${holder} is changing it right now`, hasProcess: true, claimed: true, sessionId });
    else if (sessionId !== "") out.set(key, { ...settled(s.adapter, r, sessionId, s.adapter.liveState(s.snapshot, sessionId)), sessionId });
    else if (Date.now() - Date.parse(r.startedAt) < START_MS) out.set(key, { state: "working", detail: "starting", hasProcess: false, sessionId });
    else out.set(key, { state: "missing", detail: "its start was cut off; end it with agent-stop", hasProcess: false, sessionId });
  }
  return out;
}

/** A worker that has just reported needs a moment to end its turn. */
const TURN_END_MS = 60_000;

/** Like liveStateOf, but give a worker that has already reported in this turn time to end the turn. */
export function liveStateAfterReport(agents: string, record: WorkerRecord, waitMs = TURN_END_MS): ResolvedWorker {
  const reported = lastTurnReport(agents, record.run, record.worker) > record.reportsAtSend;
  const deadline = Date.now() + waitMs;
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

/** Where the user has a worker open and how they leave it there, for a refusal. */
export function openAt(record: WorkerRecord, live: LiveWorker): string {
  const { leaveHint } = adapterFor(record.cli);
  if (live.inTerminal) return `in a terminal. ${leaveHint}`;
  return record.openedIn === "vscode" ? "in VS Code; they leave it by closing its tab" : `somewhere; they leave it by closing its tab in VS Code. In a terminal: ${leaveHint}`;
}

/** Take the claim, or refuse. The caller releases it. */
export function claim(agents: string, record: WorkerRecord, tool: string): WorkerRecord {
  const claimed = takeClaim(agents, record, tool);
  if (typeof claimed !== "string") return claimed;
  throw new AgentRefusal(userTool(claimed) !== null ? `the user has worker ${record.worker} open with ${userTool(claimed)}` : `${claimed} is changing worker ${record.worker} right now; try again in a moment`);
}

/** Run a change of the worker while no other tool can start one. */
export function withClaim<T>(agents: string, record: WorkerRecord, tool: string, change: (record: WorkerRecord) => T): T {
  const claimed = claim(agents, record, tool);
  try {
    return change(claimed);
  } finally {
    releaseClaim(agents, record);
  }
}

/**
 * Give a worker a message and another model with it, and record the change. The
 * caller holds the claim and has checked that the worker is neither working nor
 * with the user.
 */
export function changeModel(ctx: AgentContext, record: WorkerRecord, sessionId: string, model: string, effort: string, prompt: string): WorkerRecord {
  const env = workerEnv(process.env, { run: record.run, worker: record.worker, toolsDir: ctx.toolsDir });
  const modelSince = new Date().toISOString();
  const request = { prompt, name: record.name, cwd: record.repo, model, effort, attended: record.attended, launchEnv: env.launchEnv, settingsEnv: { ...env.settingsEnv, DEVENV_AGENTS_DIR: ctx.agents } };
  const adapter = adapterFor(record.cli);
  const changed = adapter.changeModel(sessionId, request);
  let now: WorkerRecord;
  try {
    now = withAgentsLock(ctx.agents, () =>
      updateRecord(ctx.agents, record.run, record.worker, (r) => {
        Object.assign(r, { sessionId: changed.sessionId, model, effort, level: "", modelSince, nextModel: "", nextEffort: "" });
      }),
    );
  } catch (e) {
    // Nobody could follow a session that is not on record. The message has arrived there, so it must not be sent again.
    let outcome = "was stopped";
    try {
      if (changed.sessionId !== sessionId) adapter.stop(changed.sessionId);
    } catch (failed) {
      outcome = `could not be stopped (${errorMessage(failed)})`;
    }
    throw new AgentCliError(`the new session ${changed.sessionId} could not be recorded and ${outcome}: ${errorMessage(e)}`, "unclear");
  }
  // Two sessions with one name would only confuse the user.
  if (changed.sessionId !== sessionId) adapter.forget(sessionId);
  stopIfEnded(ctx.agents, now, changed.sessionId);
  return now;
}

/** Workers report; only the orchestrating session steers workers. */
export function refuseWorkerCaller(agents: string): void {
  // The user can reopen a worker's session without the variable; its session ID still gives it away.
  const session = process.env["CLAUDE_CODE_SESSION_ID"] ?? "";
  const caller = process.env["DEVENV_AGENT_WORKER"] || (session === "" ? "" : (listAllRecords(agents).find((r) => r.sessionId === session)?.worker ?? ""));
  if (caller !== "") throw new AgentRefusal(`this session is worker "${caller}"; a worker reports with agent-report and does not steer workers`);
}

/** For tools that are the user's alone: a terminal with a person at it, and no agent session around it. */
export function refuseAgentCaller(agents: string, why: string): void {
  refuseWorkerCaller(agents);
  const agent = (process.env["CLAUDECODE"] ?? "") !== "" || (process.env["CLAUDE_CODE_SESSION_ID"] ?? "") !== "";
  if (agent) throw new AgentRefusal(`this tool is for the user, not for an agent session: ${why}`);
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) throw new AgentRefusal(`this tool needs a terminal: ${why}`);
}

/** One question to the user at the terminal; empty when there is no answer. */
export function askUser(question: string): string {
  process.stdout.write(question);
  return readLineStdin() ?? "";
}

/**
 * Stop a worker and give it to the user; it stays theirs until it reports or is
 * taken back. Call it under a claim. Returns the state the worker was in.
 * @param cutOff also stop a worker in the middle of a turn, because the user said so.
 */
export function handOver(agents: string, record: WorkerRecord, { dryRun = false, openIn = "", cutOff = false }: { dryRun?: boolean; openIn?: "vscode" | ""; cutOff?: boolean } = {}): ResolvedWorker {
  const { worker } = record;
  const live = cutOff ? liveStateOf(record) : liveStateAfterReport(agents, record);
  if (live.state === "working" && (!cutOff || live.sessionId === "")) throw new AgentRefusal(`worker ${worker} is working (${live.detail}); wait for its report before handing it over`);
  if (live.state === "asking" || live.state === "permission") {
    throw new AgentRefusal(
      `worker ${worker} has a ${live.state === "asking" ? "question dialog" : "permission prompt"} open, and stopping it would lose the question. Either ask it with agent-send to write the question as text, or let the user answer in a terminal: ${openCommand(record)}`,
    );
  }
  if (live.state === "missing") throw new AgentRefusal(`${record.cli} does not know the session of worker ${worker} (${live.detail})`);
  if (live.state === "with-user" && live.hasProcess) throw new AgentRefusal(`worker ${worker} is open in a terminal of the user; they leave it there first`);
  if (dryRun) return live;
  if (live.state !== "with-user") adapterFor(record.cli).stop(live.sessionId);
  withAgentsLock(agents, () =>
    markHandled(agents, record, (r) => {
      // A new hold, also when there was one: what happened before it says nothing about this visit.
      if (r.heldSince === "" || live.state !== "with-user") Object.assign(r, { heldSince: new Date().toISOString(), heldBy: "", userProcess: "", userSince: "" });
      r.openedIn = openIn;
    }),
  );
  return live;
}

/** What the user does in VS Code after handOver to open the session by hand, one step per line. */
export function vscodeSteps(record: WorkerRecord, sessionId: string, windowFound: boolean): string[] {
  const adapter = adapterFor(record.cli);
  return [
    windowFound ? `VS Code has a window on ${record.repo}.` : `Open a VS Code window on the repo, in a terminal of VS Code: code ${bashQuote(record.repo)}`,
    ...adapter.vscodeHint({ sessionId, name: record.name }),
    adapter.vscodeLeaveHint,
  ];
}

/** The command with which the user opens a worker in a terminal of their own. */
export function openCommand(record: WorkerRecord): string {
  // A run folder of its own is known to this session only, not to the user's terminal.
  const dir = process.env["DEVENV_AGENTS_DIR"] ?? "";
  return `${dir === "" ? "" : `DEVENV_AGENTS_DIR=${bashQuote(dir)} `}agent-open --run ${record.run} --worker ${record.worker} --terminal`;
}

/** @param read replaces the reader of reports, for a caller that goes on when one cannot be read. */
export function workerViews(agents: string, records: WorkerRecord[], read = readReportsAfter, live = liveStates(records.filter((r) => !r.ended))): (WorkerView & { live: ResolvedWorker })[] {
  return records.map((record) => {
    const state = live.get(`${record.run}/${record.worker}`) ?? { state: "stopped" as const, detail: "ended", hasProcess: false, sessionId: record.sessionId };
    let lastActivity: number | null = null;
    let userMessage: number | null = null;
    const open = record.ended || state.sessionId === "" || state.state === "missing" ? "" : openCommand(record);
    if (!record.ended) {
      try {
        lastActivity = adapterFor(record.cli).lastActivity(state.sessionId, record.repo);
        userMessage = adapterFor(record.cli).lastUserMessage(state.sessionId, record.repo);
      } catch {
        // Without a readable log both stay unknown.
      }
    }
    const lastReport = lastTurnReport(agents, record.run, record.worker);
    const said = lastReport === 0 ? undefined : read(agents, record.run, record.worker, lastReport - 1)[0];
    const lastReportAt = Date.parse(said?.at ?? "") || null;
    return {
      record,
      live: state,
      unhandled: read(agents, record.run, record.worker, record.handledReports),
      answers: readAnswersAfter(agents, record.run, record.worker, Number(record.handledAnswers)),
      lastReport,
      lastReportAt,
      asked: said?.state === "question" || said?.state === "handback",
      lastActivity,
      userSpokeLast: userMessage !== null && lastReportAt !== null && userMessage > lastReportAt,
      userMessage,
      open,
    };
  });
}

/**
 * The reports that still wait for the user's answer: questions and
 * handbacks since the last message to the worker. A later "user-present" or
 * "done" settles them, because the user was in the session or the work is over.
 */
export function openReports(agents: string, record: WorkerRecord, read = readReportsAfter): Report[] {
  if (record.ended) return [];
  const since = read(agents, record.run, record.worker, record.reportsAtSend).filter((r) => r.state !== "note");
  const settledAt = since.findLastIndex((r) => r.state === "user-present" || r.state === "done");
  return since.slice(settledAt + 1);
}

/** The notes that --note WORKER:REPORT[:N] names, each checked to be for this ticket, with the worker they come from. */
export function notesFor(agents: string, run: string, ticket: string, items: string[]): { from: WorkerRecord; note: ReportNote }[] {
  return items.flatMap((item) => {
    const m = /^([^:]+):([1-9]\d*)(?::([1-9]\d*))?$/.exec(item);
    if (!m) throw new AgentUsageError(`--note takes WORKER:REPORT or WORKER:REPORT:N (got "${item}")`);
    const from = requireRecord(agents, run, m[1]!);
    const number = Number(m[2]);
    if (!reportNumbers(agents, run, from.worker).includes(number)) throw new AgentRefusal(`worker ${from.worker} has no report ${number}`);
    const { notes } = readReport(agents, run, from.worker, number);
    const wanted = m[3] === undefined ? notes.filter((n) => n.ticket === ticket) : notes.slice(Number(m[3]) - 1, Number(m[3]));
    if (wanted.length === 0 || wanted.some((n) => n.ticket !== ticket)) {
      throw new AgentRefusal(`${item} is no note for ticket ${ticket}${notes.length === 0 ? "" : ` (its notes are for ${notes.map((n) => n.ticket).join(", ")})`}`);
    }
    return wanted.map((note) => ({ from, note }));
  });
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
export async function runAgentTool(body: () => number | Promise<number>): Promise<never> {
  let code: number;
  try {
    code = await body();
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
