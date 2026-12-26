// plan.ts — deterministic Plan-*.md parsing, shared by plan-parse (the CLI)
// and by tools that need plan progress in-process (roadmap-parse).
//
// Pure: no process exit, no output. The CLI owns argument handling and
// printing; the builders here return the documents it prints.
import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { headerField } from "./artifacts.ts";
import { classifyCheckbox, inFence, inPrerequisites } from "./plan-grammar.ts";

// One extracted record from the shared phase/AC/task pipeline.
export interface PhaseRec { number: string; title: string; startLine: number }
export interface TaskRec {
  id: string; done: boolean; text: string; size: string;
  phase: string; line: number; badSuffix: string;
}
export interface AcRec { id: string; done: boolean }
export interface Parsed { phases: PhaseRec[]; tasks: TaskRec[]; acs: AcRec[] }

export function parsePlan(content: string): Parsed {
  const lines = content.split(/\r?\n/);
  const phases: PhaseRec[] = [];
  const tasks: TaskRec[] = [];
  const acs: AcRec[] = [];
  let currentPhase = "";
  const outside = inPrerequisites(lines);

  for (let i = 0; i < lines.length; i++) {
    if (outside[i]) continue;
    const line = lines[i] as string;
    const nr = i + 1;

    // Phase heading: "### Phase 12 — title"
    const ph = line.match(/^#+\s+Phase\s+(\d+)\s*(.*)$/);
    if (ph) {
      let title = (ph[2] ?? "").replace(/^Phase\s+\d+\s*[—–-]?\s*/, "");
      title = title.replace(/^[^A-Za-z0-9]+/, ""); // em-dash residue
      currentPhase = ph[1] as string;
      phases.push({ number: ph[1] as string, title, startLine: nr });
      continue;
    }

    // Only top-level checkbox items count; nested bullets are detail lines.
    const item = classifyCheckbox(line);
    if (item === null || item.indent !== "") continue;

    // AC checklist: "- [ ] <a id="ac-1"></a>**AC-1** ..." (link bullets without
    // a checkbox are excluded by the leading checkbox requirement)
    if (item.kind === "ac") {
      acs.push({ id: item.id, done: item.done });
      continue;
    }

    // Task line: "- [x] **1.1 [S] title**" or "- [ ] 1.2 title"
    if (currentPhase !== "" && item.kind === "task") {
      const rest = item.body.replace(/^\*\*/, "");
      const id = item.id;
      const done = item.done;
      let text = rest.replace(/^\d+(\.\d+)+\s*/, "").replace(/^\*\*/, "")
        .replace(/\*\*\s*$/, "");
      let size = "";
      const sz = text.match(/^\[([SsMmLl])\]/);
      if (sz) {
        size = (sz[1] as string).toUpperCase();
        text = text.replace(/^\[[SsMmLl]\]\s*/, "");
      }
      // Alphabetic suffix (2.1a): id token followed immediately by a letter.
      const badSuffix = rest.match(/^\d+(\.\d+)*[A-Za-z]/)?.[0] ?? "";
      tasks.push({
        id, done, text, size, phase: currentPhase, line: nr,
        badSuffix: badSuffix === "" ? "-" : badSuffix,
      });
    }
  }
  return { phases, tasks, acs };
}

// ---------------------------------------------------------------------------
// Prerequisites: what the plan needs from outside, in a list of its own.
// ---------------------------------------------------------------------------

export interface Prerequisite {
  /** What is needed. */
  text: string;
  /** How to find out whether it is there; "" when the entry does not say. */
  check: string;
  /** What needs it, such as "phase 2"; "" when the entry does not say. */
  for: string;
  /** How it was found to be there; "" while nobody has said so. */
  met: string;
  ticked: boolean;
  /** Not ticked, or ticked without a word on how it was checked. */
  open: boolean;
}

/**
 * The entries of `## Prerequisites`, one checkbox line each:
 * "- [ ] WHAT — check: HOW — for: phase N — met: HOW IT WAS CHECKED".
 * A list item in another form is an open entry too, and so is a section that has
 * text but no list, unless it says "None". An indented line without a checkbox
 * belongs to the entry above it: a list item that names a field sets it, any other
 * one adds to WHAT.
 */
export function planPrerequisites(content: string): Prerequisite[] {
  return readPrerequisites(content).entries;
}

/** The entries, and the first line after them (or after "None") that belongs to none; "" without one. */
function readPrerequisites(content: string): { entries: Prerequisite[]; stray: string } {
  const lines = content.split(/\r?\n/);
  const inside = inPrerequisites(lines);
  const fenced = inFence(lines);
  // Only the bare word: "None of the old clients may call v1" is a prerequisite.
  const none = /^[*_(]*(?:none|nothing|n\/a|no (?:external )?prerequisites)[.)*_]*$/i;
  const rule = /^(?:-{3,}|\*{3,}|_{3,})$/;
  const entries: { ticked: boolean; body: string; notes: string; indent: number }[] = [];
  let loose = "";
  let stray = "";
  let saidNone = false;
  for (const [i, line] of lines.entries()) {
    const text = line.trim();
    if (!inside[i] || fenced[i] || text === "" || /^#+\s/.test(line) || /^<!--.*-->$/.test(text) || rule.test(text)) continue;
    const item = /^(\s*)(?:[-*+]|\d+[.)])\s+(\[[ xX]?\](?!\())?\s*(.*)$/.exec(line);
    const last = entries.at(-1);
    const indent = /^\s*/.exec(line)![0].length;
    if (last !== undefined && indent > last.indent && item?.[2] === undefined) {
      if (item === null) last.body += ` ${text}`;
      else if (/^(?:check|for|met):/.test(item[3] as string)) last.body += ` — ${item[3]}`;
      else last.notes += ` ${item[3]}`;
    } else if (item !== null) {
      if (none.test(item[3] as string)) saidNone = true;
      else if (item[3] !== "") entries.push({ ticked: /x/i.test(item[2] ?? ""), body: item[3] as string, notes: "", indent });
    } else if (none.test(text)) saidNone = true;
    else if (last !== undefined || saidNone) stray ||= text;
    else loose ||= text;
  }
  if (entries.length === 0 && !saidNone && loose !== "") entries.push({ ticked: false, body: loose, notes: "", indent: 0 });
  const read = entries.map(({ ticked, body, notes }) => {
    const [text = "", ...rest] = body.split(/\s+(?:—|–|--?)\s+(?=(?:check|for|met):)/);
    // A placeholder that was left in ("<how>") says nothing.
    const field = (name: string): string => (rest.find((r) => r.startsWith(`${name}:`))?.slice(name.length + 1).trim() ?? "").replace(/^<(?![a-z][a-z0-9+.-]*:)[^<>]*>$/i, "");
    const met = field("met");
    return { text: `${text.trim()}${notes}`, check: field("check"), for: field("for"), met, ticked, open: !ticked || met === "" };
  });
  return { entries: read, stray };
}

// ---------------------------------------------------------------------------
// Planned commits: the `commit:` bullets, and the `## Commits` section that
// shows them.
// ---------------------------------------------------------------------------

export interface PlannedCommit {
  title: string;
  /** The tasks it covers as the bullet names them ("1.2–1.3, 1.6"), or the task that carries it. */
  tasks: string;
}

/** Whether the plan declares commit points. */
export function isCommitAligned(content: string): boolean {
  return headerField(content, "commit_alignment") === "commit-aligned";
}

/** The planned commits in the order of the plan. An empty bullet names no commit. */
export function planCommits(content: string): PlannedCommit[] {
  const commits: PlannedCommit[] = [];
  let task = "";
  const lines = content.split(/\r?\n/);
  const fenced = inFence(lines);
  for (const [i, line] of lines.entries()) {
    if (fenced[i]) continue;
    if (/^#{1,6}\s/.test(line)) { task = ""; continue; }
    const item = classifyCheckbox(line);
    if (item !== null && item.indent === "") { task = item.kind === "task" ? item.id : ""; continue; }
    const bullet = task === "" ? null : /^\s+-\s+commit:\s*(.*)$/.exec(line);
    if (bullet === null) continue;
    const text = (bullet[1] as string).trim();
    const unit = /\(units?:\s*([^)]*)\)\s*$/.exec(text);
    const title = (/^`([^`]+)`/.exec(text)?.[1] ?? text.slice(0, unit?.index ?? text.length)).trim();
    if (title !== "") commits.push({ title, tasks: unit?.[1]?.trim() || task });
  }
  return commits;
}

/** The planned commits as a markdown table. */
export function renderCommitTable(commits: readonly PlannedCommit[]): string {
  const cell = (s: string): string => s.replaceAll("|", "\\|");
  return [
    "| # | Title | Tasks |",
    "| --- | --- | --- |",
    ...commits.map((c, i) => `| ${i + 1} | \`${cell(c.title)}\` | ${cell(c.tasks)} |`),
  ].join("\n");
}

