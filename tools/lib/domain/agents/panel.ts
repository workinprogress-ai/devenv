// panel.ts — what agent-control-panel shows and does. Pure: from the workers, the
// state of the panel and a key it decides what is on the screen and what
// happens next. It knows neither the terminal nor the CLI.
import { isAbsolute, join } from "node:path";
import { modelLines, type WorkerRow } from "./overview.ts";
import { isApproval, type Report, type ReportNote, type ReportQuestion } from "./reports.ts";
import { editText } from "../../core/text-input.ts";
import { duration } from "./tool-support.ts";

export interface PanelKey {
  name: string;
  text: string;
}

export interface PanelLine {
  text: string;
  heading?: boolean;
}

export interface PanelState {
  /** The highlighted worker (rowId); empty when there is none. */
  selected: string;
  /** The number of each worker. It stays while the panel runs, so that it never comes to mean another worker. */
  numbers: ReadonlyMap<string, number>;
  scroll: number;
  /** Ended workers of released tickets are in the list too. */
  showEnded: boolean;
  /** Digits typed so far, for a number with more than one. */
  digits: string;
  digitsAt: number;
  /** A question that the next key answers: y does the action, and with `answer`, a starts an answer instead. Null for none. */
  confirm: { text: string; action: PanelAction; answer?: AnswerTo } | null;
  /** The user picks one of several questions of a report; null when not. */
  pick: { kind: "answer" | "approve"; id: string; report: number; options: number[] } | null;
  /** The answer that the user is typing; null when there is none. */
  input: (AnswerTo & { value: string }) | null;
  message: string;
  /** Workers (rowId) whose session is being opened in VS Code. */
  opening: ReadonlySet<string>;
}

/** What an answer belongs to; `question` null means the whole report. */
export interface AnswerTo {
  id: string;
  report: number;
  question: number | null;
}

export type PanelAction =
  | { do: "quit" }
  | { do: "open"; id: string }
  | { do: "vscode"; id: string; cutOff: boolean }
  /** `seen`: the worker's last report when the user decided. After a newer one the panel asks again. */
  | ({ do: "answer"; words: string; seen: number } & AnswerTo)
  | ({ do: "approve"; seen: number } & AnswerTo);

export const newPanel = (): PanelState => ({ selected: "", numbers: new Map(), scroll: 0, showEnded: false, digits: "", digitsAt: 0, confirm: null, pick: null, input: null, message: "", opening: new Set() });

/** The digits of one number are typed within this time. */
const DIGITS_MS = 1500;

export const rowId = (r: { run: string; worker: string }): string => `${r.run}/${r.worker}`;

/** The workers in the order of the list: who needs the user, the longest waiting first, who runs, the rest. */
export function panelGroups(rows: WorkerRow[]): { title: string; rows: WorkerRow[] }[] {
  const running = (r: WorkerRow): boolean => r.state === "working" || r.state === "with-user" || r.held_since !== "";
  const waiting = rows.filter((r) => r.waiting !== null).sort((a, b) => a.waiting!.since.localeCompare(b.waiting!.since));
  return [
    { title: "NEEDS YOU", rows: waiting },
    { title: "RUNNING", rows: rows.filter((r) => r.waiting === null && running(r)) },
    { title: "OTHER", rows: rows.filter((r) => r.waiting === null && !running(r)) },
  ].filter((g) => g.rows.length > 0);
}

/** Nothing more happens to these, and nothing is owed for them. */
const over = (r: WorkerRow): boolean => r.state === "ended" && r.released && r.reports_new === 0;
const visible = (state: PanelState, rows: WorkerRow[]): WorkerRow[] => (state.showEnded ? rows : rows.filter((r) => !over(r)));
const ordered = (state: PanelState, rows: WorkerRow[]): WorkerRow[] => panelGroups(visible(state, rows)).flatMap((g) => g.rows);

/** Take in a new list: number the workers that are new, and keep the highlight on its worker. */
export function withRows(state: PanelState, rows: WorkerRow[]): PanelState {
  const ids = ordered(state, rows).map(rowId);
  const numbers = new Map(state.numbers);
  for (const id of ids) if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
  const selected = ids.includes(state.selected) ? state.selected : (ids[0] ?? "");
  if (selected !== state.selected) state = { ...state, input: null, pick: null, confirm: null };
  return { ...state, numbers, selected, scroll: selected === state.selected ? state.scroll : 0 };
}

