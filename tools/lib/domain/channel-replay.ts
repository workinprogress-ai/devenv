// channel-replay.ts — the model behind release-channel promotion: which source
// commits to carry over, the result of replaying them, the ref updates that
// follow, and the plan text shown before anything is pushed.
//
// The destination channel is only ever fast-forwarded. A reconcile rewrites
// the source branch (the less released side); a pick leaves it alone.
//
// Strip-only compatible: no parameter properties, enums, or namespaces.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { diskTempBase } from "../core/temp-dir.ts";
import { SPAWN_MAX_BUFFER, assertSpawnCompleted } from "../core/spawn.ts";

export interface CommitInfo {
  sha: string;
  subject: string;
}

/** How a source commit was paired with its destination copy. */
export type DropReason = "same-patch" | "cited" | "same-change-id" | "no-change";

export interface DroppedCommit extends CommitInfo {
  reason: DropReason;
  /** The destination commit that accounts for it. */
  counterpartSha?: string;
}

/** Why a source commit stops the whole promotion. */
export type RefusalReason = "duplicate-change-id" | "action-lost" | "merge-commit";

export interface RefusedCommit extends CommitInfo {
  reason: RefusalReason;
  /** The destination commit it was matched with. */
  counterpart?: CommitInfo;
}

export interface ReplayRequest {
  /** Repository directory; null means the current one. */
  repo: string | null;
  /** The commit the replay starts from (the destination tip). */
  baseRef: string;
  /** Shas to apply, in order. */
  commits: string[];
  /** Picks cite their source (`-x`); reconcile replays keep messages byte-for-byte. */
  citeSource: boolean;
  /** Asked to settle a conflict in the replay's worktree; without it, or on
   * false, the replay ends at the conflict. */
  onConflict?: ResolveConflict;
}

export interface Conflict {
  /** The commit being applied. */
  sha: string;
  /** The worktree to resolve it in. */
  dir: string;
  files: string[];
  /** Why the last answer was not accepted. */
  problem?: string;
}

export type ResolveConflict = (conflict: Conflict) => Promise<boolean>;

export type ReplayResult = { ok: true; tip: string; emptied: string[] } | { ok: false; conflictSha: string };

export type PromotionMode = "reconcile" | "pick";

export interface PromotionPlan {
  mode: PromotionMode;
  /** Channel names (master, beta, canary). */
  source: string;
  destination: string;
  sourceBranch: string;
  destinationBranch: string;
  /** The inspected origin tips the plan was made against. */
  sourceTip: string;
  destinationTip: string;
  /** Commits replayed (reconcile) or picked (pick). */
  commits: CommitInfo[];
  dropped: DroppedCommit[];
  /** Destination commits the source gets by being moved onto the result. */
  received?: CommitInfo[];
  trial: ReplayResult;
  /** The source has nothing of its own, so moving it is a plain fast-forward. */
  sourceBehind?: boolean;
}

export interface RefUpdate {
  branch: string;
  oldTip: string;
  newTip: string;
  /** A rewrite is not a fast-forward and needs a lease pinned to oldTip. */
  rewrite: boolean;
}

/** The ref updates a plan would push; empty when the replay conflicted. */
export function refUpdates(plan: PromotionPlan): RefUpdate[] {
  if (!plan.trial.ok) return [];
  const newTip = plan.trial.tip;
  const updates: RefUpdate[] = [];
  if (plan.mode === "reconcile") {
    updates.push({ branch: plan.sourceBranch, oldTip: plan.sourceTip, newTip, rewrite: plan.sourceBehind !== true });
  }
  updates.push({ branch: plan.destinationBranch, oldTip: plan.destinationTip, newTip, rewrite: false });
  return updates.filter((u) => u.oldTip !== u.newTip);
}

const LABEL_WIDTH = 26;
const DROP_REASON_TEXT: Record<DropReason, string> = { "same-patch": "same patch", cited: "cited", "same-change-id": "same Change-Id", "no-change": "adds nothing" };

