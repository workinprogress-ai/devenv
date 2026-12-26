// reports.ts — worker reports: numbered markdown files a worker writes into the
// run folder at the end of a turn. A new report never changes an older one.
// The grammar below is the machine contract; worker-contract.md is the human
// one. A report that does not parse is an error, never an empty report.
//
//   <!-- agent-report:v1 -->
//   worker: <worker id>
//   state: question|handback|user-present|done|note
//   at: <ISO time>
//   <!-- /agent-report -->
//   ## Summary         what happened and what the worker waits for, for the user;
//                      older reports have none
//   ## Questions       - quick: <text> | - discuss: <text>
//                      - approve: <what> | <file> | <fingerprint>
//                      - approve-agenda: <agenda line> | <plan file> | <fingerprint>
//   ## Decisions       - <text>
//   ## Result          free text
//   ## Where           - <path or URL>
//   ## Not checked     - <text>
//   ## Notes           - user: <ticket> | <words> | <effect>
//                      - finding: <ticket> | <finding> | <effect>
//                      - finding: <owner/repo> | <finding> | blocks … or: does not block …
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const REPORT_STATES = ["question", "handback", "user-present", "done", "note"] as const;
export type ReportState = (typeof REPORT_STATES)[number];

export interface ReportQuestion {
  /**
   * quick: a short answer settles it and can be relayed. discuss: the user should
   * open the session. approve: the user is asked to approve one file.
   * approve-agenda: to approve the agenda of a plan.
   */
  kind: "quick" | "discuss" | "approve" | "approve-agenda";
  /** The question; what is to be approved; or the agenda line. */
  text: string;
  /** Approvals only: the file, and what it looked like when the worker asked. */
  file?: string;
  fingerprint?: string;
}

/** Something for another ticket: the user's words about it, or a finding of the worker. */
export interface ReportNote {
  source: "user" | "finding";
  /** The other ticket; for a finding without one, the repo it is about (owner/repo). */
  ticket: string;
  /** The user's words, or what the worker found. */
  text: string;
  /** What it means for that ticket. */
  effect: string;
}

/** A finding that no ticket covers yet: it names a repo instead. */
export const withoutTicket = (n: Pick<ReportNote, "source" | "ticket">): boolean => n.source === "finding" && /^[\w.-]+\/[\w.-]+$/.test(n.ticket);

export const isApproval = (q: ReportQuestion): boolean => q.kind === "approve" || q.kind === "approve-agenda";

export interface ReportInput {
  state: ReportState;
  /** For the user, who has not read the session. Empty in older reports, "user-present" and notes. */
  summary: string;
  questions: ReportQuestion[];
  decisions: string[];
  result: string;
  where: string[];
  notChecked: string[];
  /** Only in a report with the state "note". */
  notes: ReportNote[];
}

export interface Report extends ReportInput {
  worker: string;
  number: number;
  at: string;
}

export class AgentReportError extends Error {}

// Every character that JavaScript takes for the end of a line, so that a stored line is read back whole.
const oneLine = (s: string): string => s.replace(/\s*[\n\r\u2028\u2029]\s*/g, " ").trim();

/** Parse a question as a worker gives it; a text is a usage error for the caller to report. */
export function parseQuestion(raw: string): ReportQuestion | string {
  const m = /^(quick|discuss|approve|approve-agenda):\s*(\S[\s\S]*)$/.exec(raw.trim());
  if (!m) return `a question starts with "quick: ", "discuss: ", "approve: " or "approve-agenda: " (got "${raw.trim().slice(0, 40)}")`;
  const kind = m[1] as ReportQuestion["kind"];
  const text = oneLine(m[2]!);
  if (kind === "quick" || kind === "discuss") return { kind, text };
  // An agenda line has bars of its own, so the file is what follows the last one.
  const at = text.lastIndexOf(" | ");
  if (at < 1 || text.slice(at + 3).trim() === "") return `"${kind}: " takes ${kind === "approve" ? "WHAT | FILE" : "AGENDA LINE | PLAN FILE"}`;
  return { kind, text: text.slice(0, at).trim(), file: text.slice(at + 3).trim() };
}

