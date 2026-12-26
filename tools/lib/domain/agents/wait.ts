// wait.ts — what makes agent-wait return. Pure: it judges one look at the
// workers of a run. A report is the normal signal. The other events cover a
// worker that will not produce one: it ended its turn or lost its process
// without reporting, sits in a dialog nobody will answer, or stopped moving.
import type { LiveWorker } from "./adapter.ts";
import type { PanelAnswer } from "./answers.ts";
import type { WorkerRecord } from "./records.ts";
import type { Report } from "./reports.ts";

export interface WorkerView {
  record: WorkerRecord;
  live: LiveWorker;
  /** Reports above record.handledReports, in order. */
  unhandled: Report[];
  /** What the user answered in the control panel and the orchestrator has not handled, in order. */
  answers: PanelAnswer[];
  /** Number of the worker's newest report that is not a note; 0 when it has none. */
  lastReport: number;
  /** Time of that report (ms), or null. */
  lastReportAt: number | null;
  /** That report is a question or a handback. */
  asked: boolean;
  /** Time of the last entry in the worker's log (ms), or null. */
  lastActivity: number | null;
  /** Time of the last message the user typed into the session (ms), or null. */
  userMessage: number | null;
  /** That message came after the worker's newest report. */
  userSpokeLast: boolean;
  /** The command with which the user opens the worker; empty when it has ended or has no session. */
  open: string;
}

export type WaitEventKind = "report" | "no-report" | "blocked" | "stalled" | "user-left" | "open-quiet" | "user-active" | "answered";

export interface WaitEvent {
  worker: string;
  ticket: string;
  event: WaitEventKind;
  /** What happened, in a sentence for the orchestrator. */
  detail: string;
  /** The command with which the user opens the worker, when it waits for the user. */
  open?: string;
  report?: Report;
  /** The user's answer or approval, for "answered". */
  answer?: PanelAnswer;
}

export interface WaitVerdict {
  events: WaitEvent[];
  /** Workers that have not ended. The user can open any of them at any time, so each may still report. */
  pending: number;
  /** A worker may change without a new report: it works, the user has it, its CLI gave no answer, or its silence is not confirmed yet. */
  watch: boolean;
  /** Workers whose turn looks over without a report; confirmed at the next look. */
  unconfirmed: string[];
  /** Per worker with events: what --handled WORKER will cover. */
  shown: { worker: string; report: number; silence: string; active: string; answers: number }[];
}

/** After this long without a new log entry, a user who had the session and closed it counts as gone. */
const USER_LEFT_MS = 2 * 60_000;
/** Handing a session over can itself write to its log; only later entries show that the user worked in it. */
const HANDOVER_MS = 10_000;
/** After this long without a new log entry, the user may have forgotten a session that they have open. */
const OPEN_QUIET_MS = 10 * 60_000;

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
  let watch = false;
  for (const v of views) {
    const { record, live } = v;
    const at = { worker: record.worker, ticket: record.ticket };
    const seen = { worker: record.worker, report: v.unhandled.at(-1)?.number ?? 0, silence: "", active: "", answers: v.answers.at(-1)?.number ?? 0 };
    const open = v.open === "" ? {} : { open: v.open };
    for (const report of v.unhandled) {
      const forUser = report.state === "question" || report.state === "handback";
      events.push({ ...at, event: "report", detail: `report ${report.number}: ${report.state}`, ...(forUser ? open : {}), report });
    }
    for (const answer of v.answers) {
      const what = answer.approved.length > 0 ? `approved ${answer.approved.length} request${answer.approved.length === 1 ? "" : "s"} of` : answer.question === null ? "answered" : `answered question ${answer.question} of`;
      events.push({ ...at, event: "answered", detail: `in the control panel the user ${what} report ${answer.report}; the worker has it already`, answer });
    }
    // The user answered in the session, or asked something back; only the next report says which.
    const active = String(v.lastReport);
    if (!record.ended && v.asked && v.userSpokeLast && (live.state === "working" || live.inTurn) && record.handledActive !== active) {
      events.push({ ...at, event: "user-active", detail: `the user has written in the session since report ${active}, and the worker works again` });
      seen.active = active;
    }
    const quiet = record.ended ? null : silence(v, now, stallMs);
    if (quiet === "pending") watch = true;
    else if (quiet !== null) {
      // New log activity makes the same condition a new one.
      const key = quiet.once ? quiet.key : `${quiet.key}@${v.lastActivity ?? ""}`;
      if (key !== record.handledSilence) {
        if (quiet.confirm && !seenQuiet.has(record.worker)) {
          unconfirmed.push(record.worker);
          watch = true;
        } else {
          events.push({ ...at, event: quiet.event, detail: quiet.detail, ...(quiet.event === "blocked" ? open : {}) });
          seen.silence = key;
        }
      }
      if (quiet.stillRunning) watch = true;
    }
    if (seen.report > 0 || seen.silence !== "" || seen.active !== "" || seen.answers > 0) shown.push(seen);
  }
  return { events, pending: views.filter((v) => !v.record.ended).length, watch, unconfirmed, shown };
}