const COMMIT_SECTION = "## Commits";
const COMMIT_NOTE = "<!-- Written by markdown-plan-commit-table from the commit: bullets of the tasks. Change those, not this table. -->";

const sectionAt = (lines: readonly string[]): number => {
  const fenced = inFence(lines);
  return lines.findIndex((l, i) => !fenced[i] && l.trimEnd() === COMMIT_SECTION);
};

/**
 * The plan with its `## Commits` section made from the bullets: replaced where it
 * stands, else added after the phase table. A plan that is not commit-aligned, or
 * that names no commit, has none. Only what this function writes is ever taken out:
 * the heading, the note and the table below the note. Any other line stays.
 */
export function withCommitSection(content: string): string {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);
  const commits = isCommitAligned(content) ? planCommits(content) : [];
  let at = sectionAt(lines);
  if (at >= 0) {
    let end = at + 1;
    const skip = (what: (l: string) => boolean): void => {
      while (end < lines.length && what(lines[end] as string)) end++;
    };
    const blank = (l: string): boolean => l === "";
    skip(blank);
    if (lines[end] === COMMIT_NOTE) {
      end++;
      skip(blank);
      skip((l) => l.startsWith("|"));
      skip(blank);
    }
    lines.splice(at, end - at);
  }
  if (commits.length === 0) return at >= 0 ? lines.join(eol) : content;
  if (at < 0) {
    const fenced = inFence(lines);
    const find = (what: RegExp, from = 0): number => lines.findIndex((l, i) => i >= from && !fenced[i] && what.test(l));
    const toc = find(/^##\s+Phase TOC\s*$/);
    at = toc >= 0 ? find(/^##?\s/, toc + 1) : find(/^##\s+Phases\s*$|^#+\s+Phase\s+\d+/);
    if (at < 0) at = lines.length;
  }
  const before = at > 0 && lines[at - 1] !== "" ? [""] : [];
  lines.splice(at, 0, ...before, COMMIT_SECTION, "",
    COMMIT_NOTE, "",
    ...renderCommitTable(commits).split("\n"), "");
  return lines.join(eol);
}

export interface LintReport {
  errors: string[]; warnings: string[]; ok: boolean;
  nPhases: number; nTasks: number;
}

export function lintPlan(file: string, parsed: Parsed, requireHeader: boolean,
                  content: string): LintReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { phases, tasks } = parsed;

  if (phases.length === 0) {
    errors.push("no Phase headings found — a plan must have at least one phase");
  }

  // Alphabetic task suffixes (2.1a) — hard rule.
  for (const t of tasks) {
    if (t.badSuffix !== "-") {
      errors.push(`task id '${t.id}' at line ${t.line} carries an alphabetic suffix ('${t.badSuffix}') — use numeric ids or hierarchical subtasks (7.1.1)`);
    }
  }

  // Duplicate task ids — hard rule.
  const seen = new Map<string, number>();
  for (const t of tasks) seen.set(t.id, (seen.get(t.id) ?? 0) + 1);
  for (const [id, n] of seen) {
    if (n > 1) errors.push(`duplicate task id '${id}'`);
  }

  // Revision History section — hard rule (plans are current-state only).
  if (/^##\s*Revision History/m.test(content)) {
    errors.push("'## Revision History' section present — plans are current-state artifacts; revision history is never created");
  }

  // Phases with zero tasks — warning.
  const phasesWithTasks = new Set(tasks.map((t) => t.phase));
  for (const p of [...phases].sort((a, b) => Number(a.number) - Number(b.number))) {
    if (!phasesWithTasks.has(p.number)) {
      warnings.push(`phase ${p.number} has no tasks`);
    }
  }

  // Missing size tokens — warning, only when some task carries one.
  const sized = tasks.filter((t) => t.size !== "").length;
  const unsized = tasks.length - sized;
  if (sized > 0 && unsized > 0) {
    warnings.push(`${unsized} of ${tasks.length} tasks carry no [S|M|L] size token (weights default to M)`);
  }

  // Task-numbering gaps — informational warning.
  const byPhase = new Map<string, { max: number; count: number }>();
  for (const t of tasks) {
    const subId = Number(t.id.split(".")[1]);
    const e = byPhase.get(t.phase) ?? { max: 0, count: 0 };
    if (subId > e.max) e.max = subId;
    e.count++;
    byPhase.set(t.phase, e);
  }
  for (const p of [...byPhase.keys()].sort((a, b) => Number(a) - Number(b))) {
    const e = byPhase.get(p) as { max: number; count: number };
    if (e.max !== e.count) {
      warnings.push(`phase ${p} task numbering has gaps (expected after clean deletions — informational)`);
    }
  }

  // Prerequisites that nobody can check, or that count as met without a check.
  const prerequisites = readPrerequisites(content);
  if (prerequisites.stray !== "") warnings.push(`the text '${prerequisites.stray}' under the prerequisites belongs to no entry, so nobody is told about it — make it a list item`);
  for (const p of prerequisites.entries) {
    const missing = [p.check === "" ? "how to check it (check:)" : "", p.for === "" ? "what needs it (for:)" : "", p.ticked && p.met === "" ? "how it was checked, so it still counts as open (met:)" : ""].filter((m) => m !== "");
    if (missing.length > 0) warnings.push(`prerequisite '${p.text}' does not say ${missing.join(", nor ")}`);
  }

  const planLines = content.split(/\r?\n/);
  const read = inPrerequisites(planLines);
  const fenced = inFence(planLines);
  for (const [i, line] of planLines.entries()) {
    if (/^##+\s.*\bprerequisites?\b/i.test(line) && !/^#+\s+Phase\s+\d/.test(line) && !fenced[i] && !read[i]) {
      warnings.push(`the heading '${line.trim()}' at line ${i + 1} is not read as the plan's list of prerequisites — what the plan needs from outside belongs under '## Prerequisites'`);
    }
  }

  // The table of planned commits — warning, so that a plan without one stays valid.
  if (withCommitSection(content) !== content) {
    const has = sectionAt(content.split(/\r?\n/)) >= 0;
    warnings.push(`${has ? "the section '## Commits' does not match the commit: bullets" : "the plan has commit: bullets but no section '## Commits'"} — write it with: markdown-plan-commit-table ${file}`);
  }

  // Header validation (only under --require-header — the upsert gate).
  const headerFound = content.slice(0, 1024).includes("DEVENV_ARTIFACT_V1");
  if (requireHeader) {
    if (!headerFound) {
      errors.push(content.includes("DEVENV_ARTIFACT_V1")
        ? "DEVENV_ARTIFACT_V1 header missing or marker beyond the first 1024 characters — required before issue-artifact-upsert"
        : "DEVENV_ARTIFACT_V1 header missing — required before issue-artifact-upsert");
    } else {
      const docId = headerField(content, "doc_id");
      const artType = headerField(content, "artifact_type");
      const planning = headerField(content, "planning_repo");
      if (docId === "") {
        errors.push("header key doc_id missing — required before issue-artifact-upsert");
      } else if (!/^dv1:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+:(issue-[0-9]+|local):[a-z-]+:[A-Za-z0-9_.-]+$/.test(docId)) {
        errors.push(`doc_id '${docId}' does not match the deterministic format dv1:<owner/repo>:<issue-N|local>:<type>:<slug>`);
      } else if (!content.slice(0, 256).includes("doc_id")) {
        errors.push("doc_id not within the first 256 characters of the file");
      }
      if (artType !== "" && artType !== "plan") {
        errors.push(`artifact_type is '${artType}' — expected 'plan' for a plan artifact; set the header to 'artifact_type: plan' (legacy 'implementation-plan' headers must be corrected, not published)`);
      }
      if (planning !== "" && planning !== "none" &&
          !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(planning)) {
        errors.push(`planning_repo '${planning}' is not in owner/repo form — a malformed value misroutes issue/artifact calls silently`);
      }
    }
  }

  return { errors, warnings, ok: errors.length === 0, nPhases: phases.length, nTasks: tasks.length };
}

