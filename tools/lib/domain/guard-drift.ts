// guard-drift.ts — detection only: does the toolbox's read-only set still look the way it was installed?
// Three things are reported: locked paths that have a write bit (the lock is open, or something reopened it),
// tracked files that differ from HEAD, and untracked files. The toolbox is checked against its own git checkout,
// limited to the locked trees and the root's own files; each copilot import is a separate checkout and is checked against its own HEAD.
// Nothing is repaired and nothing is blocked; a failed git call is a note.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { realSetFs, waitForWriter, writablePaths, type LockIo } from "./guard-lock.ts";
import { IMPORT_DIRS, lockPlan } from "./guard-lock-set.ts";

export interface DriftReport {
  /** Entries in a locked tree that have a write bit. */
  writable: string[];
  /** Tracked files modified or deleted against HEAD. */
  changed: string[];
  /** Untracked files (informational: a tool may leave output in a locked tree). */
  untracked: string[];
  /** Why part of the check could not be made. */
  notes: string[];
}

/** One git call: the output text, or null when it failed. */
export type GitRunner = (cwd: string, args: readonly string[]) => string | null;

export const realGit: GitRunner = (cwd, args) => {
  const r = spawnSync("git", ["--literal-pathspecs", "-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? (r.stdout ?? "") : null;
};

/** Split `git status --porcelain -z` into tracked changes and untracked paths. */
function parseStatus(out: string): { changed: string[]; untracked: string[] } {
  const changed: string[] = [];
  const untracked: string[] = [];
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] as string;
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    // A rename or copy carries its source as the next field.
    if (code[0] === "R" || code[0] === "C") i++;
    (code === "??" ? untracked : changed).push(path);
  }
  return { changed, untracked };
}

function status(cwd: string, pathspecs: readonly string[], git: GitRunner): { changed: string[]; untracked: string[] } | null {
  const out = git(cwd, ["status", "--porcelain", "-z", "--untracked-files=all", ...(pathspecs.length > 0 ? ["--", ...pathspecs] : [])]);
  return out === null ? null : parseStatus(out);
}

/** Check the toolbox at root. Never throws. */
export function checkDrift(root: string, git: GitRunner = realGit): DriftReport {
  const report: DriftReport = { writable: [], changed: [], untracked: [], notes: [] };
  report.writable = writablePaths(root).map((p) => relative(root, p) || ".");

  const importRoots = IMPORT_DIRS.map((d) => join(root, "copilot", d));
  const plan = lockPlan(root, realSetFs);
  // The locked trees, then the root's own files (the root directory is not a git path); each copilot import is checked below.
  const trees = [...plan.trees.filter((t) => !importRoots.includes(t)), ...plan.shallow.filter((p) => p !== root)];
  if (git(root, ["rev-parse", "--is-inside-work-tree"]) === null) {
    report.notes.push(`${root} is not a git checkout, so its changes against HEAD were not checked`);
  } else {
    const s = status(
      root,
      trees.map((t) => relative(root, t)),
      git,
    );
    if (s === null) report.notes.push(`git status failed in ${root}, so its changes against HEAD were not checked`);
    else {
      report.changed.push(...s.changed);
      report.untracked.push(...s.untracked);
    }
  }

  for (const dir of importRoots) {
    const label = relative(root, dir);
    if (!existsSync(dir)) continue;
    if (!existsSync(join(dir, ".git"))) {
      report.notes.push(`${label} is not a git checkout, so its changes against HEAD were not checked`);
      continue;
    }
    const s = status(dir, [], git);
    if (s === null) {
      report.notes.push(`git status failed in ${label}, so its changes against HEAD were not checked`);
      continue;
    }
    report.changed.push(...s.changed.map((p) => join(label, p)));
    report.untracked.push(...s.untracked.map((p) => join(label, p)));
  }
  return report;
}

/** The drift in one line: empty when there is nothing to say. */
export function driftSummary(r: DriftReport): string {
  const parts: string[] = [];
  if (r.writable.length > 0) parts.push(`${r.writable.length} writable path(s) in the locked trees`);
  if (r.changed.length > 0) parts.push(`${r.changed.length} file(s) changed against HEAD`);
  return parts.length === 0 ? "" : `the toolbox drifted: ${parts.join(", ")}; devenv-guard-doctor lists them`;
}

const RULE = "!".repeat(64);

/**
 * What the container start tells the user, empty when the toolbox is locked and unchanged. An open toolbox gets a banner, unless
 * a writer still runs after waitMs: that one locks it when it finishes.
 */
export async function startReport(root: string, io: LockIo, waitMs: number): Promise<string> {
  const running = (pid: number): string => `guard-lock: a writer (pid ${pid}) is still running; it locks the toolbox when it finishes`;
  const writer = await waitForWriter(root, io, waitMs);
  if (writer !== null) return running(writer);
  const report = checkDrift(root);
  if (report.writable.length > 0) {
    // A writer may have opened the toolbox after the wait, and may have locked it again since.
    const late = await waitForWriter(root, io, 0);
    if (late !== null) return running(late);
    report.writable = writablePaths(root);
  }
  const line = driftSummary(report);
  if (report.writable.length === 0) return line === "" ? "" : `guard-lock: ${line}`;
  return [
    RULE,
    "WARNING: THE TOOLBOX IS NOT LOCKED",
    "Agents can change the code and rules of the running devenv.",
    "",
    "Lock it from your own terminal:",
    "  devenv-guard-lock lock --force",
    "",
    line,
    "Details: docs/Command-Guard.md",
    RULE,
  ].join("\n");
}