const requested = (q: ReportQuestion): string => (q.file === undefined ? q.text : `${q.text} (${q.file})`);

/** Ask for the second key of an approval. */
function confirmApproval(state: PanelState, to: AnswerTo, asked: Report): PanelState {
  const what = asked.questions.filter((q, i) => isApproval(q) && (to.question === null || to.question === i + 1));
  return { ...state, confirm: { text: `Approve ${what.map(requested).join(", and ")}? Press y to approve, any other key to go back.`, action: { do: "approve", seen: to.report, ...to } } };
}

/** Start an answer; a question that needs a discussion is offered in the session first. */
function startAnswer(state: PanelState, to: AnswerTo, asked: Report): PanelState {
  if (to.question === null || asked.questions[to.question - 1]!.kind !== "discuss") return { ...state, input: { ...to, value: "" } };
  return { ...state, confirm: { text: "The worker wants to discuss this question. Press y to open it here, a to answer in one line anyway, any other key to go back.", action: { do: "open", id: to.id }, answer: to } };
}

/** The answer was sent: the line goes away. */
export const sent = (state: PanelState, message: string): PanelState => ({ ...state, input: null, message });

/**
 * The worker has reported again since the user began, so what they wrote or approve
 * may not fit any more. Their text stays.
 */
export const askAgain = (state: PanelState, worker: string, action: PanelAction & { do: "answer" | "approve" }, last: number): PanelState => ({
  ...state,
  confirm: { text: `${worker} has reported again since you began; its report is shown above. Press y to ${action.do === "answer" ? "send your answer" : "approve"} anyway, any other key to go back.`, action: { ...action, seen: last } },
});

export interface PressedIn {
  /** How the text was placed when it was last drawn. */
  scroll: number;
  page: number;
  now: number;
  /** The newest report of the highlighted worker that waits for an answer; null for none. */
  asked: Report | null;
}

export function press(state: PanelState, rows: WorkerRow[], key: PanelKey, { scroll, page, now, asked }: PressedIn): { state: PanelState; action: PanelAction | null } {
  const quiet: PanelState = { ...state, digits: "", message: "", confirm: null, pick: null };
  const stay = (next: PanelState): { state: PanelState; action: null } => ({ state: next, action: null });
  if (key.name === "interrupt") return { state: quiet, action: { do: "quit" } };
  const letter = key.name === "text" ? key.text.toLowerCase() : "";
  if (state.confirm !== null) {
    if (letter === "y") return { state: quiet, action: state.confirm.action };
    return stay(letter === "a" && state.confirm.answer !== undefined ? { ...quiet, input: { ...state.confirm.answer, value: "" } } : quiet);
  }
  const scrolled = key.name === "pageup" || key.name === "pagedown" ? { ...quiet, scroll: Math.max(0, scroll + (key.name === "pageup" ? -1 : 1) * Math.max(1, page - 1)) } : null;
  if (state.input !== null) {
    const { value, ...to } = state.input;
    if (key.name === "escape") return stay({ ...quiet, input: null });
    if (key.name === "enter") return value.trim() === "" ? stay(quiet) : { state: quiet, action: { do: "answer", words: value, seen: to.report, ...to } };
    return stay(scrolled ?? { ...quiet, input: { ...to, value: editText(value, key) } });
  }
  if (state.pick !== null) {
    const { kind, options, ...of } = state.pick;
    const question = letter === "a" ? null : options.includes(Number(letter)) && letter !== "" ? Number(letter) : undefined;
    if (question === undefined || asked?.number !== of.report) return stay(quiet);
    return stay((kind === "answer" ? startAnswer : confirmApproval)(quiet, { ...of, question }, asked));
  }

  const list = ordered(state, rows);
  const at = list.findIndex((r) => rowId(r) === state.selected);
  const select = (row: WorkerRow | undefined, digits = ""): { state: PanelState; action: null } =>
    stay(row === undefined || rowId(row) === state.selected ? { ...quiet, digits, digitsAt: now } : { ...quiet, digits, digitsAt: now, selected: rowId(row), scroll: 0 });
  if (key.name === "up") return select(list[Math.max(0, at - 1)]);
  if (key.name === "down") return select(list[Math.min(list.length - 1, at + 1)]);
  if (scrolled !== null) return stay(scrolled);
  if (key.name === "text" && /^\d+$/.test(key.text)) {
    const numbered = (digits: string): WorkerRow | undefined => list.find((r) => state.numbers.get(rowId(r)) === Number(digits));
    const longer = now - state.digitsAt <= DIGITS_MS ? state.digits + key.text : key.text;
    const row = numbered(longer) ?? numbered(key.text);
    if (row !== undefined) return select(row, numbered(longer) === row ? longer : key.text);
    return stay({ ...quiet, digits: longer, digitsAt: now, message: `There is no worker ${longer}.` });
  }
  if (letter === "q") return { state: quiet, action: { do: "quit" } };
  if (letter === "e") return stay(withRows({ ...quiet, showEnded: !state.showEnded }, rows));
  const row = list[at];
  if (row === undefined) return stay(quiet);
  if (key.name === "enter") return { state: quiet, action: { do: "open", id: rowId(row) } };
  if (asked !== null && (letter === "a" || letter === "p")) {
    const kind = letter === "a" ? "answer" : "approve";
    const options = asked.questions.flatMap((q, i) => (isApproval(q) === (kind === "approve") ? [i + 1] : []));
    const of = { id: rowId(row), report: asked.number };
    if (kind === "approve" && options.length === 0) return stay(quiet);
    if (options.length > 1) return stay({ ...quiet, pick: { kind, options, ...of } });
    return stay((kind === "answer" ? startAnswer : confirmApproval)(quiet, { ...of, question: options[0] ?? null }, asked));
  }
  if (letter === "v") {
    if (row.state !== "working") return { state: quiet, action: { do: "vscode", id: rowId(row), cutOff: false } };
    return stay({ ...quiet, confirm: { text: `${row.worker} is in the middle of a turn, and opening it in VS Code cuts that turn off. Press y to do it, any other key to leave it.`, action: { do: "vscode", id: rowId(row), cutOff: true } } });
  }
  return stay(quiet);
}

