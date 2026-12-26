// launch-checks.ts — may this worker start, and what should the user know first?
// The rules live in code because they must not depend on a model remembering
// them. checkLaunch is pure: it judges a request against the worker records of
// all runs and facts the caller gathered. A refusal ends the start. A warning
// stops it until the caller confirms explicitly; the choice is the user's.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ApprovalCheck } from "./approval.ts";
import type { Prerequisite } from "../plan.ts";
import type { WorkerRecord } from "./records.ts";

export interface LaunchRequest {
  run: string;
  worker: string;
  ticket: string;
  /** Skill directory name, e.g. devenv-delegate. */
  skill: string;
  /** Symlink-resolved repo folder. */
  repo: string;
  attended: boolean;
  changesCode: boolean;
  /** The user chose "documents" for a skill that the registry lists as code-changing. */
  loweredToDocuments: boolean;
  /** Tickets that may be in work at once. */
  limit: number;
}

export interface LaunchFacts {
  /** Records of every run on this machine. */
  records: WorkerRecord[];
  /** DEVENV_AGENT_WORKER of the calling process; set only inside a worker. */
  callerWorker: string;
  /** The calling session's own ID, when its CLI exposes one. */
  callerSessionId: string;
  /** Result of the approval check; null when the skill is not delegate. */
  approval: ApprovalCheck | null;
  /** What the approved plan says about this start; null when the skill is not delegate. */
  scope: { refusals: string[]; warnings: string[] } | null;
  /** What the plan of a delegate run needs from outside; empty for any other skill. */
  prerequisites: Prerequisite[];
  /** Paths with uncommitted changes in the repo, or why they could not be listed. */
  uncommitted: string[] | { problem: string };
  /** Sessions that the repo's session files name as active. */
  otherSessions: string[];
}

export interface LaunchVerdict {
  refusals: string[];
  warnings: string[];
  /** What each warning is about, without details that change by themselves, such as the list of uncommitted files. */
  subjects: string[];
}

export const DELEGATE_SKILL = "devenv-delegate";

/** Tickets that hold a place: started and not released. */
export function openTickets(records: WorkerRecord[]): Set<string> {
  return new Set(records.filter((r) => !r.released).map((r) => r.ticket));
}

