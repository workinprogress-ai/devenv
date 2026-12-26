// claims.ts — one tool at a time per worker. A tool that continues, reopens or
// changes a worker's session takes several steps; a second tool in between could
// start a copy of the session or send a message to one that is being replaced.
// The claim is in the worker's record and names the process that holds it. A
// claim whose process is gone does not count, so a killed tool blocks nothing.
import { existsSync, readFileSync } from "node:fs";
import { signalProbe } from "../../core/instance-lock.ts";
import { readRecord, updateRecord, withAgentsLock, type WorkerRecord } from "./records.ts";

/** Start time of a process, so that a reused process ID is not taken for the holder; empty where it is not known. */
function processStart(pid: number): string {
  const path = `/proc/${pid}/stat`;
  if (!existsSync(path)) return "";
  try {
    // The command name, in parentheses, can contain spaces; the start time is the 20th field after it.
    const stat = readFileSync(path, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? "";
  } catch {
    return "";
  }
}

const mine = (tool: string): string => [process.pid, processStart(process.pid) || "-", tool].join(" ");

/** The tool of another process that holds the worker now; null when none does. */
export function claimedBy(record: WorkerRecord): string | null {
  const [pid, start, tool] = record.claim.split(" ");
  if (tool === undefined || Number(pid) === process.pid || !signalProbe(Number(pid))) return null;
  return start === "-" || processStart(Number(pid)) === start ? tool : null;
}

/** Take the worker for this process. Returns the record as it is now, or the name of the tool that has the worker. */
export function takeClaim(agents: string, record: WorkerRecord, tool: string): WorkerRecord | string {
  return withAgentsLock(agents, () => {
    const now = readRecord(agents, record.run, record.worker) ?? record;
    const other = claimedBy(now);
    return other ?? updateRecord(agents, record.run, record.worker, (r) => {
      r.claim = mine(tool);
    });
  });
}

export function releaseClaim(agents: string, record: WorkerRecord): void {
  withAgentsLock(agents, () => {
    const now = readRecord(agents, record.run, record.worker);
    if (now !== null && now.claim.startsWith(`${process.pid} `)) updateRecord(agents, record.run, record.worker, (r) => {
      r.claim = "";
    });
  });
}
