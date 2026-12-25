// reports.ts — worker reports: numbered markdown files a worker writes into the
// run folder at the end of a turn. A new report never changes an older one.
// The grammar below is the machine contract; worker-contract.md is the human
// one. A report that does not parse is an error, never an empty report.
//
//   <!-- agent-report:v1 -->
//   worker: <worker id>
//   state: question|handback|user-present|done
//   at: <ISO time>
//   <!-- /agent-report -->
//   ## Questions       - quick: <text> | - discuss: <text>
//   ## Decisions       - <text>
//   ## Result          free text
//   ## Where           - <path or URL>
//   ## Not checked     - <text>
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const REPORT_STATES = ["question", "handback", "user-present", "done"] as const;
export type ReportState = (typeof REPORT_STATES)[number];

export interface ReportQuestion {
  /** quick: a short answer settles it and can be relayed. discuss: the user should open the session. */
  kind: "quick" | "discuss";
  text: string;
}

export interface ReportInput {
  state: ReportState;
  questions: ReportQuestion[];
  decisions: string[];
  result: string;
  where: string[];
  notChecked: string[];
}

export interface Report extends ReportInput {
  worker: string;
  number: number;
  at: string;
}

export class AgentReportError extends Error {}

const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, " ").trim();

/** Parse "quick: text" / "discuss: text"; anything else is a usage error for the caller to report. */
export function parseQuestion(raw: string): ReportQuestion | string {
  const m = /^(quick|discuss):\s*(\S[\s\S]*)$/.exec(raw.trim());
  if (!m) return `a question starts with "quick: " or "discuss: " (got "${raw.trim().slice(0, 40)}")`;
  return { kind: m[1] as "quick" | "discuss", text: oneLine(m[2]!) };
}

/** What a report must contain for its state; returns the problems, empty when it is acceptable. */
export function validateReport(input: ReportInput): string[] {
  const problems: string[] = [];
  if (!(REPORT_STATES as readonly string[]).includes(input.state)) problems.push(`state "${input.state}" is not one of ${REPORT_STATES.join(", ")}`);
  if (input.state === "question" && input.questions.length === 0) problems.push('a "question" report needs at least one --question');
  if (input.state === "done" && input.result.trim() === "") problems.push('a "done" report needs --result');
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
    "## Questions",
    "",
    list(r.questions.map((q) => `${q.kind}: ${q.text}`)),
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
    const q = parseQuestion(raw);
    if (typeof q === "string") throw new AgentReportError(`${source}: ${q}`);
    return q;
  });
  const result = (sections.get("Result") ?? []).join("\n").trim();
  return {
    worker,
    number,
    at: head.get("at") ?? "",
    state: state as ReportState,
    questions,
    decisions: items("Decisions"),
    result: result === "none" ? "" : unescapeText(result),
    where: items("Where"),
    notChecked: items("Not checked"),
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
