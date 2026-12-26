// overview.ts — what is known about each worker of a run, put together from its
// record, its reports, its session log and its plan. Workers send no status
// messages for this; everything here is read.
import { existsSync, readFileSync } from "node:fs";
import { errorMessage } from "../../core/logging.ts";
import { parsePlan } from "../plan.ts";
import { adapterFor, type LiveState, type ModelInUse } from "./adapter.ts";
import type { WorkerRecord } from "./records.ts";
import { readReport, reportNumbers, type Report } from "./reports.ts";
import { duration, openReports, workerViews } from "./tool-support.ts";
import type { WorkerView } from "./wait.ts";

export interface PlanProgress {
  /** First phase with an open task; empty when every task is ticked. */
  phase: string;
  done: number;
  total: number;
}

export interface WorkerRow {
  run: string;
  worker: string;
  ticket: string;
  skill: string;
  kind: string;
  state: LiveState | "ended";
  detail: string;
  reports_new: number;
  reports_total: number;
  reports_open: number[];
  last_report_state: string;
  held_since: string;
  released: boolean;
  session_id: string;
  name: string;
  /** The command with which the user opens the worker. */
  open: string;
  /** Model and effort in use; empty when the worker is on the CLI's default and has not answered yet. */
  model: string;
  effort: string;
  /** A model and effort that take effect with the worker's next message; empty for none. */
  next_model: string;
  next_effort: string;
  /** ISO time of the last entry in the worker's log; empty when unknown. */
  last_active: string;
  plan_progress: PlanProgress | null;
  /** Since when the worker waits for the user (ISO time), and for what; null when it does not. */
  waiting: { since: string; why: string } | null;
  /** The user has it open, and it has reported a question or handback that they have not answered. */
  asks_again: boolean;
  notes: string[];
}

/**
 * The workers that wait for the user, the longest waiting first. One that the user
 * has left or skipped since it began to wait stands behind those that came before
 * that moment.
 */
export function waitingQueue(rows: WorkerRow[], leftAt: (row: WorkerRow) => number): { row: WorkerRow; seen: boolean }[] {
  return rows
    .filter((r) => r.waiting !== null)
    .map((row) => {
      const since = Date.parse(row.waiting!.since);
      const left = leftAt(row);
      return { row, seen: left >= since, at: Math.max(since, left) };
    })
    .sort((a, b) => a.at - b.at)
    .map(({ row, seen }) => ({ row, seen }));
}

export function planProgress(content: string): PlanProgress {
  const { tasks } = parsePlan(content);
  return { phase: tasks.find((t) => !t.done)?.phase ?? "", done: tasks.filter((t) => t.done).length, total: tasks.length };
}

/** A worker waits for the user with an open question or handback, or in a dialog. */
function waitingForUser(v: WorkerView, open: Report[]): WorkerRow["waiting"] {
  if (v.record.ended || v.live.state === "with-user") return null;
  if (v.live.state === "asking" || v.live.state === "permission") {
    return { since: new Date(v.lastActivity ?? Date.parse(v.record.startedAt)).toISOString(), why: v.live.state === "asking" ? "a question dialog is open" : "a permission prompt is open" };
  }
  return v.record.heldSince === "" ? unanswered(v, open) : null;
}

function unanswered(v: WorkerView, open: Report[]): WorkerRow["waiting"] {
  // What the user typed into the session after a report answers it, also before the worker says so.
  const spoke = v.userMessage ?? 0;
  const asked = open.filter((r) => Date.parse(r.at) >= spoke);
  if (asked.length === 0) return null;
  const questions = asked.reduce((n, r) => n + r.questions.length, 0);
  return { since: asked[0]!.at, why: `${asked.at(-1)!.state}${questions === 0 ? "" : `, ${questions} question${questions === 1 ? "" : "s"}`}` };
}

/** Everything about the given workers, with one listing per CLI. A damaged report is noted and left out. */
export function workerRows(agents: string, records: WorkerRecord[], now: number): WorkerRow[] {
  const damaged = new Map<string, Map<number, string>>();
  const read = (dir: string, run: string, worker: string, after: number): Report[] =>
    reportNumbers(dir, run, worker)
      .filter((n) => n > after)
      .flatMap((n) => {
        try {
          return [readReport(dir, run, worker, n)];
        } catch (e) {
          const key = `${run}/${worker}`;
          damaged.set(key, (damaged.get(key) ?? new Map<number, string>()).set(n, `report ${n} cannot be read: ${errorMessage(e)}`));
          return [];
        }
      });
  return workerViews(agents, records, read).map((v) => {
    const r = v.record;
    const open = openReports(agents, r, read);
    const last = read(agents, r.run, r.worker, v.lastReport - 1)[0]?.state ?? "";
    let used: ModelInUse | null = null;
    try {
      used = v.live.sessionId === "" ? null : adapterFor(r.cli).modelInUse(v.live.sessionId, r.repo);
    } catch {
      used = null;
    }
    if (used !== null && r.modelSince !== "" && used.at < Date.parse(r.modelSince)) used = null;
    return {
      run: r.run,
      worker: r.worker,
      ticket: r.ticket,
      skill: r.skill,
      kind: `${r.attended ? "attended" : "unattended"}, ${r.changesCode ? "code" : "documents"}`,
      state: r.ended ? "ended" : v.live.state,
      detail: r.ended ? "" : v.live.detail,
      reports_new: v.unhandled.length,
      reports_total: reportNumbers(agents, r.run, r.worker).at(-1) ?? 0,
      reports_open: open.map((o) => o.number),
      last_report_state: last,
      held_since: r.heldSince,
      released: r.released,
      session_id: r.sessionId,
      name: r.name,
      open: v.open,
      model: used?.model ?? r.model,
      effort: used?.effort || r.effort,
      next_model: r.ended ? "" : r.nextModel,
      next_effort: r.ended ? "" : r.nextEffort,
      last_active: v.lastActivity === null ? "" : new Date(v.lastActivity).toISOString(),
      plan_progress: r.plan !== "" && existsSync(r.plan) ? planProgress(readFileSync(r.plan, "utf8")) : null,
      waiting: waitingForUser(v, open),
      asks_again: v.live.state === "with-user" && r.heldSince === "" && unanswered(v, open) !== null,
      notes: [...notes(v, open, last, now), ...(damaged.get(`${r.run}/${r.worker}`)?.values() ?? [])],
    };
  });
}