/** Where the user has a worker open, or what it is doing. */
function stateText(r: WorkerRow, now: number, opening: boolean): string {
  if (opening) return "opening in VS Code";
  if (r.waiting !== null) return `waiting ${duration(now - Date.parse(r.waiting.since))}: ${r.waiting.why}`;
  if (r.state === "with-user") return `${r.opened_in === "vscode" ? "open in VS Code" : "open in a session of yours"}${r.asks_again ? ", needs you again" : ""}`;
  if (r.opened_in === "vscode") return `ready for VS Code, not open there (${r.state})`;
  return r.held_since === "" ? r.state : `yours (${r.state})`;
}

function rowText(r: WorkerRow, name: string, number: string, now: number, opening: boolean): string {
  const p = r.plan_progress;
  const plan = p === null ? "" : `${p.phase === "" ? "all phases done" : `phase ${p.phase}`}, ${p.done}/${p.total} tasks`;
  const next = r.next_model === "" ? "" : `next: ${r.next_model}`;
  const active = r.state === "ended" || r.last_active === "" ? "" : `active ${duration(now - Date.parse(r.last_active))} ago`;
  return [number, name, r.ticket, stateText(r, now, opening), plan, next, active].filter((x) => x !== "").join("  ");
}

export interface PanelView {
  title: string;
  list: PanelLine[];
  selected: number;
  text: PanelLine[];
  scroll: number;
  message: string;
  input: { label: string; value: string } | null;
  keys: string;
}

function keysLine(state: PanelState, any: boolean, asked: Report | null, ended: number): string {
  if (state.input !== null) return "Enter: send   Esc: go back   PgUp PgDn: scroll";
  const rest = `${ended === 0 ? "" : `e: ${state.showEnded ? "hide" : "show"} ${ended} ended   `}q: quit`;
  if (!any) return rest;
  const answers = asked === null ? "" : `a: answer   ${asked.questions.some(isApproval) ? "p: approve   " : ""}`;
  return `↑↓ or number: choose   Enter: open here   v: open in VS Code   ${answers}PgUp PgDn: scroll   ${rest}`;
}

/** What the panel asks or says; what is typed next answers it. */
function messageOf(state: PanelState): string {
  if (state.confirm !== null) return state.confirm.text;
  if (state.pick === null) return state.message;
  const { kind, options } = state.pick;
  return `${kind === "answer" ? "Which question do you answer" : "What do you approve"}? Press its number (${options.join(", ")}), a for ${kind === "answer" ? "all in one text" : "all of them"}, any other key to go back.`;
}

