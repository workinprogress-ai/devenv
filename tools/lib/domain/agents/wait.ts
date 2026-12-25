// wait.ts — what makes agent-wait return. Pure: it judges one look at the
// workers of a run. A report is the normal signal. The other events cover a
// worker that will not produce one: it ended its turn or lost its process
// without reporting, sits in a dialog nobody will answer, or stopped moving.
import type { LiveWorker } from "./adapter.ts";
import type { WorkerRecord } from "./records.ts";
import type { Report } from "./reports.ts";

export interface WorkerView {
  record: WorkerRecord;
  live: LiveWorker;
  /** Reports above record.handledReports, in order. */
  unhandled: Report[];
  /** Number of the worker's newest report; 0 when it has none. */
  lastReport: number;
  /** Time of the last entry in the worker's log (ms), or null. */
  lastActivity: number | null;
}

export type WaitEventKind = "report" | "no-report" | "blocked" | "stalled" | "user-left";

export interface WaitEvent {
  worker: string;
  ticket: string;
  event: WaitEventKind;
  /** What happened, in a sentence for the orchestrator. */
  detail: string;
  report?: Report;
}

export interface WaitVerdict {
  events: WaitEvent[];
  /** Workers that may still produce something by themselves: working, or with the user. */
  pending: number;
  /** Workers whose turn looks over without a report; confirmed at the next look. */
  unconfirmed: string[];
  /** Per worker with events: what --handled WORKER will cover. */
  shown: { worker: string; report: number; silence: string }[];
}

/** After this long without a new log entry, a user who had the session and closed it counts as gone. */
const USER_LEFT_MS = 2 * 60_000;
/** Handing a session over can itself write to its log; only later entries show that the user worked in it. */
const HANDOVER_MS = 10_000;

/** The user has the worker: handed over by agent-open, or open in a session of their own. */
export const heldByUser = (v: WorkerView): boolean => v.record.heldSince !== "" || v.live.state === "with-user";

/**
 * @param seenQuiet workers that the previous look saw with their turn over. A
 *   killed worker restarts by itself after a few seconds, and a report can land
 *   just after a turn is listed as over, so silence counts only when two looks
 *   in a row see it.
 */
export function waitEvents(views: WorkerView[], now: number, stallMs: number, seenQuiet: ReadonlySet<string>): WaitVerdict {
  const events: WaitEvent[] = [];
  const unconfirmed: string[] = [];
  const shown: WaitVerdict["shown"] = [];
  let pending = 0;
  for (const v of views) {
    const { record } = v;
    const at = { worker: record.worker, ticket: record.ticket };
    const seen = { worker: record.worker, report: v.unhandled.at(-1)?.number ?? 0, silence: "" };
    for (const report of v.unhandled) events.push({ ...at, event: "report", detail: `report ${report.number}: ${report.state}`, report });
    const quiet = record.ended ? null : silence(v, now, stallMs);
    if (quiet === "pending") pending += 1;
    else if (quiet !== null) {
      // New log activity makes the same condition a new one.
      const key = `${quiet.key}@${v.lastActivity ?? ""}`;
      if (key !== record.handledSilence) {
        if (quiet.confirm && !seenQuiet.has(record.worker)) {
          unconfirmed.push(record.worker);
          pending += 1;
        } else {
          events.push({ ...at, event: quiet.event, detail: quiet.detail });
          seen.silence = key;
        }
      }
      if (quiet.stillRunning) pending += 1;
    }
    if (seen.report > 0 || seen.silence !== "") shown.push(seen);
  }
  return { events, pending, unconfirmed, shown };
}

interface Silence {
  key: string;
  event: WaitEventKind;
  detail: string;
  /** Believe it only at the second look. */
  confirm: boolean;
  /** The worker may still go on by itself. */
  stillRunning: boolean;
}

/** Why nothing more is to be expected from a worker; "pending" when something is, null when it has reported. */
function silence(v: WorkerView, now: number, stallMs: number): Silence | "pending" | null {
  const { record, live, lastActivity } = v;
  const log = lastActivity === null ? null : now - lastActivity;
  if (live.state === "unknown") return "pending";
  if (heldByUser(v)) {
    const usedByUser = record.heldSince !== "" && lastActivity !== null && lastActivity > Date.parse(record.heldSince) + HANDOVER_MS;
    if (live.state === "missing") {
      return { key: "user-left", event: "user-left", detail: `the user has it, but its CLI no longer lists the session (${live.detail}); ask them`, confirm: true, stillRunning: false };
    }
    const gone = live.state === "stopped" || live.state === "idle";
    if (!gone || !usedByUser || log === null || log < USER_LEFT_MS) return "pending";
    return { key: "user-left", event: "user-left", detail: `the user worked in it, it has been quiet for ${Math.round(log / 60_000)} minutes and wrote no report; ask them whether they are done`, confirm: false, stillRunning: true };
  }
  if (live.state === "working") {
    if (log === null || log <= stallMs) return "pending";
    return { key: "stalled", event: "stalled", detail: `working, but its log has not changed for ${Math.round(log / 60_000)} minutes`, confirm: false, stillRunning: true };
  }
  if (live.state === "asking" || live.state === "permission") {
    const what = live.state === "asking" ? "a question dialog is open" : "it waits for a permission decision";
    return { key: live.state, event: "blocked", detail: `${what} (${live.detail})`, confirm: false, stillRunning: false };
  }
  // idle, stopped or missing: the turn is over. Silence is an event only if this turn produced no report.
  if (v.lastReport > record.reportsAtSend) return null;
  const what = live.state === "idle" ? "it ended its turn without a report" : "it has no process and wrote no report";
  return { key: "no-report", event: "no-report", detail: `${what} (${live.detail})`, confirm: true, stillRunning: false };
}
