#!/usr/bin/env node
// git-update.ts - Fetch tags and pull the current branch when it is strictly
//                 behind its upstream. When the remote history was rewritten
//                 (a fork sync), reset to it when the clone has nothing
//                 unique, or replay local commits with rebase when it has.
//                 Takes no arguments.
// Version: 1.1.0
// Requirements: Node >= 23.6 (native type-stripping execution)

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LockBusyError, realSetFs, writeToolboxSync } from "../lib/domain/guard-lock.ts";
import { resolveToolboxLockRoot } from "../lib/domain/guard-lock-set.ts";
import { selfRoot } from "../lib/core/self-root.ts";
import { refreshTierSnapshot } from "../lib/domain/tier-snapshot-refresh.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { readLineStdin } from "../lib/core/stdin-line.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { gitCheck } from "../lib/core/git.ts";
import { logError } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { rewriteDetectState } from "../lib/core/git.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";

assertNodeFloor();

interface Run {
  status: number;
  out: string;
}

// A step that changes the working tree runs with the toolbox's read-only trees open when this repository is the
// toolbox; the trees are closed again as soon as the step ends. Fetches and reads need no unlock.
const TREE_CHANGING = new Set(["pull", "reset", "rebase", "stash"]);
const lockRoot = resolveToolboxLockRoot(process.env, selfRoot(fileURLToPath(import.meta.url)), realSetFs);

function git(args: string[], input?: string): Run {
  const step = (): Run => {
    const r = gitCheck(null, args, input);
    return { status: r.ok ? 0 : 1, out: r.out };
  };
  if (!TREE_CHANGING.has(args[0] ?? "")) return step();
  const top = gitCheck(null, ["rev-parse", "--show-toplevel"]);
  // A writer that cannot get the lock in time is a failed step, not a crash: a stash push must still reach its pop.
  try {
    return writeToolboxSync(lockRoot, top.ok ? top.out.trim() : undefined, step);
  } catch (e) {
    if (!(e instanceof LockBusyError)) throw e;
    // Printed here, since most callers show only the failure line and not the step's output.
    console.error(`${errorMessage(e)} (git ${args.join(" ")} was not run; if a stash was pushed, recover it with: git stash pop)`);
    return { status: 1, out: "" };
  }
}

function fail(...lines: string[]): never {
  for (const l of lines) console.error(l);
  process.exit(1);
}

const SCRIPT_VERSION = "1.1.0";

const USAGE_TEXT = `Usage: git-update
Fetch tags and pull the current branch when it is strictly behind its upstream.
When the remote history was rewritten (a fork sync), reset to it when the clone
has nothing unique, or replay local commits with rebase when it has.
Takes no arguments.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}`;

function usage(): never {
  console.log(USAGE_TEXT);
  process.exit(0);
}

try {
  const cli = toolCli({
    name: "git-update",
    version: SCRIPT_VERSION,
    argv: process.argv.slice(2),
    noDryRun: true,
    allowPositionals: false,
  });
  if (cli.common.help) usage();
} catch (err) {
  // Bash-parity refusal: the full usage block with a non-zero exit (the
  // helper-args suite pins both 'Usage' in the output and status != 0).
  logError(errorMessage(err));
  console.error(USAGE_TEXT);
  process.exit(EXIT_MISUSE);
}

// A pull can change a repo's manifest or this workspace's descriptor layers, both of which the
// command guard's tier snapshot is built from; refresh it however the run ends (a no-op when
// nothing changed).
process.on("exit", refreshTierSnapshot);

if (git(["rev-parse", "--is-inside-work-tree"]).status !== 0) {
  fail("Error: This is not a Git repository. Please navigate to a valid Git repo and try again.");
}

if (git(["fetch", "--tags"]).status !== 0) {
  fail("Error: git fetch failed; cannot safely classify a rewritten remote.");
}

// Determine the current branch
const currentBranch = git(["rev-parse", "--abbrev-ref", "HEAD"]).out.trim();
console.log(`On branch '${currentBranch}'.`);

