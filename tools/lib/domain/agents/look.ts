// look.ts — one look at the workers after the other, in a thread of its own.
// Asking the CLI for its sessions takes a second or more, and a screen that
// waited for it would not answer to a key. The thread gets one request at a time,
// so looks that take longer than the time between two of them never pile up.
import { parentPort, Worker, workerData } from "node:worker_threads";
import { errorMessage } from "../../core/logging.ts";
import { workerRows, type WorkerRow } from "./overview.ts";
import { listAllRecords, listRecords } from "./records.ts";
import { liveStates } from "./tool-support.ts";
import { trackUserSessions } from "./user-session.ts";

/** Tells the thread of startLooking from any other thread that loads this module. */
const MARK = "agent-look";

export type Look = { rows: WorkerRow[] } | { error: string };

function look(agents: string, run: string): WorkerRow[] {
  const records = run === "" ? listAllRecords(agents) : listRecords(agents, run);
  const live = liveStates(records.filter((r) => !r.ended));
  return workerRows(agents, trackUserSessions(agents, records, live), Date.now(), live);
}

export interface Looker {
  /** Ask for a look. While one runs, this asks for one more after it, however often it is called. */
  ask(): void;
  stop(): void;
}

export function startLooking(agents: string, run: string, answer: (look: Look) => void): Looker {
  const thread = new Worker(new URL(import.meta.url), { workerData: MARK });
  let looking = false;
  let again = false;
  const ask = (): void => {
    again = looking;
    if (looking) return;
    looking = true;
    thread.postMessage({ agents, run });
  };
  thread.on("message", (l: Look) => {
    looking = false;
    if (again) ask();
    answer(l);
  });
  thread.on("error", (e) => answer({ error: errorMessage(e) }));
  return {
    ask,
    stop: () => void thread.terminate(),
  };
}

if (workerData === MARK && parentPort !== null) {
  const port = parentPort;
  port.on("message", ({ agents, run }: { agents: string; run: string }) => {
    let result: Look;
    try {
      result = { rows: look(agents, run) };
    } catch (e) {
      result = { error: errorMessage(e) };
    }
    port.postMessage(result);
  });
}