function notes(v: WorkerView, open: Report[], last: string, now: number): string[] {
  const out: string[] = [];
  const r = v.record;
  if (open.length > 0) out.push(`open report ${open.map((o) => o.number).join(", ")}`);
  if (!r.ended && last === "done" && v.lastReport > r.reportsAtSend) out.push(`reported done (report ${v.lastReport}), not ended yet`);
  if (r.heldSince !== "") out.push(`held by the user for ${duration(now - Date.parse(r.heldSince))}`);
  else if (!r.ended && v.live.state === "with-user") out.push("open in a session of the user");
  if (!r.ended && r.nextModel !== "") out.push(`changes to ${r.nextModel}${r.nextEffort === "" ? "" : `, effort ${r.nextEffort}`} with its next message`);
  if (r.ended) out.push(r.released ? "ticket released" : "ticket still holds its place");
  else {
    const version = currentVersion(r.cli);
    if (version !== "" && version !== r.cliVersion) out.push(`${r.cli} is now ${version}, started with ${r.cliVersion}`);
  }
  return out;
}

const versions = new Map<string, string>();
/** Asked once per run of a tool; empty when the CLI cannot say. */
function currentVersion(cli: string): string {
  if (!versions.has(cli)) {
    try {
      versions.set(cli, adapterFor(cli).version());
    } catch {
      versions.set(cli, "");
    }
  }
  return versions.get(cli)!;
}

/** One line per model in use, with the workers on it. Workers that have ended use none. */
export function modelLines(rows: WorkerRow[]): string[] {
  const users = new Map<string, string[]>();
  const runs = new Set(rows.map((r) => r.run));
  for (const r of rows) {
    if (r.state === "ended") continue;
    const key = `${r.model === "" ? "(CLI default)" : r.model}${r.effort === "" ? "" : `, effort ${r.effort}`}`;
    users.set(key, [...(users.get(key) ?? []), runs.size > 1 ? `${r.run}/${r.worker}` : r.worker]);
  }
  return [...users].sort(([a], [b]) => a.localeCompare(b)).map(([model, workers]) => `${model}: ${workers.join(", ")}`);
}

const pendingModel = (r: WorkerRow): string => (r.next_model === "" ? "" : `next: ${r.next_model}`);
const cut = (line: string, width: number): string => (line.length <= width ? line : `${line.slice(0, Math.max(0, width - 1))}…`);

/** The screen of `agent-list --follow`: who needs the user, who runs, the rest, and the models. */
export function followScreen(rows: WorkerRow[], size: { columns: number; rows: number }, now: number, footer: string): string {
  const running = (r: WorkerRow): boolean => r.state === "working" || r.state === "with-user" || r.held_since !== "";
  const waiting = rows.filter((r) => r.waiting !== null).sort((a, b) => a.waiting!.since.localeCompare(b.waiting!.since));
  const groups: [string, WorkerRow[]][] = [
    ["NEEDS YOU", waiting],
    ["RUNNING", rows.filter((r) => r.waiting === null && running(r))],
    ["OTHER", rows.filter((r) => r.waiting === null && !running(r))],
  ];
  const ago = (iso: string): string => (iso === "" ? "" : `active ${duration(now - Date.parse(iso))} ago`);
  const id = (r: WorkerRow): string => (new Set(rows.map((x) => x.run)).size > 1 ? `${r.run}/${r.worker}` : r.worker);
  const width = Math.max(0, ...rows.map((r) => id(r).length));
  const body: string[] = [];
  for (const [title, members] of groups) {
    if (members.length === 0) continue;
    body.push("", cut(`${title} (${members.length})`, size.columns));
    for (const r of members) {
      const p = r.plan_progress;
      const what = r.waiting === null ? r.state : `${r.waiting.why}, waiting ${duration(now - Date.parse(r.waiting.since))}`;
      const plan = p === null ? "" : `${p.phase === "" ? "all phases done" : `phase ${p.phase}`}, ${p.done}/${p.total} tasks`;
      body.push(cut(`  ${[id(r).padEnd(width), r.ticket, what, plan, pendingModel(r), r.state === "ended" ? "" : ago(r.last_active)].filter((x) => x !== "").join("  ")}`, size.columns));
      // A command that is cut off is useless, so it may take more than one line.
      if (r.waiting !== null && r.open !== "") for (let i = 0; i < r.open.length; i += Math.max(1, size.columns - 4)) body.push(`    ${r.open.slice(i, i + Math.max(1, size.columns - 4))}`);
    }
  }
  if (rows.length === 0) body.push("", "no workers");
  const models = modelLines(rows);
  const end = [...(models.length === 0 ? [] : ["", "MODELS", ...models.map((m) => cut(`  ${m}`, size.columns))]), "", cut(footer, size.columns)];
  const room = Math.max(1, size.rows - end.length);
  const shown = body.length <= room ? body : [...body.slice(0, room - 1), cut(`  … ${body.length - room + 1} more lines; make the window taller to see them`, size.columns)];
  return [...shown, ...end].slice(-size.rows).join("\n");
}
