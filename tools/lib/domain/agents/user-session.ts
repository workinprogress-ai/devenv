// user-session.ts — a worker's session in the hands of the user: opening it for
// them, and noticing that they have left it. In a terminal the tool that opened
// it waits for its end. A session in VS Code, or one the user opened without a
// tool, has a process that the CLI lists; it is noted in the worker's record, and
// when it is gone, the user has left.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { errorMessage } from "../../core/logging.ts";
import { processMark, processRuns } from "../../core/process-start.ts";
import { adapterFor } from "./adapter.ts";
import { claimedBy, openedBy, releaseClaim, takeClaim, userTool } from "./claims.ts";
import { readRecord, runDir, updateRecord, withAgentsLock, type WorkerRecord } from "./records.ts";
import { AgentRefusal, claim, handOver, liveStateOf, vscodeSteps, type ResolvedWorker } from "./tool-support.ts";
import { openTab } from "./vscode-window.ts";

/**
 * Open a worker in this terminal until the user leaves it, without stopping it.
 * The claim keeps every other tool away meanwhile.
 * @param attach runs the CLI; replaced by a caller that has to clear the terminal first.
 */
export function openInTerminal(agents: string, record: WorkerRecord, tool: string, attach: (run: () => number, hint: string) => number = (run) => run()): void {
  const claimed = takeClaim(agents, record, openedBy(tool));
  if (typeof claimed === "string") throw new AgentRefusal(userTool(claimed) !== null ? `worker ${record.worker} is open in another terminal` : `${claimed} is changing worker ${record.worker} right now; try again in a moment`);
  try {
    if (claimed.ended) throw new AgentRefusal(`worker ${record.worker} was ended with agent-stop`);
    const live = liveStateOf(claimed);
    if (live.state === "with-user") throw new AgentRefusal(`worker ${record.worker} is open in another session already`);
    if (live.sessionId === "" || live.state === "missing") throw new AgentRefusal(`${record.cli} does not know the session of worker ${record.worker} (${live.detail})`);
    const adapter = adapterFor(record.cli);
    withAgentsLock(agents, () => updateRecord(agents, record.run, record.worker, (r) => {
      Object.assign(r, { userSince: new Date().toISOString(), userProcess: "" });
    }));
    const code = attach(() => adapter.attach(live.sessionId, record.repo), adapter.leaveHint);
    withAgentsLock(agents, () => updateRecord(agents, record.run, record.worker, left));
    if (code !== 0) throw new Error(`the CLI ended with exit code ${code} for worker ${record.worker}`);
  } finally {
    releaseClaim(agents, record);
  }
}

/** True for the first caller in a run. */
function firstInRun(agents: string, run: string, what: string): boolean {
  try {
    writeFileSync(join(runDir(agents, run), what), "", { flag: "wx" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Stop a worker and open its session in a tab of the VS Code window on its repo.
 * The claim is held until the link is sent or that has failed. Returns what
 * happened and what is left for the user to do, one line each; the worker is
 * ready for VS Code in every case.
 * @param cutOff also stop a worker in the middle of a turn, because the user said so.
 */
export async function openInVscode(agents: string, record: WorkerRecord, tool: string, { cutOff = false, progress }: { cutOff?: boolean; progress?: (line: string) => void } = {}): Promise<string[]> {
  if (record.ended) throw new AgentRefusal(`worker ${record.worker} was ended with agent-stop`);
  const claimed = claim(agents, record, tool);
  try {
    const { sessionId } = handOver(agents, claimed, { openIn: "vscode", cutOff });
    const adapter = adapterFor(record.cli);
    const result = await openTab(record.repo, (window) => adapter.vscodeLink(sessionId, window), progress);
    if (result.outcome === "failed") return [`The session was not opened in a tab: ${result.why}. To open it yourself:`, ...vscodeSteps(claimed, sessionId, result.windowFound)];
    const question = firstInRun(agents, record.run, "vscode-question-explained") ? ['When VS Code asks whether the extension may open the link, "Do not ask me again for this extension" stops that question for good. Any link can then open Claude Code without a question.'] : [];
    if (result.outcome === "opened") return [`VS Code opens the session in a tab of its window on ${record.repo}.`, adapter.vscodeLeaveHint, ...question];
    return ["VS Code got the link and has not answered yet. It is probably asking in that window whether the extension may open it: choose Open, and the session opens in a tab.", ...question, "If it asks nothing, open the session yourself:", ...vscodeSteps(claimed, sessionId, true)];
  } finally {
    releaseClaim(agents, record);
  }
}

/** Tells the thread of startOpeningInVscode from any other thread that loads this module. */
const MARK = "vscode-opening";

interface Opening {
  mark: typeof MARK;
  agents: string;
  record: WorkerRecord;
  tool: string;
  cutOff: boolean;
}

type Opened = { lines: string[] } | { error: string };

/**
 * openInVscode in a thread of its own, for a screen that has to stay usable: a new
 * window takes half a minute, and the caller can stand still for a terminal session
 * meanwhile. `done` is called once.
 */
export function startOpeningInVscode(agents: string, record: WorkerRecord, tool: string, cutOff: boolean, done: (result: Opened) => void): void {
  const thread = new Worker(new URL(import.meta.url), { workerData: { mark: MARK, agents, record, tool, cutOff } satisfies Opening });
  let over = false;
  const end = (result: Opened): void => {
    if (over) return;
    over = true;
    done(result);
    void thread.terminate();
  };
  thread.once("message", end);
  thread.once("error", (e) => end({ error: errorMessage(e) }));
  thread.once("exit", () => end({ error: `opening ${record.worker} in VS Code was cut off` }));
}

const job = workerData as Partial<Opening> | null;
if (parentPort !== null && job?.mark === MARK) {
  const port = parentPort;
  const { agents, record, tool, cutOff } = job as Opening;
  openInVscode(agents, record, tool, { cutOff }).then((lines) => port.postMessage({ lines }), (e: unknown) => port.postMessage({ error: errorMessage(e) }));
}

const left = (r: WorkerRecord): void => {
  Object.assign(r, { leftAt: new Date().toISOString(), userProcess: "", userSince: "" });
};

/**
 * Note the process of every session that the user has open, and that the user has
 * left once it is gone and the CLI does not show the session as theirs any more.
 * A worker that a tool is changing is passed over: a process that a tool ends is
 * not the user leaving. Returns the records as they are now.
 */
export function trackUserSessions(agents: string, records: WorkerRecord[], live: Map<string, ResolvedWorker>): WorkerRecord[] {
  return records.map((record) => {
    const now = live.get(`${record.run}/${record.worker}`);
    if (record.ended || now === undefined || now.claimed || now.state === "unknown") return record;
    const mark = now.userPid === undefined ? "" : processMark(now.userPid);
    const opened = now.state === "with-user" && !userTool(claimedBy(record) ?? "") && ((mark !== "" && mark !== record.userProcess) || record.userSince === "");
    const gone = now.state !== "with-user" && record.userSince !== "" && (record.userProcess === "" || !processRuns(record.userProcess));
    if (!opened && !gone) return record;
    return withAgentsLock(agents, () => {
      const current = readRecord(agents, record.run, record.worker);
      // Another tool can have changed the worker, or noted the same, since the look.
      if (current === null || current.ended || current.claim !== record.claim || current.userProcess !== record.userProcess) return current ?? record;
      return updateRecord(agents, record.run, record.worker, opened ? (r) => Object.assign(r, { userProcess: mark, userSince: r.userSince || new Date().toISOString() }) : left);
    });
  });
}