const short = (sha: string): string => sha.slice(0, 12);

function rows(label: string, entries: string[]): string[] {
  return entries.map((entry, i) => `  ${(i === 0 ? label : "").padEnd(LABEL_WIDTH)}${entry}`);
}

/** The plan output, one string per line. */
export function renderPlan(plan: PromotionPlan): string[] {
  const commit = (c: CommitInfo): string => `${short(c.sha)} ${c.subject}`;
  const lines = [`Planned promotion: ${plan.destination} <- ${plan.source} (${plan.mode})`];
  lines.push(
    ...rows(
      `Drop (already on ${plan.destination}):`,
      plan.dropped.map((c) => `${commit(c)}   [${DROP_REASON_TEXT[c.reason]}]`),
    ),
  );
  const verb = plan.mode === "pick" ? "Pick" : "Replay";
  lines.push(...rows(`${verb} onto ${plan.destination}:`, plan.commits.map(commit)));
  lines.push(...rows(`${plan.source} receives:`, (plan.received ?? []).map(commit)));

  const updates = refUpdates(plan).map((u) =>
    u.rewrite
      ? `${u.branch} rewritten ${short(u.oldTip)} -> ${short(u.newTip)}`
      : `${u.branch} fast-forwards to ${short(u.newTip)}`,
  );
  if (updates.length > 0) lines.push(`  Refs: ${updates.join("; ")}`);

  lines.push(`  Trial replay: ${plan.trial.ok ? "applies cleanly" : `conflicts at ${short(plan.trial.conflictSha)}`}`);
  if (plan.destination === "master") lines.push("  Note: pushing to master publishes a release");
  // A pick whose commits add nothing has nothing to push.
  if (plan.trial.ok && !(plan.mode === "pick" && plan.commits.length === 0)) {
    const picked = plan.mode === "pick" ? ` --pick ${plan.commits.map((c) => short(c.sha)).join(",")}` : "";
    lines.push(`Push with: devenv-channel-promote ${plan.source} ${plan.destination}${picked} --push`);
  }
  return lines;
}

function run(repo: string | null, args: string[]): { status: number; out: string; err: string; signal: NodeJS.Signals | null } {
  const argv = repo ? ["-C", repo, ...args] : args;
  const r = spawnSync("git", argv, { encoding: "utf8", maxBuffer: SPAWN_MAX_BUFFER });
  if (r.signal === null) assertSpawnCompleted(r, ["git", ...argv]);
  return { status: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "", signal: r.signal };
}

