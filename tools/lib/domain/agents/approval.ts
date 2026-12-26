// approval.ts — the recorded approval that lets an orchestrator start a delegate
// run: an agenda line (one mode per phase) and a fingerprint of what the user
// approved. The fingerprint covers the plan's target_repos, the numbers and
// titles of its phases, each phase's agenda entry, and the plan sync. Ticks, notes
// and task edits do not change it; another repo, a phase added, removed, renamed or
// reordered, a different agenda entry or another plan sync does. The check detects
// change, not authorship.
import { createHash } from "node:crypto";
import { headerField } from "../artifacts.ts";
import { parsePlan } from "../plan.ts";

export const AGENDA_MODES = ["delegate", "gate", "supervised", "pair", "unattended"] as const;
export type AgendaMode = (typeof AGENDA_MODES)[number];

/** Bounds a mistyped range; no plan comes near it. */
const MAX_PHASE = 500;

export interface ParsedAgenda {
  /** Phase number → mode. */
  modes: Map<string, AgendaMode>;
  /** Phase number → the entry as approved: the mode and its remark, spaces collapsed. */
  entries: Map<string, string>;
  /** Whether the run may keep the plan synced to its issue; off when the line does not say. */
  sync: "auto" | "off";
  errors: string[];
}

/**
 * Parse an agenda line as /devenv-delegate records it:
 *   agenda: 1 delegate | 2 supervised (per-task) | 3-5 unattended (budget 2h) | 6 pair → resume | sync: auto
 * A segment is a phase or a phase range, a mode, and an optional remark. The
 * remark is part of the approval: it can hold a cadence or a budget. The sync
 * segment is "auto" or "off".
 */
export function parseAgenda(line: string): ParsedAgenda {
  const modes = new Map<string, AgendaMode>();
  const entries = new Map<string, string>();
  const errors: string[] = [];
  let sync: ParsedAgenda["sync"] | undefined;
  const body = line.trim().replace(/^agenda:\s*/i, "");
  if (body === "") return { modes, entries, sync: "off", errors: ["the agenda is empty"] };
  for (const rawSegment of body.split("|")) {
    const segment = rawSegment.trim();
    if (segment === "") continue;
    if (/^sync:/i.test(segment)) {
      const value = segment.slice("sync:".length).trim().toLowerCase();
      if (sync !== undefined) errors.push("the agenda has more than one sync segment");
      else if (value === "auto" || value === "off") sync = value;
      else errors.push(`"${segment}" is not a plan sync (sync: auto or sync: off)`);
      continue;
    }
    const m = /^(\d+)(?:\s*-\s*(\d+))?\s+([a-z]+)\b/.exec(segment);
    if (!m) {
      errors.push(`cannot read the agenda entry "${segment}" (expected "<phase> <mode>" or "<first>-<last> <mode>")`);
      continue;
    }
    const mode = m[3]!;
    if (!(AGENDA_MODES as readonly string[]).includes(mode)) {
      errors.push(`"${mode}" in "${segment}" is not a mode (${AGENDA_MODES.join(", ")})`);
      continue;
    }
    const first = Number(m[1]);
    const last = m[2] === undefined ? first : Number(m[2]);
    if (last < first) {
      errors.push(`the range in "${segment}" runs backwards`);
      continue;
    }
    if (last > MAX_PHASE) {
      errors.push(`"${segment}" names a phase above ${MAX_PHASE}`);
      continue;
    }
    const entry = segment.slice(segment.indexOf(mode, m[0].length - mode.length)).replace(/\s+/g, " ");
    for (let n = first; n <= last; n++) {
      if (modes.has(String(n))) errors.push(`phase ${n} has more than one agenda entry`);
      else {
        modes.set(String(n), mode as AgendaMode);
        entries.set(String(n), entry);
      }
    }
  }
  return { modes, entries, sync: sync ?? "off", errors };
}