export function checkLaunch(req: LaunchRequest, facts: LaunchFacts): LaunchVerdict {
  const refusals: string[] = [];
  const warnings: string[] = [];
  const subjects: string[] = [];
  const warn = (subject: string, text: string): void => {
    subjects.push(subject);
    warnings.push(text);
  };
  const { records } = facts;

  if (facts.callerWorker !== "" || (facts.callerSessionId !== "" && records.some((r) => r.sessionId === facts.callerSessionId))) {
    refusals.push("a worker cannot start workers; use your CLI's built-in sub agents, or report to the orchestrator");
  }

  if (records.some((r) => r.run === req.run && r.worker === req.worker)) {
    refusals.push(`run "${req.run}" already has a worker "${req.worker}"`);
  }

  if (req.skill === DELEGATE_SKILL) {
    if (facts.approval === null) refusals.push("a delegate run needs an approved agenda, and none was checked");
    else if (!facts.approval.ok) refusals.push(`a delegate run needs an approved agenda: ${facts.approval.reason}`);
  }

  if (facts.scope !== null) {
    refusals.push(...facts.scope.refusals);
    for (const w of facts.scope.warnings) warn(w, w);
  }

  for (const p of facts.prerequisites.filter((e) => e.open)) {
    const where = [p.for === "" ? "" : `for ${p.for}`, p.check === "" ? "" : `check: ${p.check}`].filter((w) => w !== "").join("; ");
    warn(`open prerequisite: ${p.text}`, `the plan needs something that is not marked as met: ${p.text}${where === "" ? "" : ` (${where})`}${p.ticked ? "; it is ticked, but does not say how it was checked" : ""}`);
  }

  const sameTicketActive = records.find((r) => r.ticket === req.ticket && !r.ended);
  if (sameTicketActive) {
    refusals.push(`ticket ${req.ticket} already has an active worker ("${sameTicketActive.worker}" in run "${sameTicketActive.run}")`);
  }

  const holder = records.find((r) => r.repo === req.repo && r.changesCode && !r.released && r.ticket !== req.ticket);
  if (holder && req.changesCode) {
    refusals.push(
      `${req.repo} is occupied by ticket ${holder.ticket} (worker "${holder.worker}" in run "${holder.run}"): one code-changing worker per repo, until that work is committed and its PR is open`,
    );
  } else if (holder) {
    warn(`code next to documents: ${req.repo} ${holder.ticket}`, `code is being changed in ${req.repo} for ticket ${holder.ticket}; this worker would write documents next to it`);
  }

  if (req.changesCode) {
    for (const r of records.filter((w) => w.repo === req.repo && !w.changesCode && !w.ended && w.ticket !== req.ticket)) {
      warn(`documents next to code: ${req.repo} ${r.ticket}`, `documents are being written in ${req.repo} for ticket ${r.ticket}; this worker would change code next to them`);
    }
  }

  // The limit counts tickets, not workers: the next worker of a ticket that
  // already holds a place (its commit worker, say) is never refused for it.
  const open = openTickets(records);
  if (!open.has(req.ticket) && open.size >= req.limit) {
    refusals.push(`${open.size} tickets are in work and the limit is ${req.limit}; a ticket has to finish first, or the user raises the limit with: agent-config set limit=N`);
  }

  if (!Array.isArray(facts.uncommitted)) {
    warn(`unchecked files: ${req.repo}`, `could not check ${req.repo} for uncommitted files: ${facts.uncommitted.problem}`);
  } else if (facts.uncommitted.length > 0) {
    const shown = facts.uncommitted.slice(0, 5).join(", ");
    warn(`uncommitted files: ${req.repo}`, `${req.repo} has ${facts.uncommitted.length} uncommitted file(s): ${shown}${facts.uncommitted.length > 5 ? ", …" : ""}`);
  }
  for (const s of facts.otherSessions) warn(`active session: ${req.repo} ${s.split(": ")[0]}`, `another session is active in ${req.repo}: ${s}`);
  if (req.loweredToDocuments) {
    warn(`documents only: ${req.skill}`, `/${req.skill} can change code, and this worker is started as one that writes documents only; nothing stops it from changing code next to another worker`);
  }

  return { refusals, warnings, subjects };
}

/** Names one set of warnings for one start, so that a confirmation can only follow a call that showed them for this worker. */
export const warningToken = (start: Pick<LaunchRequest, "run" | "worker" | "ticket">, subjects: string[]): string =>
  createHash("sha256").update(JSON.stringify([start.run, start.worker, start.ticket, subjects])).digest("hex").slice(0, 8);

/** Room for the listing of a very messy working tree. */
const MAX_STATUS_BYTES = 256 * 1024 * 1024;

/** Paths with uncommitted changes, from `git status --porcelain`; empty for a folder outside any git repo, and the reason when git fails inside one. */
export function uncommittedFiles(repo: string): string[] | { problem: string } {
  const r = spawnSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8", maxBuffer: MAX_STATUS_BYTES });
  if (r.status !== 0) {
    // Git cannot be asked whether this is a repo when it is git that fails, so look for .git.
    for (let dir = repo; ; dir = dirname(dir)) {
      if (existsSync(join(dir, ".git"))) return { problem: r.error?.message ?? (r.stderr.trim().split("\n")[0] || `git status ended with ${r.status ?? r.signal}`) };
      if (dir === dirname(dir)) return [];
    }
  }
  return r.stdout
    .split("\n")
    .filter((l) => l.length > 3)
    .map((l) => l.slice(3));
}

/**
 * Sessions that the repo's session coordination files name as active, as
 * "<file>: <status line>". Stale entries are normal in that registry, which is
 * why this is a warning for the user to judge and never a refusal.
 */
export function activeSessions(repo: string): string[] {
  const dir = join(repo, ".local-artifacts");
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).filter((n) => /^session-state-.*\.md$/.test(n)).sort()) {
    for (const line of readFileSync(join(dir, name), "utf8").split(/\r?\n/)) {
      if (/^status:\s*(active|boundary-wait)\b/.test(line)) out.push(`${name}: ${line.trim()}`);
    }
  }
  return out;
}