/** The whole screen. `text` is what workerText says about the highlighted worker, `asked` its newest report that waits for an answer. */
export function panelView(state: PanelState, all: WorkerRow[], text: PanelLine[], title: string, now: number, asked: Report | null = null): PanelView {
  const rows = visible(state, all);
  const runs = new Set(rows.map((r) => r.run)).size;
  const name = (r: WorkerRow): string => (runs > 1 ? rowId(r) : r.worker);
  const width = Math.max(0, ...rows.map((r) => name(r).length));
  const digits = String(Math.max(0, ...state.numbers.values())).length;
  const list: PanelLine[] = [];
  let selected = -1;
  for (const g of panelGroups(rows)) {
    list.push({ text: `${g.title} (${g.rows.length})`, heading: true });
    for (const r of g.rows) {
      if (rowId(r) === state.selected) selected = list.length;
      list.push({ text: rowText(r, name(r).padEnd(width), String(state.numbers.get(rowId(r)) ?? "").padStart(digits), now, state.opening.has(rowId(r))) });
    }
  }
  if (rows.length === 0) list.push({ text: "no workers" });
  const models = modelLines(rows);
  if (models.length > 0) list.push({ text: "MODELS", heading: true }, ...models.map((m) => ({ text: m })));
  return {
    title,
    list,
    selected,
    text,
    scroll: state.scroll,
    message: messageOf(state),
    input: state.input === null ? null : { label: `Answer to ${state.input.question === null ? "" : `question ${state.input.question} of `}${state.input.id.split("/")[1]}: `, value: state.input.value },
    keys: keysLine(state, selected !== -1, asked, all.filter(over).length),
  };
}

const questionText = (q: ReportQuestion): string => {
  if (isApproval(q)) return `${q.kind === "approve" ? `Approve ${q.text}` : `Approve this agenda: ${q.text}`}\n   ${q.file}`;
  return q.kind === "discuss" ? `${q.text} (to discuss in the session)` : q.text;
};

/** A report in the words of the worker, first what it wrote for the user. */
function reportLines(r: Report, repo: string, now: number): PanelLine[] {
  const section = (title: string, lines: string[]): PanelLine[] => (lines.length === 0 ? [] : [{ text: "" }, { text: title, heading: true }, ...lines.map((text) => ({ text }))]);
  // A document is named so that it can be opened from here: by its whole path, or its address.
  const whole = (w: string): string => (isAbsolute(w) || /^[a-z][a-z0-9+.-]*:\/\//i.test(w) || /^([\w.-]+\/[\w.-]+)?#\d+$/.test(w) ? w : join(repo, w));
  return [
    { text: `Report ${r.number}: ${r.state}, ${duration(now - Date.parse(r.at))} ago`, heading: true },
    ...(r.summary === "" ? [] : [{ text: r.summary }]),
    ...section("Questions", r.questions.map((q, i) => `${i + 1}. ${questionText(q)}`)),
    ...section("Result", r.result === "" ? [] : [r.result]),
    ...section("Decided on its own", r.decisions.map((d) => `- ${d}`)),
    ...section("Not checked", r.notChecked.map((n) => `- ${n}`)),
    ...section("Documents", r.where.map((w) => `- ${whole(w)}`)),
  ];
}

/**
 * What stands below the list about the highlighted worker.
 * @param reports the ones that wait for an answer, or else the last one.
 * @param steps what the user does to find the worker in VS Code; empty when it is not there.
 * @param found what the worker found that no ticket covers.
 */
export function workerText(row: WorkerRow, reports: Report[], repo: string, steps: string[], now: number, found: ReportNote[] = []): PanelLine[] {
  const model = `${row.model === "" ? "the CLI's default model" : row.model}${row.effort === "" ? "" : `, effort ${row.effort}`}`;
  return [
    { text: `${row.worker}  ${row.ticket}  /${row.skill}`, heading: true },
    { text: `${row.kind}; ${model}; ${repo}` },
    ...row.notes.map((n) => ({ text: n })),
    ...(steps.length === 0 ? [] : [{ text: "" }, { text: "In VS Code", heading: true }, ...steps.map((s) => ({ text: `- ${s}` }))]),
    ...(reports.length === 0 ? [{ text: "" }, { text: "It has not reported yet." }] : [...reports].reverse().flatMap((r) => [{ text: "" }, ...reportLines(r, repo, now)])),
    ...(found.length === 0 ? [] : [{ text: "" }, { text: "Found, and not part of its ticket", heading: true }, ...found.map((n) => ({ text: `- ${n.ticket}: ${n.text} (${n.effect})` }))]),
  ];
}
