// plan-grammar.ts — the one checkbox grammar for plans (pure, no imports).
// parsePlan, the markdown-plan-complete-* tools and the count helpers all
// classify lines through classifyCheckbox so they can never disagree about
// what is a task or an acceptance criterion.

export type CheckboxKind = "task" | "ac" | "other";

export interface CheckboxLine {
  kind: CheckboxKind;
  /** Task id ("2.1") or AC id ("AC-1.2"); "" for kind "other". */
  id: string;
  done: boolean;
  /** Leading whitespace; "" for a top-level item. */
  indent: string;
  /** Text after the checkbox, with any leading bold marker intact. */
  body: string;
}

// `.` does not match \r, so the pattern is deliberately not end-anchored.
const CHECKBOX = /^([ \t]*)-[ \t]+\[([ xX])\][ \t]+/;
// Task: optional bold, then a dotted numeric id (2.1, 2.1.1) at the start.
const TASK_ID = /^(?:\*\*)?(\d+(?:\.\d+)+)/;
// AC: optional anchor tag and bold, then AC-N[.N...] as the leading token.
const AC_ID = /^(?:<a\b[^>]*><\/a>)?(?:\*\*)?(AC-\d+(?:\.\d+)*)(?![\w])/;

/** Classify one line; null when it is not a checkbox item. Tasks are tested first. */
export function classifyCheckbox(line: string): CheckboxLine | null {
  const m = CHECKBOX.exec(line);
  if (!m) return null;
  const body = line.slice(m[0].length);
  const done = m[2] !== " ";
  const indent = m[1] as string;
  const task = TASK_ID.exec(body);
  if (task) return { kind: "task", id: task[1] as string, done, indent, body };
  const ac = AC_ID.exec(body);
  if (ac) return { kind: "ac", id: ac[1] as string, done, indent, body };
  return { kind: "other", id: "", done, indent, body };
}

/** For each line whether it belongs to a fenced code block; an example in one is no part of the plan. */
export function inFence(lines: readonly string[]): boolean[] {
  const fenced: boolean[] = [];
  let open = "";
  let start = 0;
  for (const [i, line] of lines.entries()) {
    const mark = /^\s*(`{3,}(?!.*`)|~{3,})(.*)$/.exec(line.replace(/\r$/, ""));
    if (open === "") {
      open = mark?.[1] ?? "";
      start = i;
      fenced.push(open !== "");
      continue;
    }
    if (mark !== null && (mark[1] as string).startsWith(open) && (mark[2] as string).trim() === "") open = "";
    fenced.push(true);
  }
  // A block that is never closed must not hide the rest of the plan.
  return open === "" ? fenced : fenced.fill(false, start);
}

const PREREQUISITES = /^(?:\d+(?:\.\d+)*[.)]?\s+)?[*_]*prerequisites?[*_]*\s*(?::|\(.*\))?[*_]*\s*#*\s*$/i;

/**
 * For each line whether it belongs to the "Prerequisites" section: what the plan
 * needs from outside. Its checkboxes are neither tasks nor criteria. The heading
 * may carry a number, bold marks, a colon or a remark in parentheses, and have any
 * level from 2; below a phase only level 2 counts, because tasks may follow a
 * lower one. lintPlan warns about a heading that is close to it but not read.
 */
export function inPrerequisites(lines: readonly string[]): boolean[] {
  const fenced = inFence(lines);
  let level = 0; // of the section's heading; 0 outside the section
  let inPhase = false;
  return lines.map((line, i) => {
    const heading = fenced[i] ? null : /^(#+)\s+(.*)/.exec(line);
    if (heading === null) return level > 0;
    const own = (heading[1] as string).length;
    const title = heading[2] as string;
    if (/^Phase\s+\d/.test(title)) {
      inPhase = true;
      level = 0;
      return false;
    }
    if (own <= 2) inPhase = false;
    if (!inPhase && own >= 2 && PREREQUISITES.test(title)) level = own;
    else if (own <= level) level = 0;
    return level > 0;
  });
}

/** The first line index (0-based) holding a checkbox item of this kind and id, or -1. */
export function findCheckboxIndex(lines: readonly string[], kind: "task" | "ac", id: string): number {
  const outside = inPrerequisites(lines);
  for (let i = 0; i < lines.length; i++) {
    const c = outside[i] ? null : classifyCheckbox(lines[i] as string);
    if (c && c.kind === kind && c.id === id && taskIdBoundaryOk(c)) return i;
  }
  return -1;
}

// A task id must end at the id: `2.1` is not `2.1a` and not the start of `2.1x`.
function taskIdBoundaryOk(c: CheckboxLine): boolean {
  if (c.kind !== "task") return true;
  const after = c.body.replace(/^\*\*/, "").slice(c.id.length);
  return !/^[A-Za-z0-9]/.test(after);
}