/** The target_repos header value as a sorted, de-duplicated list of owner/repo. */
export function parseTargetRepos(value: string): { repos: string[]; errors: string[] } {
  const errors: string[] = [];
  const repos = new Set<string>();
  for (const part of value.split(",").map((p) => p.trim()).filter((p) => p !== "")) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(part)) errors.push(`target_repos entry "${part}" is not owner/repo`);
    else repos.add(part.toLowerCase());
  }
  return { repos: [...repos].sort(), errors };
}

export interface ApprovalPhase {
  number: string;
  title: string;
  /** Empty for a finished phase that the agenda does not name. */
  mode: string;
}

export type PlanApproval =
  | { ok: true; fingerprint: string; targetRepos: string[]; phases: ApprovalPhase[] }
  | { ok: false; errors: string[] };

/** The fingerprint of a plan under an agenda, or the reasons it cannot be approved as it stands. */
export function planApproval(planContent: string, agendaLine: string): PlanApproval {
  const errors: string[] = [];
  const header = headerField(planContent, "target_repos");
  if (header === "") {
    errors.push("the plan has no target_repos in its header; add it with: artifact-header <plan> --set target_repos=<owner>/<repo>");
  }
  const { repos, errors: repoErrors } = parseTargetRepos(header);
  errors.push(...repoErrors);
  const agenda = parseAgenda(agendaLine);
  errors.push(...agenda.errors);

  const parsed = parsePlan(planContent);
  if (parsed.phases.length === 0) errors.push("the plan has no phases");
  const known = new Set(parsed.phases.map((p) => p.number));
  for (const n of agenda.modes.keys()) if (!known.has(n)) errors.push(`the agenda names phase ${n}, which the plan does not have`);
  const open = new Set(parsed.tasks.filter((t) => !t.done).map((t) => t.phase));
  const phases: ApprovalPhase[] = parsed.phases.map((p) => ({ number: p.number, title: p.title.trim(), mode: agenda.modes.get(p.number) ?? "" }));
  for (const p of phases) {
    if (p.mode === "" && open.has(p.number)) errors.push(`phase ${p.number} has open tasks and no agenda entry`);
  }
  if (errors.length > 0) return { ok: false, errors };

  const canonical = JSON.stringify({ v: 1, repos, phases: phases.map((p) => [p.number, p.title, agenda.entries.get(p.number) ?? ""]), sync: agenda.sync });
  const fingerprint = `ap1-${createHash("sha256").update(canonical).digest("hex").slice(0, 20)}`;
  return { ok: true, fingerprint, targetRepos: repos, phases };
}

/**
 * What a worker's request for approval stands for right now: the content of the
 * file, or, for an agenda, the scope that the agenda and its plan describe.
 */
export function requestFingerprint(kind: "approve" | "approve-agenda", text: string, fileContent: string): { ok: true; fingerprint: string } | { ok: false; errors: string[] } {
  if (kind === "approve-agenda") return planApproval(fileContent, text);
  return { ok: true, fingerprint: `sha256-${createHash("sha256").update(fileContent).digest("hex").slice(0, 20)}` };
}

export interface RecordedApproval {
  agenda: string;
  fingerprint: string;
}

/**
 * The approval that is in force: the last "## plan — approv…" section of a
 * session coordination file. Null when there is none, when it lacks a line, or
 * when it withdraws the approval ("## plan — approval withdrawn <UTC>"); an
 * older approval never comes back into force. To be sure of that, any heading
 * about a plan approval ends the one before it, however it is written and even in
 * a code fence, and only the exact form outside a fence starts a new one.
 */