function read(repo: string | null, args: string[]): string {
  const r = run(repo, args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.err.trim()}`);
  return r.out;
}

interface LogEntry extends CommitInfo {
  /** `=` when an equivalent patch is on the other side of the range. */
  mark: string;
  merge: boolean;
  body: string;
  /** Commit date, in seconds. */
  date: number;
  /** Author date, in seconds; a replay or a pick keeps it. */
  authored: number;
  changeIds: string[];
  actions: string[];
}

function log(repo: string | null, args: string[]): LogEntry[] {
  const format = "%m%x00%H%x00%P%x00%s%x00%B%x00%(trailers:key=Change-Id,valueonly,separator=%x2C)%x00%(trailers:key=Devenv-Action,valueonly,separator=%x2C)%x00%ct%x00%at%x00";
  const fields = read(repo, ["log", "--no-show-signature", "--reverse", "--topo-order", `--format=${format}`, ...args]).split("\0");
  const entries: LogEntry[] = [];
  const list = (value: string): string[] => value.split(",").map((v) => v.trim()).filter((v) => v !== "");
  for (let i = 0; i + 8 < fields.length; i += 9) {
    entries.push({
      mark: (fields[i] ?? "").trim(),
      sha: fields[i + 1] ?? "",
      merge: (fields[i + 2] ?? "").includes(" "),
      subject: fields[i + 3] ?? "",
      body: fields[i + 4] ?? "",
      changeIds: list(fields[i + 5] ?? ""),
      actions: list((fields[i + 6] ?? "").toLowerCase()),
      date: Number(fields[i + 7]),
      authored: Number(fields[i + 8]),
    });
  }
  return entries;
}

const CITATION = /^\(cherry picked from commit ([0-9a-f]{40,64})\)$/gm;

// The id of a patch with whitespace significant (git's own matching ignores
// it); null for no patch. The diff is passed on as bytes: decoding could merge
// distinct ones.
function idOfPatch(repo: string | null, args: string[]): string | null {
  const at = repo ? ["-C", repo] : [];
  const argv = ["git", ...at, ...args, "--no-color", "--no-relative", "--no-ext-diff", "--no-textconv"];
  const diff = spawnSync("git", argv.slice(1), { maxBuffer: SPAWN_MAX_BUFFER });
  assertSpawnCompleted(diff, argv);
  const id = spawnSync("git", [...at, "patch-id", "--verbatim"], { input: diff.stdout, encoding: "utf8" });
  assertSpawnCompleted(id, ["git", "patch-id"]);
  if (diff.status !== 0 || id.status !== 0) throw new Error(`git patch-id failed for ${args.join(" ")}: ${(id.stderr ?? "").trim()}`);
  return id.stdout.split(" ")[0] || null;
}

const patchId = (repo: string | null, sha: string): string | null => idOfPatch(repo, ["show", "--no-show-signature", "--format=commit %H", sha]);

const REVERT = /^This reverts commit ([0-9a-f]{40,64})\b/gm;

// The commits of one side that a later commit of that side takes back, each with
// that commit: those git reverted by name, or, when it names none of them, one
// with the exact reverse patch.
function takenBack(repo: string | null, commits: LogEntry[]): Map<string, LogEntry> {
  const taken = new Map<string, LogEntry>();
  const forward = new Map<string, string | null>();
  const idOf = (sha: string): string | null => {
    if (!forward.has(sha)) forward.set(sha, idOfPatch(repo, ["diff", "--no-renames", `${sha}^`, sha]));
    return forward.get(sha) ?? null;
  };
  // Newest first, so that a revert which was itself taken back takes nothing back.
  for (let i = commits.length - 1; i > 0; i--) {
    const later = commits[i];
    if (later === undefined || taken.has(later.sha)) continue;
    const earlier = commits.slice(0, i).reverse();
    const names = new Set([...later.body.matchAll(REVERT)].map((m) => m[1]));
    let targets = earlier.filter((c) => names.has(c.sha));
    if (targets.length === 0) {
      const reverse = idOfPatch(repo, ["diff", "--no-renames", later.sha, `${later.sha}^`]);
      const match = reverse === null ? undefined : earlier.find((c) => !taken.has(c.sha) && idOf(c.sha) === reverse);
      targets = match === undefined ? [] : [match];
    }
    for (const c of targets) if (!taken.has(c.sha)) taken.set(c.sha, later);
  }
  return taken;
}

// Commits that would repeat a Change-Id in the history `baseRef` plus `added`,
// each with the commit it repeats. Repeats already on `baseRef` do not count.
function repeatedChangeIds(repo: string | null, baseRef: string, added: LogEntry[]): Map<string, CommitInfo> {
  const repeats = new Map<string, CommitInfo>();
  if (!added.some((c) => c.changeIds.length > 0)) return repeats;
  const bearers = new Map<string, CommitInfo[]>();
  for (const d of [...log(repo, [baseRef]), ...added]) {
    for (const id of d.changeIds) bearers.set(id, [...(bearers.get(id) ?? []), d]);
  }
  for (const c of added) {
    const other = c.changeIds.flatMap((id) => bearers.get(id) ?? []).find((d) => d.sha !== c.sha);
    if (other !== undefined) repeats.set(c.sha, { sha: other.sha, subject: other.subject });
  }
  return repeats;
}

/** The commits `tip` adds to `baseRef`, or those of them in `only`, whose
 * Change-Id another commit of the resulting history has: for a promotion that
 * replays nothing, or only what was picked. */
export function duplicateChangeIds(repo: string | null, baseRef: string, tip: string, only?: ReadonlySet<string>): RefusedCommit[] {
  const added = log(repo, [`${baseRef}..${tip}`]).filter((c) => only === undefined || only.has(c.sha));
  const repeats = repeatedChangeIds(repo, baseRef, added);
  return added.flatMap((c) => {
    const counterpart = repeats.get(c.sha);
    return counterpart === undefined ? [] : [{ sha: c.sha, subject: c.subject, reason: "duplicate-change-id" as const, counterpart }];
  });
}

const nulList = (out: string): string[] => out.split("\0").filter((v) => v !== "");

export interface Pairing {
  /** Source commits without a destination copy, in history order. */
  replay: CommitInfo[];
  /** Source commits the destination already holds. */
  dropped: DroppedCommit[];
  /** Destination commits the source does not hold, in history order. */
  destinationOnly: CommitInfo[];
  refused: RefusedCommit[];
}

/** The source commits there are to choose from, in history order: those the
 * destination has no copy of. Two that share a Change-Id are both offered, as
 * picking one of them is fine. */
export function pickCandidates(repo: string | null, sourceRef: string, destinationRef: string): CommitInfo[] {
  const { replay, refused } = pairCommits(repo, sourceRef, destinationRef);
  const offered = new Map([...replay, ...refused.filter((c) => c.reason === "duplicate-change-id")].map((c) => [c.sha, c.subject]));
  return read(repo, ["rev-list", "--reverse", "--topo-order", `${destinationRef}..${sourceRef}`])
    .split("\n")
    .flatMap((sha) => {
      const subject = offered.get(sha);
      return subject === undefined ? [] : [{ sha, subject }];
    });
}

/** Asks which of the options to take; `fallback` when the user cancels. */
export type Choose = (prompt: { message: string; options: { value: string; label: string }[]; fallback: string[] }) => Promise<string[]>;

/** The shas the user chooses among the candidates; none when cancelled. */
export function chooseCommits(candidates: CommitInfo[], message: string, choose: Choose): Promise<string[]> {
  return choose({ message, options: candidates.map((c) => ({ value: c.sha, label: `${short(c.sha)} ${c.subject}` })), fallback: [] });
}

/** Decide which commits of the two sides are the same change: a citation of the
 * source sha, then a shared Change-Id, then the same patch. Each commit is paired
 * once, except that a squashed commit may cite several. Two commits are not a
 * pair when one side has taken its own back and the other's was committed no
 * earlier than that revert was written: the newer one is meant to stand. Whether the content of a
 * pair agrees is for `buildBothWays` to find. */
export function pairCommits(repo: string | null, sourceRef: string, destinationRef: string): Pairing {
  const theirs = log(repo, [`${sourceRef}..${destinationRef}`]);
  const ours = log(repo, ["--cherry-mark", "--right-only", `${destinationRef}...${sourceRef}`]);
  const open = theirs.filter((d) => !d.merge);
  const pairs = new Map<string, [DropReason, LogEntry]>();
  const used = new Set<string>();
  const pair = (c: LogEntry, reason: DropReason, d: LogEntry): void => {
    pairs.set(c.sha, [reason, d]);
    used.add(d.sha);
  };
  const unpaired = (): LogEntry[] => ours.filter((c) => !c.merge && !pairs.has(c.sha));
  const ownTaken = takenBack(repo, ours.filter((c) => !c.merge));
  const theirTaken = takenBack(repo, open);
  const outdates = (revert: LogEntry | undefined, answered: LogEntry | undefined, copy: LogEntry): boolean =>
    revert !== undefined && answered === undefined && copy.date >= revert.authored;
  const pairable = (c: LogEntry, d: LogEntry): boolean =>
    !outdates(ownTaken.get(c.sha), theirTaken.get(d.sha), d) && !outdates(theirTaken.get(d.sha), ownTaken.get(c.sha), c);

  const cites = (d: LogEntry, sha: string): boolean => [...d.body.matchAll(CITATION)].some((m) => m[1] === sha);
  for (const c of unpaired()) {
    const d = open.find((other) => cites(other, c.sha) && pairable(c, other));
    if (d !== undefined) pair(c, "cited", d);
  }
  const cache = new Map<string, string | null>();
  const idOf = (sha: string): string | null => {
    if (!cache.has(sha)) cache.set(sha, patchId(repo, sha));
    return cache.get(sha) ?? null;
  };
  const samePatch = (c: LogEntry, d: LogEntry): boolean => idOf(c.sha) !== null && idOf(c.sha) === idOf(d.sha);
  // Identical patches are matched first, so the order of the commits cannot
  // hand one of them another commit's partner.
  const namesakes = (c: LogEntry): LogEntry[] => open.filter((d) => !used.has(d.sha) && d.changeIds.some((id) => c.changeIds.includes(id)) && pairable(c, d));
  for (const agrees of [samePatch, () => true]) {
    for (const c of unpaired()) {
      const d = namesakes(c).find((other) => agrees(c, other));
      if (d !== undefined) pair(c, "same-change-id", d);
    }
  }
  // Git matches every empty commit to every other one, so an empty commit (it
  // may carry only a trailer) is never paired by its patch.
  const isEmpty = (sha: string): boolean => run(repo, ["diff-tree", "--quiet", "-r", `${sha}^`, sha]).status === 0;
  for (const c of unpaired()) {
    if (c.mark !== "=" || isEmpty(c.sha)) continue;
    const d = open.find((other) => !used.has(other.sha) && samePatch(c, other) && pairable(c, other));
    if (d !== undefined) pair(c, "same-patch", d);
  }

  const repeats = repeatedChangeIds(repo, destinationRef, unpaired());
  const result: Pairing = { replay: [], dropped: [], destinationOnly: [], refused: [] };
  for (const c of ours) {
    const info: CommitInfo = { sha: c.sha, subject: c.subject };
    const found = pairs.get(c.sha);
    const other = repeats.get(c.sha);
    if (c.merge) result.refused.push({ ...info, reason: "merge-commit" });
    else if (found !== undefined) {
      const [reason, d] = found;
      // Dropping a commit must not lose an action its destination copy lacks.
      if (c.actions.some((a) => !d.actions.includes(a))) {
        result.refused.push({ ...info, reason: "action-lost", counterpart: { sha: d.sha, subject: d.subject } });
      } else result.dropped.push({ ...info, reason, counterpartSha: d.sha });
    } else if (other !== undefined) result.refused.push({ ...info, reason: "duplicate-change-id", counterpart: other });
    else result.replay.push(info);
  }
  for (const d of theirs) {
    const info: CommitInfo = { sha: d.sha, subject: d.subject };
    if (d.merge) result.refused.push({ ...info, reason: "merge-commit" });
    else if (!used.has(d.sha)) result.destinationOnly.push(info);
  }
  return result;
}

/** The dropped commits whose patch is not the one their destination copy has:
 * the likely cause when the two builds differ. */
export function differingPairs(repo: string | null, dropped: DroppedCommit[]): { source: CommitInfo; destination: CommitInfo }[] {
  return dropped.flatMap((source) => {
    const sha = source.counterpartSha;
    if (sha === undefined || patchId(repo, source.sha) === patchId(repo, sha)) return [];
    const subject = read(repo, ["log", "-1", "--no-show-signature", "--format=%s", sha]).trim();
    return [{ source, destination: { sha, subject } }];
  });
}

/** What turns the result into the check build, as a patch. */
export function buildDifference(repo: string | null, tip: string, checkTip: string): string {
  return read(repo, ["diff", "--no-color", "--no-relative", "--no-ext-diff", "--no-textconv", tip, checkTip]).trimEnd();
}

export type TwoWayResult =
  /** `emptied` are source commits left out because they add nothing. */
  | { ok: true; tip: string; emptied: string[] }
  /** `side` names the build that conflicted: the result, or the check of it. */
  | { ok: false; reason: "conflict"; side: "result"; conflictSha: string }
  | { ok: false; reason: "conflict"; side: "check"; conflictSha: string; tip: string }
  | { ok: false; reason: "differs"; tip: string; checkTip: string; files: string[] };

/** Build the promotion's result (the destination plus the unpaired source
 * commits), then build it again from the other side (the source plus the unpaired
 * destination commits). Only identical files prove that neither side loses
 * anything. */
export async function buildBothWays(repo: string | null, sourceTip: string, destinationTip: string, pairing: Pairing, onConflict?: ResolveConflict): Promise<TwoWayResult> {
  const shas = (commits: CommitInfo[]): string[] => commits.map((c) => c.sha);
  const result = await replayCommits({ repo, baseRef: destinationTip, commits: shas(pairing.replay), citeSource: false, ...(onConflict === undefined ? {} : { onConflict }) });
  if (!result.ok) return { ok: false, reason: "conflict", side: "result", conflictSha: result.conflictSha };
  // A source with no commits of its own has nothing the result could lose.
  if (run(repo, ["merge-base", "--is-ancestor", sourceTip, destinationTip]).status === 0) return { ok: true, tip: result.tip, emptied: result.emptied };

  const check = await replayCommits({ repo, baseRef: sourceTip, commits: shas(pairing.destinationOnly), citeSource: false });
  if (!check.ok) return { ok: false, reason: "conflict", side: "check", conflictSha: check.conflictSha, tip: result.tip };
  const files = nulList(read(repo, ["diff-tree", "-r", "-z", "--name-only", "--no-renames", result.tip, check.tip]));
  return files.length === 0 ? { ok: true, tip: result.tip, emptied: result.emptied } : { ok: false, reason: "differs", tip: result.tip, checkTip: check.tip, files };
}

/** A signal arrived during a replay; the temporary worktree is already gone. */
export class ReplayInterrupted extends Error {
  signal: NodeJS.Signals;
  constructor(signal: NodeJS.Signals) {
    super(`interrupted by ${signal}`);
    this.signal = signal;
  }
}

const SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

// Hooks would rewrite messages (and run project tooling on checkout); these
// commits passed them when they were written.
const REPLAY_CONFIG = ["-c", "core.hooksPath=/dev/null", "-c", "commit.cleanup=verbatim", "-c", "rerere.enabled=false",
  "-c", "merge.renames=true", "-c", "merge.directoryRenames=conflict", "-c", "diff.renames=true"];

const CONFLICT_MARKER = "^(<<<<<<<|>>>>>>>)( |$)";

// Files that would be left behind with the worktree, ignored ones included.
function untrackedProblem(dir: string): string | undefined {
  const files = nulList(read(dir, ["ls-files", "-z", "--others"]));
  return files.length === 0 ? undefined : `untracked files; delete what does not belong, and \`git add -f\` only what is meant for the commit: ${files.join(", ")}`;
}