/** The --structure document. */
export function planStructure(parsed: Parsed, content: string): object {
  const phases = parsed.phases.map((p) => ({
    number: p.number,
    title: p.title,
    start_line: p.startLine,
    tasks: parsed.tasks
      .filter((t) => t.phase === p.number)
      .map((t) => ({ id: t.id, done: t.done, text: t.text })),
  }));
  return { phases, acs: parsed.acs.map((a) => ({ id: a.id, done: a.done })), prerequisites: planPrerequisites(content) };
}

/** The --census document. */
export function planCensus(parsed: Parsed): object {
  const order: string[] = [];
  const total = new Map<string, number>();
  const done = new Map<string, number>();
  for (const p of parsed.phases) {
    if (!total.has(p.number)) { total.set(p.number, 0); done.set(p.number, 0); order.push(p.number); }
  }
  for (const t of parsed.tasks) {
    if (!total.has(t.phase)) { total.set(t.phase, 0); done.set(t.phase, 0); order.push(t.phase); }
    total.set(t.phase, (total.get(t.phase) ?? 0) + 1);
    if (t.done) done.set(t.phase, (done.get(t.phase) ?? 0) + 1);
  }
  let gt = 0, gd = 0;
  const census = order.map((p) => {
    const t = total.get(p) ?? 0, d = done.get(p) ?? 0;
    gt += t; gd += d;
    return { phase: p, total: t, done: d, open: t - d };
  });
  return { census, totals: { tasks: gt, done: gd, open: gt - gd } };
}