export function readRecordedApproval(sessionFileText: string): RecordedApproval | null {
  let found: RecordedApproval | null = null;
  let section: { valid: boolean; agenda: string; fingerprint: string } | null = null;
  let fence = "";
  const close = (): void => {
    if (section) found = section.valid && section.agenda !== "" && section.fingerprint !== "" ? { agenda: section.agenda, fingerprint: section.fingerprint } : null;
    section = null;
  };
  for (const line of sessionFileText.split(/\r?\n/)) {
    if (/^\s*#+\s*plan\b.*approv/i.test(line)) {
      close();
      section = { valid: fence === "" && /^## plan — approved \d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}\S*)?(?: UTC)?\s*$/.test(line), agenda: "", fingerprint: "" };
      continue;
    }
    // A fence ends with at least as many of the same character and nothing after them.
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark) {
      if (fence === "") fence = mark[1]!;
      else if (mark[1]!.startsWith(fence) && mark[2]!.trim() === "") fence = "";
      continue;
    }
    if (fence !== "") continue;
    if (line.startsWith("## ")) {
      close();
    } else if (section) {
      const a = /^agenda:\s*(.+)$/.exec(line);
      if (a) section.agenda = a[1]!.trim().replace(/^`(.*)`$/, "$1").trim();
      const f = /^approval:\s*`?([^\s`]+)/.exec(line);
      if (f) section.fingerprint = f[1]!;
    }
  }
  close();
  return found;
}

export type ApprovalCheck = { ok: true; agenda: string; fingerprint: string; targetRepos: string[] } | { ok: false; reason: string };

/** Does the approval on record still match the plan as it is now? */
export function checkRecordedApproval(planContent: string, sessionFileText: string | null): ApprovalCheck {
  if (sessionFileText === null) return { ok: false, reason: "no session file with an approved agenda exists for this plan" };
  const recorded = readRecordedApproval(sessionFileText);
  if (recorded === null) return { ok: false, reason: 'the session file has no approval in force (its last section about a plan approval must start with a heading like "## plan — approved 2026-01-31T14:05Z" and have an agenda: and an approval: line)' };
  const now = planApproval(planContent, recorded.agenda);
  if (!now.ok) return { ok: false, reason: `the recorded agenda no longer fits the plan: ${now.errors.join("; ")}` };
  if (now.fingerprint !== recorded.fingerprint) {
    return { ok: false, reason: `the plan changed since the agenda was approved (recorded ${recorded.fingerprint}, now ${now.fingerprint}): its repos, its phases, a phase's agenda entry or the plan sync differ` };
  }
  return { ok: true, agenda: recorded.agenda, fingerprint: recorded.fingerprint, targetRepos: now.targetRepos };
}

/**
 * Does the approved plan belong to this start? A delegate worker works in one
 * repo, the one its plan names, on the ticket its plan was written for.
 */
export function delegateScope(plan: { targetRepos: string[]; issueNumber: string; docId: string }, start: { originRepo: string | null; ticket: string }): { refusals: string[]; warnings: string[] } {
  const refusals: string[] = [];
  const warnings: string[] = [];
  if (plan.targetRepos.length > 1) {
    refusals.push(`the plan changes ${plan.targetRepos.length} repos (${plan.targetRepos.join(", ")}); a delegate worker works in one. Split the plan, or run it in a session of its own`);
  } else if (start.originRepo === null) {
    warnings.push(`the repo has no origin remote, so it cannot be compared with the plan's target_repos (${plan.targetRepos.join(", ")})`);
  } else if (!plan.targetRepos.includes(start.originRepo.toLowerCase())) {
    refusals.push(`the plan is for ${plan.targetRepos.join(", ")}, and --repo is ${start.originRepo}`);
  }
  const ticketNumber = /#(\d+)$/.exec(start.ticket)?.[1];
  if (ticketNumber !== undefined && /^\d+$/.test(plan.issueNumber) && plan.issueNumber !== ticketNumber) {
    refusals.push(`the plan was written for issue ${plan.issueNumber}, and the ticket is ${start.ticket}`);
  } else if (ticketNumber !== undefined) {
    // An issue number alone does not say which repo's issue it is; the doc_id of a plan for an issue does.
    const own = /^dv1:([^:/]+\/[^:/]+):issue-(\d+):/.exec(plan.docId);
    const issue = own === null ? "" : `${own[1]!.toLowerCase()}#${own[2]!}`;
    if (issue !== "" && issue !== start.ticket) refusals.push(`the plan was written for ${issue}, and the ticket is ${start.ticket}`);
  }
  return { refusals, warnings };
}