// Why the worktree does not yet hold a resolution of the conflict.
function unresolved(dir: string, before: string, files: string[]): string | undefined {
  const picking = run(dir, ["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"]).status === 0;
  if (!picking && read(dir, ["rev-parse", "HEAD"]).trim() === before) {
    return "the cherry-pick was abandoned in the worktree; quit and run --fix again";
  }
  const unmerged = nulList(read(dir, ["diff", "-z", "--name-only", "--diff-filter=U"]));
  if (unmerged.length > 0) return `still unmerged: ${unmerged.join(", ")}`;
  if (run(dir, ["diff", "--quiet"]).status !== 0) return "some changes are not staged; `git add` them";
  const untracked = untrackedProblem(dir);
  if (untracked !== undefined) return untracked;
  const marked = run(dir, ["grep", "--cached", "-l", "-E", CONFLICT_MARKER, "--", ...files]);
  if (marked.status === 0) return `conflict markers remain in: ${marked.out.trim().split("\n").join(", ")}`;
  return undefined;
}

// Wait for the conflict to be settled, then commit what the worktree holds with
// the message and author of `sha`. False when the user gives up.
async function resolveInPlace(sha: string, dir: string, before: string, onConflict: ResolveConflict, stopped: Promise<boolean>): Promise<boolean> {
  const files = nulList(read(dir, ["diff", "-z", "--name-only", "--diff-filter=U"]));
  let problem: string | undefined;
  do {
    if (!(await Promise.race([onConflict({ sha, dir, files, ...(problem === undefined ? {} : { problem }) }), stopped]))) return false;
    problem = unresolved(dir, before, files);
  } while (problem !== undefined);
  // The user may have committed in the worktree; only the content is taken.
  read(dir, ["reset", "--quiet", "--soft", before]);
  read(dir, [...REPLAY_CONFIG, "commit", "--quiet", "--allow-empty", "-C", sha]);
  return true;
}

