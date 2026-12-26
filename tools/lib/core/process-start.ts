// process-start.ts — which process a process ID stands for. IDs are used again,
// so an ID alone does not say that a process noted earlier is still there.
import { existsSync, readFileSync } from "node:fs";
import { signalProbe } from "./instance-lock.ts";

/** Start time of a process, so that a reused process ID is not taken for the holder; empty where it is not known. */
export function processStart(pid: number): string {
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

/** A process as text that no later process with the same ID shares; empty when it does not run. */
export function processMark(pid: number): string {
  return signalProbe(pid) ? `${pid} ${processStart(pid) || "-"}` : "";
}

/** Whether the process of a mark still runs. */
export function processRuns(mark: string): boolean {
  const [pid, start] = mark.split(" ");
  return signalProbe(Number(pid)) && (start === "-" || processStart(Number(pid)) === start);
}