/** The --anchors document. */
export function planAnchors(file: string, content: string): object {
  const planDir = dirname(resolve(file));
  const paths = new Set<string>();
  // The extension must end at a word boundary so `.json` is not read as `.js`.
  const re = /[A-Za-z0-9_./-]+\.(?:csproj|json|tsx|yaml|yml|cs|ts|js|sh|md|sql|py)(?![A-Za-z0-9_])/g;
  for (const p of content.match(re) ?? []) {
    if (p.includes("://")) continue;
    paths.add(p);
  }
  const anchors = [...paths].sort().map((p) => ({
    path: p,
    exists: existsSync(`${planDir}/${p}`) || (p.startsWith("/") && existsSync(p)),
  }));
  return { anchors };
}

/** The --summary document shape. */
export interface PlanSummary {
  plan_file: string;
  doc_id: string | null;
  issue_number: string | null;
  planning_repo: string | null;
  phases_total: number;
  phases_complete: number;
  current_phase: string;
  tasks_done: number;
  tasks_open: number;
  tasks_total: number;
  pct_tasks: number;
  weighted: { done: number; total: number; pct: number };
  sized_tasks: number;
  open_questions: number;
  unchecked_acs: number;
}

/** The --summary document (progress counts plus artifact header routing fields). */
export function planSummary(file: string, parsed: Parsed, content: string): PlanSummary {
  // Header routing fields (null when absent); planning_repo "none" (the
  // sanctioned ungoverned sentinel) normalizes to null, same as absence.
  const hv = (k: string): string | null => {
    const v = headerField(content, k);
    return v === "" ? null : v;
  };
  const planning = (() => {
    const v = hv("planning_repo");
    return v === "none" ? null : v;
  })();

  // Phase-order metrics (phases counted only when they carry tasks).
  const order = parsed.phases.map((p) => p.number);
  const phaseHasTask = new Set(parsed.tasks.map((t) => t.phase));
  const phaseOpen = new Map<string, number>();
  for (const t of parsed.tasks) {
    if (!t.done) phaseOpen.set(t.phase, (phaseOpen.get(t.phase) ?? 0) + 1);
  }

  const phasesWithTasks = order.filter((p) => phaseHasTask.has(p));
  const phasesComplete = phasesWithTasks.filter((p) => (phaseOpen.get(p) ?? 0) === 0).length;

  let currentPhase = phasesWithTasks.find((p) => (phaseOpen.get(p) ?? 0) > 0) ?? "";
  if (currentPhase === "" && phasesWithTasks.length > 0) {
    currentPhase = phasesWithTasks[phasesWithTasks.length - 1] as string;
  }

  const totalTasks = parsed.tasks.length;
  const doneTasks = parsed.tasks.filter((t) => t.done).length;
  const weight = (s: string): number => (s === "S" ? 1 : s === "L" ? 4 : 2); // unsized = M
  const weightedTotal = parsed.tasks.reduce((a, t) => a + weight(t.size), 0);
  const weightedDone = parsed.tasks.filter((t) => t.done).reduce((a, t) => a + weight(t.size), 0);
  const sizedTasks = parsed.tasks.filter((t) => t.size !== "").length;
  const pct = totalTasks > 0 ? (100 * doneTasks / totalTasks).toFixed(1) : "0.0";
  const wpct = weightedTotal > 0 ? (100 * weightedDone / weightedTotal).toFixed(1) : "0.0";
  const sizedRatio = totalTasks > 0 ? (sizedTasks / totalTasks).toFixed(2) : "0.00";
  const openQuestions = (content.match(/\[QUESTION\]/g) ?? []).length;
  const uncheckedAcs = parsed.acs.filter((a) => !a.done).length;

  const out = {
    plan_file: basename(file),
    doc_id: hv("doc_id"),
    issue_number: hv("issue_number"),
    planning_repo: planning,
    phases_total: phasesWithTasks.length,
    phases_complete: phasesComplete,
    current_phase: currentPhase,
    tasks_done: doneTasks,
    tasks_open: totalTasks - doneTasks,
    tasks_total: totalTasks,
    pct_tasks: Number(pct),
    weighted: { done: weightedDone, total: weightedTotal, pct: Number(wpct) },
    sized_tasks: Number(sizedRatio),
    open_questions: openQuestions,
    unchecked_acs: uncheckedAcs,
  };
  return out;
}
