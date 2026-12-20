#!/usr/bin/env node
// devenv-channel-promote.ts - Advance one release channel to another.
// Version: 1.0.0
// Description: Promotes the source channel onto the destination channel
//              (canary -> beta, beta -> master). The destination is only ever
//              fast-forwarded. When it has commits the source lacks, the
//              source is replayed on top of it and rewritten in the same
//              all-or-nothing push. Default prints the plan; --push performs
//              it. --fix repairs a promotion that stops, rewriting the source
//              alone.
//              Never touches the working tree or the checked-out branch:
//              a user on the channel updates afterwards via devenv-update.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { logError, logInfo } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { gitCheck } from "../lib/core/git.ts";
import { changeIdGenerate } from "../lib/core/change-id.ts";
import { EXIT_API_FAILURE, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { confirm, isInteractive, multiSelect, select as choose, text } from "../lib/ui/prompts.ts";
import { constants } from "node:os";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { selfRoot } from "../lib/core/self-root.ts";
import { enclosingToolboxRoot } from "../lib/domain/guard-lock-set.ts";
import {
  ReplayInterrupted,
  buildBothWays,
  buildDifference,
  chooseCommits,
  commitTree,
  differingPairs,
  duplicateChangeIds,
  editFiles,
  ensureBackupBranch,
  pairCommits,
  pickCandidates,
  pushRefUpdates,
  refUpdates,
  renderPlan,
  replayCommits,
  tagsOrphanedByRewrite,
  type Conflict,
  type DroppedCommit,
  type Pairing,
  type PromotionPlan,
  type RefusedCommit,
  type ReplayResult,
  type TwoWayResult,
} from "../lib/domain/channel-replay.ts";

assertNodeFloor();

// The canonical channel set, single-sourced with the bash lane:
// .devcontainer/channel-helpers.bash declares the same names, and the
// devenv-channel-promote test suite pins the two declarations together.
const CHANNELS = ["master", "beta", "canary"] as const;
type Channel = (typeof CHANNELS)[number];

const channelBranch = (name: Channel): string =>
  name === "master" ? "master" : `channels/${name}`;

function isChannel(name: string): name is Channel {
  return (CHANNELS as readonly string[]).includes(name);
}

const SCRIPT_VERSION = "1.0.0";

const USAGE_TEXT = `Usage: devenv-channel-promote <source> <destination> [--pick <commits>... | --select] [--push]
       devenv-channel-promote <source> <destination> --fix

Advance the destination release channel to the source channel (canary -> beta,
beta -> master). The destination is only ever fast-forwarded.
"master" is a valid destination but never a source — nothing is more released
than master.

When the destination has commits the source lacks, the two are reconciled: the
source commits already on the destination are dropped, the rest are replayed on
top of it, and the source branch is rewritten to the result. It goes ahead only
when building the result from the other side gives the same files.

Default: print the plan (with a trial replay when reconciling), change nothing.
--push: perform it. Reconciling pushes both branches in one all-or-nothing push,
with the source leased to the tip the plan was made from, so it needs permission
to force-push the source branch. The working tree and the checked-out branch are
never touched: users on a channel update afterwards via devenv-update.

Run it in a clone of devenv, such as one under repos/; in the running devenv it
refuses.

Channels: master (released), beta (channels/beta), canary (channels/canary).

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
    --push                      Perform the push (default: plan only)
    --pick <sha|a..b>           Promote only these source commits (repeatable or
                                comma-separated)
    --select                    Choose the source commits from a terminal
                                checklist, then promote them as --pick does
                                (needs a terminal; not with --pick)
    --fix                       Repair a promotion that stops on a conflict or on
                                differing results, rewriting and pushing the source
                                branch after asking (needs a terminal; not with
                                --push, --pick or --select)

Exit codes: ${EXIT_MISUSE} bad input (including a commit that cannot be promoted);
${EXIT_API_FAILURE} a safety refusal or a failed git or push operation.

Examples:
    devenv-channel-promote canary beta
    devenv-channel-promote beta master --push`;

function usage(): never {
  console.log(USAGE_TEXT);
  process.exit(0);
}

interface Args {
  source: string;
  destination: string;
  push: boolean;
  /** --pick tokens, split on commas: single commits or a..b ranges. */
  pick: string[];
  select: boolean;
  fix: boolean;
}

function misuse(message: string): never {
  logError(message);
  process.exit(EXIT_MISUSE);
}

function splitPickTokens(values: string[]): string[] {
  const tokens = values.flatMap((v) => v.split(",")).map((t) => t.trim());
  for (const token of tokens) {
    const ends = token.split("..");
    if (token === "" || token.includes("...") || ends.length > 2 || ends.includes("")) {
      misuse(`invalid --pick value '${token}': give commits or <older>..<newer> ranges`);
    }
  }
  return tokens;
}

function parseArgs(): Args {
  let push = false;
  let pickValues: string[] = [];
  let select = false;
  let fix = false;
  let positionals: string[] = [];
  try {
    const cli = toolCli({
      name: "devenv-channel-promote",
      version: SCRIPT_VERSION,
      argv: process.argv.slice(2),
      noDryRun: true,
      options: {
        push: { type: "boolean", default: false },
        pick: { type: "string", multiple: true },
        select: { type: "boolean", default: false },
        fix: { type: "boolean", default: false },
      },
      rejectEmptyValues: true,
    });
    if (cli.common.help) usage();
    push = cli.values["push"] === true;
    const pick: unknown = cli.values["pick"];
    pickValues = Array.isArray(pick) ? (pick as string[]) : [];
    select = cli.values["select"] === true;
    fix = cli.values["fix"] === true;
    positionals = cli.positionals;
  } catch (err) {
    logError(errorMessage(err));
    console.error(USAGE_TEXT);
    process.exit(EXIT_MISUSE);
  }
  if (positionals.length !== 2) {
    logError("exactly two arguments required: <source> <destination>");
    console.error("Use --help for usage information");
    process.exit(EXIT_MISUSE);
  }
  const pick = splitPickTokens(pickValues);
  if (pick.length > 0 && select) misuse("--pick and --select cannot be combined");
  if (fix && (push || pick.length > 0 || select)) misuse("--fix cannot be combined with --push, --pick or --select");
  return { source: positionals[0] ?? "", destination: positionals[1] ?? "", push, pick, select, fix };
}

const commitLabel = (c: { sha: string; subject: string }): string => `${c.sha.slice(0, 12)} ${c.subject}`;

function refusalText(c: RefusedCommit, destination: Channel): string {
  if (c.reason === "merge-commit") return `merge commit, which cannot be replayed: ${commitLabel(c)}`;
  const other = c.counterpart === undefined ? "" : commitLabel(c.counterpart);
  if (c.reason === "action-lost") {
    return `dropping ${commitLabel(c)} would lose its Devenv-Action: ${other} (on ${destination}) does not carry it`;
  }
  if (c.reason === "duplicate-change-id") {
    return `two commits would share a Change-Id in one history: ${commitLabel(c)} and ${other}\n` +
      "Give one of them a new Change-Id (amend it without the trailer; the commit hook adds a new one). If you are applying a reverted change again, revert the revert instead.";
  }
  return commitLabel(c);
}

// Two commits repeating each other are one problem, not two.
function refusals(refused: RefusedCommit[], destination: Channel): string[] {
  const mirrored = (c: RefusedCommit, index: number): boolean =>
    refused.slice(0, index).some((e) => e.sha === c.counterpart?.sha && e.counterpart?.sha === c.sha);
  return refused.filter((c, i) => !mirrored(c, i)).map((c) => refusalText(c, destination));
}

const byHand = (source: Channel, destination: Channel): string =>
  `To get past this by hand, rebase ${channelBranch(source)} onto ${channelBranch(destination)} in a clone, ` +
  "settle each commit, push it, then promote.";

// The commits of `dstTip..srcTip` the tokens name. A commit named on its own
// must be one to promote; a range takes those of its commits that are, so its
// older end is only the exclusive lower bound and may be on the destination.
function namedCommits(tokens: string[], srcTip: string, dstTip: string, source: Channel, destination: Channel): { shas: Set<string>; singles: Map<string, string> } {
  const commitOf = (name: string): string => {
    const r = gitCheck(null, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`]);
    if (!r.ok) misuse(`--pick: '${name}' does not name a commit`);
    return r.out.trim();
  };
  const isAncestor = (older: string, newer: string): boolean =>
    gitCheck(null, ["merge-base", "--is-ancestor", older, newer]).ok;

  const shas = new Set<string>();
  const singles = new Map<string, string>();
  for (const token of tokens) {
    const ends = token.split("..").map(commitOf);
    const newest = ends[ends.length - 1] ?? "";
    if (!isAncestor(newest, srcTip)) misuse(`--pick: '${token}' is not on ${source}`);
    if (isAncestor(newest, dstTip)) misuse(`--pick: '${token}' is already on ${destination}`);
    if (ends.length === 1) {
      singles.set(newest, token);
      shas.add(newest);
      continue;
    }
    if (!isAncestor(ends[0] ?? "", newest)) {
      misuse(`--pick: '${token}' is not a range: the first commit is not an ancestor of the second`);
    }
    const range = gitCheck(null, ["rev-list", `${ends[0]}..${newest}`, `^${dstTip}`]);
    if (!range.ok) throw new Error(`git rev-list failed for --pick '${token}'`);
    for (const sha of range.out.split("\n").filter((l) => l !== "")) shas.add(sha);
  }
  return { shas, singles };
}

// Copy the chosen source commits onto the destination, in source history order.
// The source is left alone; with push, the destination is fast-forwarded.
async function pickPromotion(source: Channel, destination: Channel, sourceTip: string, destinationTip: string, tokens: string[], push: boolean): Promise<void> {
  const { shas, singles } = namedCommits(tokens, sourceTip, destinationTip, source, destination);
  const pairing = pairCommits(null, sourceTip, destinationTip);

  const held = pairing.dropped.filter((c) => shas.has(c.sha));
  const named = held.find((c) => singles.has(c.sha));
  if (named !== undefined) {
    misuse(`--pick: '${singles.get(named.sha)}' is already on ${destination}, as ${(named.counterpartSha ?? "").slice(0, 12)}`);
  }
  const blocked = pairing.refused.filter((c) => shas.has(c.sha) && c.reason !== "duplicate-change-id");
  // Only what is picked can repeat a Change-Id.
  const picked = new Set(shas);
  for (const c of [...held, ...blocked]) picked.delete(c.sha);
  const problems = refusals([...blocked, ...duplicateChangeIds(null, destinationTip, sourceTip, picked)], destination);
  if (problems.length > 0) {
    logError(`cannot pick from ${source} to ${destination}; nothing was changed.\n${problems.join("\n")}`);
    process.exit(EXIT_API_FAILURE);
  }

  const order = gitCheck(null, ["rev-list", "--reverse", "--topo-order", `${destinationTip}..${sourceTip}`]);
  if (!order.ok) throw new Error("git rev-list failed for the source commits");
  const commits = order.out.split("\n").filter((sha) => picked.has(sha));
  if (commits.length === 0) misuse(`--pick: nothing to promote; ${destination} already holds what was named`);
  const subject = (sha: string): string => gitCheck(null, ["log", "-1", "--no-show-signature", "--format=%s", sha]).out.trim();

  const trial = await replayCommits({ repo: null, baseRef: destinationTip, commits, citeSource: true });
  const emptied = new Set(trial.ok ? trial.emptied : []);
  const info = (sha: string): { sha: string; subject: string } => ({ sha, subject: subject(sha) });
  const plan: PromotionPlan = {
    mode: "pick",
    source,
    destination,
    sourceBranch: channelBranch(source),
    destinationBranch: channelBranch(destination),
    sourceTip,
    destinationTip,
    commits: commits.filter((sha) => !emptied.has(sha)).map(info),
    dropped: [...held, ...commits.filter((sha) => emptied.has(sha)).map((sha) => ({ ...info(sha), reason: "no-change" as const }))],
    trial,
  };
  for (const line of renderPlan(plan)) {
    if (!(push && line.startsWith("Push with:"))) logInfo(line);
  }
  if (!trial.ok) {
    logError(`${commitLabel(info(trial.conflictSha))} does not apply to ${destination}; nothing was changed.`);
    process.exit(EXIT_API_FAILURE);
  }
  const updates = refUpdates(plan);
  if (updates.length === 0) {
    logInfo(`Nothing to push: ${destination} already has these changes.`);
    return;
  }
  if (!push) return;

  const pushed = pushRefUpdates(null, "origin", updates);
  if (!pushed.ok) {
    logError(`push refused; no channel was changed.\n${pushed.message}`);
    process.exit(EXIT_API_FAILURE);
  }
  logInfo(`Promoted: ${plan.commits.length} picked commit(s) are on ${destination}, now at ${trial.tip.slice(0, 12)}.`);
  logInfo("Users on the destination channel get the change via devenv-update.");
}

const useFix = (source: Channel, destination: Channel): string =>
  `To repair this with guidance, run in a terminal: devenv-channel-promote ${source} ${destination} --fix`;

// The two sides' commits paired, unless something in them cannot be promoted or
// rewritten however the content is settled.
function pairOrStop(source: Channel, destination: Channel, sourceTip: string, destinationTip: string): Pairing {
  const pairing = pairCommits(null, sourceTip, destinationTip);
  const problems = refusals(pairing.refused, destination);
  const tags = tagsOrphanedByRewrite(null, sourceTip, destinationTip);
  if (tags.length > 0) {
    problems.push(`rewriting ${source} would orphan these tags: ${tags.join(", ")}`);
  }
  if (problems.length > 0) {
    logError(
      `cannot reconcile ${source} with ${destination}; nothing was changed.\n${problems.join("\n")}\n` +
      byHand(source, destination),
    );
    process.exit(EXIT_API_FAILURE);
  }
  return pairing;
}

type Stopped = Exclude<TwoWayResult, { ok: true }>;

// Why the two builds do not allow the promotion, one line or block each.
function stopReasons(source: Channel, destination: Channel, built: Stopped, dropped: DroppedCommit[]): string[] {
  if (built.reason === "conflict") {
    const sha = built.conflictSha;
    const subject = gitCheck(null, ["log", "-1", "--no-show-signature", "--format=%s", sha]).out.trim();
    const what = built.side === "check"
      ? `Replaying the commits only ${destination} has onto ${source} conflicts at`
      : `Replaying ${source} onto ${destination} conflicts at`;
    return [`${what} ${commitLabel({ sha, subject })}`];
  }
  return [
    `Replaying ${source} onto ${destination} and ${destination} onto ${source} gives different files: ${built.files.join(", ")}`,
    ...differingPairs(null, dropped).map(
      (p) => `paired, but not the same patch: ${commitLabel(p.source)} and ${commitLabel(p.destination)} (on ${destination})`,
    ),
    `What ${source}'s side has compared with what would ship:`,
    buildDifference(null, built.tip, built.checkTip),
  ];
}

function quitRepair(backup: string | null): never {
  logInfo(`Quit: nothing was changed on origin.${backup === null ? "" : ` The backup branch ${backup} can be deleted.`}`);
  process.exit(0);
}

// Repair a promotion that would stop, by rewriting the source only. What cannot
// be repaired stops here the same way it stops a promotion, before anything is
// asked.
async function fixPromotion(source: Channel, destination: Channel, sourceTip: string, destinationTip: string): Promise<void> {
  const nothing = (): void => logInfo(`Nothing to repair: ${source} can be promoted to ${destination} as it is.`);
  if (gitCheck(null, ["merge-base", "--is-ancestor", destinationTip, sourceTip]).ok) {
    stopOnRepeats(source, destination, sourceTip, destinationTip);
    nothing();
    return;
  }
  const pairing = pairOrStop(source, destination, sourceTip, destinationTip);
  const built = await buildBothWays(null, sourceTip, destinationTip, pairing);
  if (built.ok) {
    nothing();
    return;
  }
  const branch = channelBranch(source);
  const reasons = stopReasons(source, destination, built, pairing.dropped);
  logInfo(`${source} cannot be promoted to ${destination}: ${reasons[0]}`);
  logInfo(`--fix rewrites ${branch} onto ${channelBranch(destination)}. ${channelBranch(destination)} is not changed.`);
  logInfo("If you quit, any conflicts you have resolved are lost.");
  if (!(await confirm({ message: "Repair it?", fallback: false, initialValue: false }))) quitRepair(null);

  const backup = `backup/${source}-${sourceTip.slice(0, 12)}`;
  if (!ensureBackupBranch(null, backup, sourceTip)) {
    logError(`the branch ${backup} exists and is on another commit; rename or delete it, then run --fix again.`);
    process.exit(EXIT_API_FAILURE);
  }
  logInfo(`Backup: ${backup} (local branch)`);

  let result = built;
  let remaining = reasons.slice(1);
  if (built.reason === "conflict" && built.side === "result") {
    const rebuilt = await buildBothWays(null, sourceTip, destinationTip, pairing, settleConflict);
    if (rebuilt.ok) {
      await pushRepair({ source, destination, sourceTip, destinationTip, newTip: rebuilt.tip, backup, verified: true });
      return;
    }
    // Still conflicting while being applied: the user gave up.
    if (rebuilt.reason === "conflict" && rebuilt.side === "result") quitRepair(backup);
    result = rebuilt;
    remaining = stopReasons(source, destination, rebuilt, pairing.dropped);
  }

  for (const line of remaining) logInfo(line);
  if (!("tip" in result)) quitRepair(backup);
  if (result.reason === "conflict") {
    logInfo("What would ship, compared with now:");
    logInfo(buildDifference(null, sourceTip, result.tip) || "no file changes");
  }
  const newTip = await settleFiles(source, destination, result, backup);
  await pushRepair({ source, destination, sourceTip, destinationTip, newTip, backup, verified: result.reason === "differs" });
}

// The commit the source should end at when the builds differ: what would ship,
// with the source's version or the user's edit on top when they ask for it.
async function settleFiles(source: Channel, destination: Channel, built: Extract<Stopped, { tip: string }>, backup: string): Promise<string> {
  const theirs = built.reason === "differs" ? built.checkTip : null;
  const choice = await choose<"keep" | "source" | "edit" | "quit">({
    message: `Which files should ${source} have?`,
    options: [
      { value: "keep", label: "Keep what would ship" },
      ...(theirs === null ? [] : [{ value: "source" as const, label: `Add ${source}'s version as one new commit` }]),
      { value: "edit", label: "Edit the files" },
      { value: "quit", label: "Quit" },
    ],
    fallback: "quit",
  });
  if (choice === "keep") return built.tip;
  if (choice === "source" && theirs !== null) {
    return commitTree(null, `${theirs}^{tree}`, built.tip, await repairMessage(`fix: keep ${source}'s version when reconciling with ${destination}`));
  }
  if (choice !== "edit") quitRepair(backup);

  const tree = await editFiles(null, built.tip, async (dir, problem) => {
    if (problem === undefined) {
      logInfo(`Edit the files in ${dir}; they start as what would ship.`);
      if (theirs !== null) logInfo(`To compare with ${source}'s version there: git diff ${theirs.slice(0, 12)}`);
    } else {
      logInfo(`Not accepted: ${problem}`);
    }
    return askToContinue("Continue when the files are as you want them");
  });
  if (tree === null) quitRepair(backup);
  const shipped = gitCheck(null, ["rev-parse", `${built.tip}^{tree}`]).out.trim();
  if (tree === shipped) return built.tip;
  return commitTree(null, tree, built.tip, await repairMessage(`fix: settle the files when reconciling ${source} with ${destination}`));
}

// A new commit needs a release type and a Change-Id of its own; nothing adds or
// checks them here, where hooks do not run.
async function repairMessage(suggested: string): Promise<string> {
  const valid = /^(build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test|major|minor|patch)(\([^)]+\))?!?: \S/;
  let subject: string;
  for (;;) {
    subject = (await text({ message: `First line of the new commit (Enter keeps: ${suggested})`, fallback: suggested })).trim();
    if (valid.test(subject) && subject.length <= 100) break;
    logInfo("Give a first line like 'fix: subject', of at most 100 characters.");
  }
  const id = changeIdGenerate();
  if (id === null) throw new Error("could not generate a Change-Id");
  return `${subject}\n\nDevenv-Action: nothing\nChange-Id: ${id}\n`;
}

async function askToContinue(message: string): Promise<boolean> {
  const answer = await choose<"continue" | "quit">({
    message,
    options: [
      { value: "continue", label: "Continue" },
      { value: "quit", label: "Quit" },
    ],
    fallback: "quit",
  });
  return answer === "continue";
}

async function settleConflict({ sha, dir, files, problem }: Conflict): Promise<boolean> {
  if (problem === undefined) {
    const subject = gitCheck(null, ["log", "-1", "--no-show-signature", "--format=%s", sha]).out.trim();
    logInfo(`Conflict applying ${commitLabel({ sha, subject })}, in: ${files.join(", ")}`);
    logInfo(`Resolve it in ${dir} and \`git add\` the files.`);
  } else {
    logInfo(`Not resolved yet: ${problem}`);
  }
  return askToContinue("Continue when the files are resolved");
}

interface Repair {
  source: Channel;
  destination: Channel;
  sourceTip: string;
  destinationTip: string;
  newTip: string;
  backup: string;
  /** Both ways of combining the channels were built and compared. */
  verified: boolean;
}

// Keep the result on a local branch before anything is asked: it can hold
// resolved conflicts, and the terminal can close at a question. Returns the
// branch, or the commit when the branch cannot be made.
function saveResult({ source, newTip }: Repair): string {
  const name = `repair/${source}-${newTip.slice(0, 12)}`;
  try {
    if (ensureBackupBranch(null, name, newTip)) return name;
  } catch (err) {
    logInfo(`Could not create the branch ${name}: ${errorMessage(err)}`);
  }
  return newTip;
}

const reportKept = (kept: string): void =>
  logInfo(kept.startsWith("repair/") ? `The result is kept on the local branch ${kept}.` : `The result is commit ${kept}.`);

// Show what the repair changes on the source and what the destination then
// gets, ask, and push the source alone.
async function pushRepair(repair: Repair): Promise<void> {
  const { source, destination, sourceTip, destinationTip, newTip, backup, verified } = repair;
  const branch = channelBranch(source);
  const target = channelBranch(destination);
  logInfo(`What changes on ${branch} compared with now:`);
  logInfo(buildDifference(null, sourceTip, newTip) || "no file changes");
  logInfo(`What ${target} gets on the next promotion, compared with now:`);
  logInfo(buildDifference(null, destinationTip, newTip) || "no file changes");
  if (!verified) {
    logInfo(`Not verified: the changes only ${destination} has do not apply to ${source}, so nothing was compared. Check that they are still there.`);
  }
  const kept = saveResult(repair);
  const lease = (tip: string): string => `--force-with-lease=refs/heads/${branch}:${tip}`;
  const restore = `git push ${lease(newTip)} origin ${backup}:refs/heads/${branch}`;
  // How to push a result that was not pushed, and how to undo that.
  const reportUnpushed = (): void => {
    reportKept(kept);
    logInfo(`Push it, if ${branch} has not moved:  git push ${lease(sourceTip)} origin ${kept}:refs/heads/${branch}`);
    logInfo(`Restore after that (before you promote):  ${restore}`);
    logInfo(`Keep the backup branch ${backup} while you may want either.`);
  };
  const stop = (): never => {
    reportUnpushed();
    return quitRepair(null);
  };
  // Every file counts: which of the destination's changes a file holds cannot
  // be told from commit names or patches.
  const changed = gitCheck(null, ["diff-tree", "-r", "-z", "--name-only", "--no-renames", destinationTip, newTip]);
  if (!changed.ok) throw new Error("git diff-tree failed for the destination");
  const files = changed.out.split("\0").filter((p) => p !== "");
  if (files.length > 0) {
    logInfo(`The next promotion changes these files on ${target}: ${files.join(", ")}`);
    if (!(await confirm({ message: `Is it right for ${target} to change in those files?`, fallback: false, initialValue: false }))) stop();
  }
  if (!(await confirm({ message: `Push ${branch}?`, fallback: false, initialValue: false }))) stop();

  const pushed = pushRefUpdates(null, "origin", [{ branch, oldTip: sourceTip, newTip, rewrite: true }]);
  if (!pushed.ok) {
    logError(`push refused; no channel was changed.\n${pushed.message}`);
    reportUnpushed();
    logInfo(`If ${branch} has moved, run --fix again.`);
    process.exit(EXIT_API_FAILURE);
  }
  // The result is on origin now.
  if (kept.startsWith("repair/")) gitCheck(null, ["branch", "--quiet", "-D", kept]);
  logInfo(`Repaired: ${branch} is now at ${newTip.slice(0, 12)}; update a local copy of it with git-update.`);
  logInfo(`Restore (before you promote):  ${restore}`);
  logInfo(`Next:     devenv-channel-promote ${source} ${destination} --push`);
}

function stopOnRepeats(source: Channel, destination: Channel, sourceTip: string, destinationTip: string): void {
  const repeated = duplicateChangeIds(null, destinationTip, sourceTip);
  if (repeated.length === 0) return;
  logError(`cannot promote ${source} to ${destination}; nothing was changed.\n${refusals(repeated, destination).join("\n")}`);
  process.exit(EXIT_API_FAILURE);
}

// The destination has commits the source lacks: replay the source onto it and
// show what that does. With push, rewrite the source and fast-forward the
// destination to the replayed tip; without, no ref changes.
async function reconcile(source: Channel, destination: Channel, sourceTip: string, destinationTip: string, push: boolean): Promise<void> {
  const pairing = pairOrStop(source, destination, sourceTip, destinationTip);
  const { replay, dropped } = pairing;

  const built = await buildBothWays(null, sourceTip, destinationTip, pairing);
  if (!built.ok && (built.reason === "differs" || built.side === "check")) {
    const why = stopReasons(source, destination, built, dropped);
    logError(`cannot reconcile ${source} with ${destination}; nothing was changed.\n${why.join("\n")}\n${useFix(source, destination)}`);
    process.exit(EXIT_API_FAILURE);
  }
  const trial: ReplayResult = built.ok ? built : { ok: false, conflictSha: built.conflictSha };
  const emptied = new Set(built.ok ? built.emptied : []);
  const plan: PromotionPlan = {
    mode: "reconcile",
    source,
    destination,
    sourceBranch: channelBranch(source),
    destinationBranch: channelBranch(destination),
    sourceTip,
    destinationTip,
    commits: replay.filter((c) => !emptied.has(c.sha)),
    dropped: [...dropped, ...replay.filter((c) => emptied.has(c.sha)).map((c) => ({ ...c, reason: "no-change" as const }))],
    received: pairing.destinationOnly,
    trial,
    sourceBehind: gitCheck(null, ["merge-base", "--is-ancestor", sourceTip, destinationTip]).ok,
  };
  for (const line of renderPlan(plan)) {
    if (!(push && line.startsWith("Push with:"))) logInfo(line);
  }
  if (!trial.ok) {
    logError(useFix(source, destination));
    process.exit(EXIT_API_FAILURE);
  }
  if (!push) return;

  const updates = refUpdates(plan);
  const pushed = pushRefUpdates(null, "origin", updates);
  if (!pushed.ok) {
    logError(`push refused; no channel was changed.\n${pushed.message}`);
    process.exit(EXIT_API_FAILURE);
  }
  if (!updates.some((u) => u.branch === channelBranch(destination))) {
    logInfo(`${destination} already holds everything on ${source}, so it did not move; ${source} is now at ${trial.tip.slice(0, 12)}.`);
  } else {
    logInfo(`Promoted: ${destination} holds ${source} at ${trial.tip.slice(0, 12)}.`);
    logInfo("Users on the destination channel get the change via devenv-update.");
  }
  if (updates.some((u) => u.rewrite)) {
    logInfo(`${channelBranch(source)} was rewritten: update a local copy of it with git-update.`);
  }
}

// The running devenv is its own clone of this repository, and everything here
// writes to the repository it runs in, the fetch included. Its .git is compared
// so that subfolders and linked worktrees count too.
function refuseInRunningDevenv(): void {
  const own = selfRoot(import.meta.url);
  const running = process.env["DEVENV_ROOT"] || (enclosingToolboxRoot(own, { exists: existsSync }) ?? own);
  const here = gitCheck(null, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  // Outside a repository, or with no .git at the root, there is nothing to protect.
  if (!here.ok || !existsSync(join(running, ".git"))) return;
  if (realpathSync(here.out.trim()) !== realpathSync(join(running, ".git"))) return;
  logError(`this is the running devenv (${running}); nothing was changed. Run this from a clone of it, such as one under ${join(running, "repos")}.`);
  process.exit(EXIT_MISUSE);
}

async function main(): Promise<void> {
  const { source, destination, push, pick, select, fix } = parseArgs();

  if (!isChannel(source) || !isChannel(destination)) {
    const bad = !isChannel(source) ? source : destination;
    logError(`unknown channel '${bad}' (known: ${CHANNELS.join(", ")})`);
    process.exit(EXIT_MISUSE);
  }
  if (source === destination) {
    logError(`source and destination are both '${source}' — a channel cannot advance to itself`);
    process.exit(EXIT_MISUSE);
  }
  if (source === "master") {
    logError("'master' is not a valid source: nothing is more released than master (promote beta -> master, not the reverse)");
    process.exit(EXIT_MISUSE);
  }

  if (select && !isInteractive()) misuse("--select needs a terminal; use --pick <commits> instead");
  if (fix && !isInteractive()) misuse("--fix needs a terminal: it asks before changing anything");

  refuseInRunningDevenv();

  // Fetch first: the decision must be made against the remote's current tips,
  // not stale remote-tracking refs.
  const fetch = gitCheck(null, ["fetch", "--tags", "origin"]);
  if (!fetch.ok) {
    logError("git fetch failed; cannot classify the channels' tips safely.");
    process.exit(EXIT_API_FAILURE);
  }

  const srcRef = `origin/${channelBranch(source)}`;
  const dstRef = `origin/${channelBranch(destination)}`;
  const resolve = (ref: string): string | null => {
    const r = gitCheck(null, ["rev-parse", "--verify", "--quiet", ref]);
    return r.ok ? r.out.trim() : null;
  };
  const srcTip = resolve(srcRef);
  const dstTip = resolve(dstRef);
  if (srcTip === null) {
    logError(`source channel branch '${channelBranch(source)}' does not exist on origin — create it first (see docs/Channels.md)`);
    process.exit(EXIT_API_FAILURE);
  }
  if (dstTip === null) {
    logError(`destination channel branch '${channelBranch(destination)}' does not exist on origin — create it first (see docs/Channels.md)`);
    process.exit(EXIT_API_FAILURE);
  }

  if (fix) {
    await fixPromotion(source, destination, srcTip, dstTip);
    return;
  }

  // Choosing commits comes before the fast-forward check: a diverged
  // destination is the normal case for promoting a hotfix on its own.
  if (pick.length > 0) {
    await pickPromotion(source, destination, srcTip, dstTip, pick, push);
    return;
  }
  if (select) {
    const candidates = pickCandidates(null, srcTip, dstTip);
    const release = push && destination === "master" ? " (this publishes a release)" : "";
    const chosen = candidates.length === 0 ? [] : await chooseCommits(candidates, `Commits to promote from ${source} to ${destination}${release}`, multiSelect);
    if (chosen.length === 0) {
      logInfo(candidates.length === 0 ? `${destination} already holds everything on ${source}; nothing to select.` : "Nothing selected; nothing was changed.");
      return;
    }
    await pickPromotion(source, destination, srcTip, dstTip, chosen, push);
    return;
  }

  // Fast-forward check: the source tip must descend from the destination tip.
  const ff = gitCheck(null, ["merge-base", "--is-ancestor", dstTip, srcTip]);
  if (!ff.ok) {
    await reconcile(source, destination, srcTip, dstTip, push);
    return;
  }

  if (srcTip === dstTip) {
    logInfo(`${destination} is already at ${source}'s tip (${srcTip.slice(0, 12)}); nothing to promote.`);
    return;
  }

  stopOnRepeats(source, destination, srcTip, dstTip);

  if (!push) {
    logInfo(`Planned promotion: ${destination} <- ${source}`);
    logInfo(`  ${dstRef} (${dstTip.slice(0, 12)}) advances to ${srcTip.slice(0, 12)}`);
    logInfo(`Push with: devenv-channel-promote ${source} ${destination} --push`);
    logInfo(`  (equivalently: git push origin refs/remotes/${srcRef}:refs/heads/${channelBranch(destination)})`);
    return;
  }

  // Push the validated remote tip, never a local branch ref: a fresh master
  // clone has no local channels/* branches at all, and a stale local branch
  // would silently promote the wrong sha while the checks above validated
  // the remote one.
  const pushRefspec = `refs/remotes/${srcRef}:refs/heads/${channelBranch(destination)}`;
  const pushed = gitCheck(null, ["push", "origin", pushRefspec]);
  if (!pushed.ok) {
    logError(`git push failed${pushed.out.trim() !== "" ? `: ${pushed.out.trim()}` : ""}`);
    process.exit(EXIT_API_FAILURE);
  }
  logInfo(`Promoted: ${destination} advanced to ${source}'s tip (${srcTip.slice(0, 12)}).`);
  logInfo("Users on the destination channel get the change via devenv-update.");
}

main().catch((err: unknown) => {
  logError(errorMessage(err));
  process.exit(err instanceof ReplayInterrupted ? 128 + constants.signals[err.signal] : EXIT_API_FAILURE);
});