interface Worktree {
  dir: string;
  /** The signal received so far; the work should end then. */
  interrupted: () => NodeJS.Signals | null;
  /** Resolves false on a signal, to race against a question to the user. */
  stopped: Promise<boolean>;
}

// Run `work` in a temporary worktree at `baseRef`. The worktree is removed
// however the work ends, and a signal is raised once it is gone.
async function inWorktree<T>(repo: string | null, baseRef: string, prefix: string, work: (tree: Worktree) => Promise<T>): Promise<T> {
  let interrupted: NodeJS.Signals | null = null;
  let stop: (go: false) => void = () => undefined;
  const stopped = new Promise<boolean>((resolve) => {
    stop = resolve;
  });
  const onSignal = (signal: NodeJS.Signals): void => {
    interrupted = signal;
    stop(false);
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);
  const dir = mkdtempSync(join(diskTempBase(), prefix));
  try {
    read(repo, [...REPLAY_CONFIG, "worktree", "add", "--quiet", "--detach", dir, baseRef]);
    const result = await work({ dir, interrupted: () => interrupted, stopped });
    // Signal handlers only run between event-loop turns.
    await nextTurn();
    await nextTurn();
    if (interrupted !== null) throw new ReplayInterrupted(interrupted);
    return result;
  } finally {
    run(repo, ["worktree", "remove", "--force", dir]);
    rmSync(dir, { recursive: true, force: true });
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
}

/** Apply commits on a base in a temporary worktree; the user's tree is untouched. */
export async function replayCommits(request: ReplayRequest): Promise<ReplayResult> {
  const { repo, baseRef, commits, citeSource, onConflict } = request;
  return inWorktree(repo, baseRef, "channel-replay-", async ({ dir, interrupted, stopped }): Promise<ReplayResult> => {
    const emptied: string[] = [];
    const isEmpty = (at: string, sha: string): boolean => run(dir, ["diff-tree", "--quiet", "-r", `${at}^`, sha]).status === 0;
    let killed: NodeJS.Signals | null = null;
    for (const sha of commits) {
      const before = read(dir, ["rev-parse", "HEAD"]).trim();
      const pick = run(dir, [...REPLAY_CONFIG, "cherry-pick", "--allow-empty", "--keep-redundant-commits", ...(citeSource ? ["-x"] : []), sha]);
      await nextTurn();
      await nextTurn();
      killed = pick.signal;
      if (killed !== null || interrupted() !== null) break;
      if (pick.status !== 0) {
        if (read(dir, ["diff", "--name-only", "--diff-filter=U"]).trim() === "") {
          throw new Error(`cherry-pick of ${sha} failed: ${pick.err.trim()}`);
        }
        const settled = onConflict !== undefined && (await resolveInPlace(sha, dir, before, onConflict, stopped));
        if (interrupted() !== null) break;
        if (!settled) return { ok: false, conflictSha: sha };
      }
      // A commit that became empty here would be released as one that says it
      // changes something; one written empty, or carrying an action, is kept.
      if (isEmpty("HEAD", "HEAD") && !isEmpty(sha, sha) && read(dir, ["log", "-1", "--no-show-signature", "--format=%(trailers:key=Devenv-Action,valueonly)", sha]).trim() === "") {
        read(dir, ["reset", "--quiet", "--hard", "HEAD^"]);
        emptied.push(sha);
      }
    }
    // git itself was killed by a signal this process did not get.
    if (killed !== null && interrupted() === null) throw new ReplayInterrupted(killed);
    return { ok: true, tip: read(dir, ["rev-parse", "HEAD"]).trim(), emptied };
  });
}

/** Let the user edit the files of `baseRef` in a temporary worktree and return
 * the tree they leave; null when they give up. `onReady` is asked again, with
 * the problem, while conflict markers or unadded ignored files remain. */
export async function editFiles(repo: string | null, baseRef: string, onReady: (dir: string, problem?: string) => Promise<boolean>): Promise<string | null> {
  return inWorktree(repo, baseRef, "channel-edit-", async ({ dir, stopped }) => {
    let problem: string | undefined;
    for (;;) {
      if (!(await Promise.race([onReady(dir, problem), stopped]))) return null;
      read(dir, ["add", "--all"]);
      // Only ignored files are still untracked here.
      problem = untrackedProblem(dir);
      if (problem !== undefined) continue;
      const changed = nulList(read(dir, ["diff", "--cached", "-z", "--name-only", "--no-renames", baseRef]));
      const marked = changed.length === 0 ? null : run(dir, ["grep", "--cached", "-l", "-E", CONFLICT_MARKER, "--", ...changed]);
      if (marked?.status !== 0) return read(dir, ["write-tree"]).trim();
      problem = `conflict markers remain in: ${marked.out.trim().split("\n").join(", ")}`;
    }
  });
}

/** A commit of `tree` on `parent`, by the configured user. */
export function commitTree(repo: string | null, tree: string, parent: string, message: string): string {
  return read(repo, ["commit-tree", tree, "-p", parent, "-m", message]).trim();
}

/** A local branch at `sha` to restore from. False when the name is already on
 * another commit. */
export function ensureBackupBranch(repo: string | null, name: string, sha: string): boolean {
  const at = run(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]);
  if (at.status === 0) return at.out.trim() === sha;
  read(repo, ["branch", "--no-track", name, sha]);
  return true;
}

export interface PushResult {
  ok: boolean;
  /** git's report when the push was refused. */
  message: string;
}

/** Push every update in one all-or-nothing push; a rewrite is leased to the inspected tip. */
export function pushRefUpdates(repo: string | null, remote: string, updates: RefUpdate[]): PushResult {
  // A push with no refspec would fall back to push.default and push the current branch.
  if (updates.length === 0) return { ok: true, message: "" };
  const leases = updates.filter((u) => u.rewrite).map((u) => `--force-with-lease=refs/heads/${u.branch}:${u.oldTip}`);
  const refspecs = updates.map((u) => `${u.newTip}:refs/heads/${u.branch}`);
  const r = run(repo, ["push", "--atomic", ...leases, remote, ...refspecs]);
  return { ok: r.status === 0, message: r.err.trim() };
}

/** Tags reachable from the source but not the destination: a rewrite would orphan them. */
export function tagsOrphanedByRewrite(repo: string | null, sourceRef: string, destinationRef: string): string[] {
  return read(repo, ["tag", "--merged", sourceRef, "--no-merged", destinationRef]).split("\n").filter((t) => t !== "");
}