interface Silence {
  key: string;
  event: WaitEventKind;
  detail: string;
  /** Believe it only at the second look. */
  confirm: boolean;
  /** The worker may still go on by itself. */
  stillRunning: boolean;
  /** The key names one moment, so later activity does not make it new. */
  once?: true;
}

/** Why nothing more is to be expected from a worker; "pending" when something is, null when it has reported. */
function silence(v: WorkerView, now: number, stallMs: number): Silence | "pending" | null {
  const { record, live, lastActivity } = v;
  const log = lastActivity === null ? null : now - lastActivity;
  if (live.state === "unknown" || live.claimed) return "pending";
  // A worker that the user has been given counts as theirs until it reports, but nobody is in it
  // when it is listed as working or in a dialog, so those need somebody all the same.
  if (live.state === "with-user") {
    const quiet = now - Math.max(Date.parse(record.userSince) || now, lastActivity ?? 0);
    if (live.inTurn || quiet < OPEN_QUIET_MS) return "pending";
    return { key: `open-quiet:${record.userSince}`, event: "open-quiet", detail: `the user has it open, and nothing has happened in it for ${Math.round(quiet / 60_000)} minutes`, confirm: false, stillRunning: true };
  }
  if (live.state === "working") {
    if (log === null || log <= stallMs) return "pending";
    return { key: "stalled", event: "stalled", detail: `working, but its log has not changed for ${Math.round(log / 60_000)} minutes`, confirm: false, stillRunning: true };
  }
  if (live.state === "asking" || live.state === "permission") {
    const what = live.state === "asking" ? "a question dialog is open" : "it waits for a permission decision";
    return { key: live.state, event: "blocked", detail: `${what} (${live.detail})`, confirm: false, stillRunning: false };
  }
  // A tool saw the user leave, and they typed nothing since. They can leave before the worker
  // has reported that they came; their message is older than that hold.
  const leftAt = Date.parse(record.leftAt) || 0;
  const came = record.heldBy === "report" && v.userMessage !== null ? v.userMessage : Math.max(Date.parse(record.heldSince) || 0, v.userMessage ?? 0);
  const sawLeave = leftAt > 0 && leftAt >= came;
  // A VS Code window that reloads ends the session and starts it again, so a second look has to agree.
  const left = (what: string): Silence | "pending" => {
    if (!sawLeave && (log === null || log < USER_LEFT_MS)) return "pending";
    return { ...(sawLeave ? { key: `user-left:${record.leftAt}`, once: true as const } : { key: "user-left" }), event: "user-left", detail: `the user worked in it and ${sawLeave ? "left" : `it has been quiet for ${Math.round(log! / 60_000)} minutes`}, ${what}; have it report where things stand`, confirm: true, stillRunning: true };
  };
  if (record.heldSince !== "") {
    if (live.state === "missing") {
      return { key: "user-left", event: "user-left", detail: `the user has it, but its CLI no longer lists the session (${live.detail}); ask them`, confirm: true, stillRunning: false };
    }
    // Reported by the worker, the user has been there for certain. After agent-open only a later entry shows it.
    const used = record.heldBy === "report" || (lastActivity !== null && lastActivity > Date.parse(record.heldSince) + HANDOVER_MS);
    return used || sawLeave ? left("without a report") : "pending";
  }
  // idle, stopped or missing: the turn is over. Silence is an event only if this turn produced no report,
  // or the user went on after it and the report no longer says where things stand.
  if (v.lastReport > record.reportsAtSend) {
    if (v.userSpokeLast && live.state !== "missing") return left("without a new report");
    // Nothing to ask the worker, but a message or an agent-stop may have been waiting for this.
    if (leftAt <= (v.lastReportAt ?? Infinity)) return null;
    return { key: `user-left:${record.leftAt}`, once: true, event: "user-left", detail: `the user had it open and left; its report ${v.lastReport} still says where things stand`, confirm: true, stillRunning: true };
  }
  const what = live.state === "idle" ? "it ended its turn without a report" : "it has no process and wrote no report";
  return { key: "no-report", event: "no-report", detail: `${what} (${live.detail})`, confirm: true, stillRunning: false };
}