/** Parse a note as a worker gives it; a text is a usage error for the caller to report. */
export function parseNote(raw: string): ReportNote | string {
  // The words can hold bars of their own, so the ticket ends at the first one and the effect starts at the last.
  const m = /^(user|finding):\s*(\S.*?)\s+\|\s+(\S.*?)\s+\|\s+((?:(?!\s\|\s).)+)$/.exec(oneLine(raw));
  if (!m) return `a note is "user: TICKET | THE USER'S WORDS | EFFECT" or "finding: TICKET | WHAT | EFFECT" (got "${raw.trim().slice(0, 40)}")`;
  return { source: m[1] as ReportNote["source"], ticket: m[2]!, text: m[3]!, effect: m[4]! };
}

/** A question as it stands in a report file. */
export const formatQuestion = (q: ReportQuestion): string => `${q.kind}: ${[q.text, ...(isApproval(q) ? [q.file, q.fingerprint] : [])].join(" | ")}`;

function parseStoredQuestion(raw: string): ReportQuestion | string {
  const m = /^(approve(?:-agenda)?: .*) \| (\S+)$/.exec(raw);
  const q = parseQuestion(m ? m[1]! : raw);
  if (typeof q === "string" || !isApproval(q)) return q;
  return m ? { ...q, fingerprint: m[2]! } : `an approval without a fingerprint: ${raw}`;
}

/** What a report must contain for its state; returns the problems, empty when it is acceptable. */
export function validateReport(input: ReportInput): string[] {
  const problems: string[] = [];
  if (!(REPORT_STATES as readonly string[]).includes(input.state)) problems.push(`state "${input.state}" is not one of ${REPORT_STATES.join(", ")}`);
  if (["question", "handback", "done"].includes(input.state) && input.summary.trim() === "") problems.push(`a "${input.state}" report needs --summary: what happened, ${input.state === "done" ? "and what the result is" : "what you wait for and why, and what follows from the answer"}, in two to four plain sentences for a user who has not read this session`);
  if (input.state === "question" && input.questions.length === 0) problems.push('a "question" report needs at least one --question');
  if (input.state === "note" && input.notes.length === 0) problems.push('a "note" report needs at least one --note');
  if (input.state !== "note" && input.notes.length > 0) problems.push('--note belongs into a report of its own with --state note');
  if (input.state === "note" && ([input.summary, input.result].some((t) => t.trim() !== "") || [input.questions, input.decisions, input.where, input.notChecked].some((l) => l.length > 0))) problems.push('a "note" report carries only --note; report the rest with another state');
  if (input.state === "done" && input.result.trim() === "") problems.push('a "done" report needs --result');
  if (input.questions.some((q) => q.kind === "approve-agenda") && input.result.trim() === "") problems.push('a request to approve an agenda needs the full agenda table in --result');
  if (input.state === "done" && input.questions.length > 0) problems.push('a "done" report cannot carry questions; report "question" or "handback" instead');
  return problems;
}