// Check if the current branch has an upstream branch set
const upstreamName = git(["rev-parse", "--abbrev-ref", "@{u}"]);
if (upstreamName.status !== 0) {
  fail(
    `Error: No upstream branch is set for '${currentBranch}'.`,
    `Please set the upstream branch (e.g., 'git branch --set-upstream-to=origin/${currentBranch}') or switch branches.`,
  );
}

// Determine the commit differences between local and upstream
const localSha = git(["rev-parse", "@"]).out.trim();
const remoteSha = git(["rev-parse", "@{u}"]).out.trim();
const baseSha = git(["merge-base", "@", "@{u}"]).out.trim();
// Every action below targets the same ref the classification used: the
// branch's own upstream (rewriteDetectState derives it from the branch).
const upstreamRef = remoteSha;
const upstreamShort = upstreamName.out.trim();

if (localSha === remoteSha) {
  console.log("Your branch is up to date with the remote.");
  process.exit(0);
} else if (localSha === baseSha) {
  console.log("Your branch is behind the remote. Ready to pull.");
} else if (remoteSha === baseSha) {
  console.log("Your branch is ahead of the remote.");
  console.log("Please push your local commits before pulling new changes.");
  process.exit(1);
} else {
  // Diverged. A rewritten remote (fork sync) makes this the normal case;
  // classify it before asking for manual intervention.
  const state = rewriteDetectState(".", currentBranch);
  if (state.verdict === "none") {
    console.log("Warning: Your branch and the remote have diverged.");
    console.log("Manual intervention is required.");
    console.log("Suggestion: run 'git pull --rebase' or manually merge your changes.");
    process.exit(1);
  }
  const pastTip = state.pastTip;
  // Uncommitted changes first: a reset would destroy them, and a rebase
  // refuses them anyway. Same refusal the update check makes.
  if (git(["status", "--porcelain"]).out.trim() !== "") {
    console.log(`The remote history of branch '${currentBranch}' was rewritten.`);
    console.log("Uncommitted changes detected. Commit or discard them first, then re-run git-update.");
    process.exit(1);
  }
  if (state.verdict === "clean") {
    console.log(`The remote history of branch '${currentBranch}' was rewritten; this clone has no unique commits.`);
    console.log(`Resetting to the rewritten ${upstreamShort}...`);
    const reset = git(["reset", "--hard", upstreamRef]);
    if (reset.status !== 0) {
      fail(
        "Error: reset failed. Recovery: re-run git-update,",
        `or 'git reset --hard ${upstreamShort}' manually.`,
      );
    }
    // The parent env cannot be mutated from a child process — emit the scan
    // base as a parseable line for the consumers (provision devenv-update,
    // check-update-devenv-repo.sh): GIT_UPDATE_SCAN_BASE=<sha>.
    console.log(`Reset to ${upstreamShort} complete.`);
    console.log(`GIT_UPDATE_SCAN_BASE=${pastTip}`);
    process.exit(0);
  }
  // diverged: unique local commits exist. A rebase replays them on the
  // rewritten history; refuse when the local side has merge commits
  // (a plain rebase would linearize that structure).
  const merges = git(["log", "--merges", "--format=%H", `${pastTip}..HEAD`]).out.trim();
  if (merges !== "") {
    console.log(`The remote history of branch '${currentBranch}' was rewritten, and local history`);
    console.log("contains merge commit(s), which a rebase would not preserve.");
    console.log("Manual intervention is required: rebase onto " + upstreamShort + " yourself");
    console.log("(consider --rebase-merges) or reset if the local work is disposable.");
    process.exit(1);
  }
  console.log(`The remote history of branch '${currentBranch}' was rewritten; replaying local commits on it...`);
  // --onto transplants exactly PAST_TIP..HEAD (the local work): a plain
  // rebase against the upstream would replay merge-base..HEAD, which on a
  // second rewrite resurrects upstream commits the rewrite discarded.
  const rebase = git(["rebase", "--onto", upstreamRef, pastTip]);
  if (rebase.status !== 0) {
    // Only abort when a rebase is actually in progress (a pre-rebase
    // failure would otherwise print "No rebase in progress" noise).
    const inMerge = gitCheck(null, ["rev-parse", "--git-path", "rebase-merge"]);
    const inApply = gitCheck(null, ["rev-parse", "--git-path", "rebase-apply"]);
    const mergePath = inMerge.out.trim();
    const applyPath = inApply.out.trim();
    const inProgress =
      (mergePath !== "" && existsGitPath(mergePath)) || (applyPath !== "" && existsGitPath(applyPath));
    if (inProgress) {
      git(["rebase", "--abort"]);
      console.log(`Rebase onto the rewritten ${upstreamShort} conflicted; the rebase was aborted.`);
      console.log("Your branch is unchanged. Resolve manually:");
      console.log(`  git rebase --onto ${upstreamShort} ${pastTip}   (resolve conflicts as they appear)`);
      console.log(`  or discard local commits: git reset --hard ${upstreamShort}`);
    } else {
      console.error(`Rebase onto the rewritten ${upstreamShort} failed to start; nothing changed.`);
    }
    process.exit(1);
  }
  console.log(`Replayed local commits on the rewritten ${upstreamShort}.`);
  console.log(`GIT_UPDATE_SCAN_BASE=${pastTip}`);
  process.exit(0);
}