// Free text may hold lines that look like this format's own headings or markers.
// Such a line is written with a backslash in front, and read back without it.
const escapeText = (s: string): string => s.replace(/^(\\*)(## |<!-- )/gm, "\\$1$2");
const unescapeText = (s: string): string => s.replace(/^\\(\\*)(## |<!-- )/gm, "$1$2");

export function formatReport(r: Report): string {
  const list = (items: string[]): string => (items.length === 0 ? "- none\n" : items.map((i) => `- ${oneLine(i)}\n`).join(""));
  return [
    "<!-- agent-report:v1 -->",
    `worker: ${r.worker}`,
    `state: ${r.state}`,
    `at: ${r.at}`,
    "<!-- /agent-report -->",
    "",
    ...(r.summary.trim() === "" ? [] : ["## Summary", "", `${escapeText(r.summary.trim())}\n`]),
    "## Questions",
    "",
    list(r.questions.map(formatQuestion)),
    "## Decisions",
    "",
    list(r.decisions),
    "## Result",
    "",
    `${r.result.trim() === "" ? "none" : escapeText(r.result.trim())}\n`,
    "## Where",
    "",
    list(r.where),
    "## Not checked",
    "",
    list(r.notChecked),
    ...(r.notes.length === 0 ? [] : ["## Notes", "", list(r.notes.map((n) => `${n.source}: ${n.ticket} | ${n.text} | ${n.effect}`))]),
  ].join("\n");
}

export function parseReport(text: string, number: number, source: string): Report {
  const lines = text.split(/\r?\n/);
  const open = lines.indexOf("<!-- agent-report:v1 -->");
  const close = lines.indexOf("<!-- /agent-report -->");
  if (open === -1 || close <= open) throw new AgentReportError(`${source}: no agent-report:v1 block`);
  const head = new Map<string, string>();
  for (const l of lines.slice(open + 1, close)) {
    const m = /^([a-z-]+):\s*(.*)$/.exec(l);
    if (!m) throw new AgentReportError(`${source}: unreadable header line "${l}"`);
    head.set(m[1]!, m[2]!.trim());
  }
  const state = head.get("state") ?? "";
  if (!(REPORT_STATES as readonly string[]).includes(state)) throw new AgentReportError(`${source}: state "${state}" is not known`);
  const worker = head.get("worker") ?? "";
  if (worker === "") throw new AgentReportError(`${source}: no worker`);

  const sections = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const l of lines.slice(close + 1)) {
    const h = /^## (.+)$/.exec(l);
    if (h) {
      current = [];
      sections.set(h[1]!.trim(), current);
    } else if (current) current.push(l);
  }
  const items = (name: string): string[] =>
    (sections.get(name) ?? [])
      .filter((l) => l.startsWith("- "))
      .map((l) => l.slice(2).trim())
      .filter((l) => l !== "none");
  const questions: ReportQuestion[] = items("Questions").map((raw) => {
    const q = parseStoredQuestion(raw);
    if (typeof q === "string") throw new AgentReportError(`${source}: ${q}`);
    return q;
  });
  const result = (sections.get("Result") ?? []).join("\n").trim();
  return {
    worker,
    number,
    at: head.get("at") ?? "",
    state: state as ReportState,
    summary: unescapeText((sections.get("Summary") ?? []).join("\n").trim()),
    questions,
    decisions: items("Decisions"),
    result: result === "none" ? "" : unescapeText(result),
    where: items("Where"),
    notChecked: items("Not checked"),
    notes: items("Notes").map((raw) => {
      const n = parseNote(raw);
      if (typeof n === "string") throw new AgentReportError(`${source}: ${n}`);
      return n;
    }),
  };
}

const reportsDir = (agents: string, run: string, worker: string): string => join(agents, run, "reports", worker);
const reportName = (n: number): string => `${String(n).padStart(3, "0")}.md`;

/** Numbers of the reports a worker has written, ascending. */
export function reportNumbers(agents: string, run: string, worker: string): number[] {
  const dir = reportsDir(agents, run, worker);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((n) => /^(\d+)\.md$/.exec(n)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

export function readReport(agents: string, run: string, worker: string, number: number): Report {
  const path = join(reportsDir(agents, run, worker), reportName(number));
  return parseReport(readFileSync(path, "utf8"), number, path);
}

/** Reports with a number above `after`, in order. */
export function readReportsAfter(agents: string, run: string, worker: string, after: number): Report[] {
  return reportNumbers(agents, run, worker)
    .filter((n) => n > after)
    .map((n) => readReport(agents, run, worker, n));
}

/** Number of the last report that says where the worker stands; 0 when it has none. A note does not: the worker goes on after it. */
export function lastTurnReport(agents: string, run: string, worker: string): number {
  const isNote = (n: number): boolean => {
    try {
      return readReport(agents, run, worker, n).state === "note";
    } catch {
      return false; // a damaged report is reported elsewhere
    }
  };
  return reportNumbers(agents, run, worker).findLast((n) => !isNote(n)) ?? 0;
}

/** Write the next report of a worker. The finished file is linked to its number, so readers never see half a report and two writers never share a number. */
export function writeReport(agents: string, run: string, worker: string, input: ReportInput, now: Date = new Date()): { number: number; path: string } {
  const problems = validateReport(input);
  if (problems.length > 0) throw new AgentReportError(problems.join("; "));
  const dir = reportsDir(agents, run, worker);
  mkdirSync(dir, { recursive: true });
  let number = (reportNumbers(agents, run, worker).at(-1) ?? 0) + 1;
  const draft = join(dir, `.draft-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    for (;;) {
      const path = join(dir, reportName(number));
      writeFileSync(draft, formatReport({ ...input, worker, number, at: now.toISOString() }));
      try {
        linkSync(draft, path);
        return { number, path };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        number += 1;
      }
    }
  } finally {
    rmSync(draft, { force: true });
  }
}