function existsGitPath(p: string): boolean {
  return existsSync(p);
}

// Check for uncommitted changes
if (git(["status", "--porcelain"]).out.trim() !== "") {
  console.log("Uncommitted changes detected.");
  console.log("Please choose an option:");
  console.log("  1) Stash changes, pull updates, then reapply the stash");
  console.log("  2) Discard all local changes and pull updates (WARNING: This cannot be undone)");
  console.log("  3) Abort the update");
  console.error("Enter your choice (1/2/3): ");
  const choice = readLineStdin() ?? "";

  if (choice === "1") {
    console.log("Stashing changes...");
    const stash = git(["stash", "push", "-u"]);
    if (stash.status !== 0) {
      console.error(stash.out);
      process.exit(stash.status);
    }
    // Pull failure does not skip the reapply: bash flagged the failure and
    // still restored the stash before exiting 1.
    console.log("Pulling updates...");
    const pull = git(["pull"]);
    let pullFailed = false;
    if (pull.status !== 0) {
      console.error("Error: 'git pull' failed. Please check the error messages above.");
      pullFailed = true;
    }
    console.log("Reapplying stashed changes...");
    const pop = git(["stash", "pop"]);
    if (pop.status !== 0) {
      if (pop.out.trim() !== "") console.error(pop.out.trimEnd());
      console.error("Warning: Failed to automatically reapply stashed changes.");
      console.error("You may need to resolve conflicts manually.");
      process.exit(1);
    }
    if (pullFailed) {
      console.error("Update failed. Please resolve the issues and try again.");
      process.exit(1);
    }
  } else if (choice === "2") {
    console.log("Discarding local changes...");
    const discard = git(["reset", "--hard"]);
    if (discard.status !== 0) {
      console.error(discard.out);
      process.exit(discard.status);
    }
    console.log("Pulling updates...");
    const pull = git(["pull"]);
    if (pull.status !== 0) {
      console.error("Error: 'git pull' failed. Please check the error messages above.");
      console.error("Update failed. Please resolve the issues and try again.");
      process.exit(1);
    }
  } else if (choice === "3") {
    console.log("Aborting update.");
    process.exit(0);
  } else {
    console.log("Invalid option. Aborting update.");
    process.exit(1);
  }
} else {
  // Perform the pull operation
  console.log("Pulling updates...");
  const pull = git(["pull"]);
  if (pull.status !== 0) {
    console.error("Error: 'git pull' failed. Please check the error messages above.");
    console.error("Update failed. Please resolve the issues and try again.");
    process.exit(1);
  }
}

console.log("Repository update complete.");
