#!/usr/bin/env node
// devenv-channel-promote.ts - Advance one release channel to another, fast-forward only.
// Version: 1.0.0
// Description: Promotes the source channel's tip onto the destination
//              channel (canary -> beta, beta -> master) as a fast-forward
//              ref update on the remote. Default prints the planned advance
//              and the push command; --push performs it (the push itself is
//              a normal fast-forward push, so the server rejects a non-ff
//              attempt independently of the local check).
//              Never touches the working tree or the checked-out branch:
//              a user on the channel updates afterwards via devenv-update.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { logError, logInfo } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { gitCheck } from "../lib/core/git.ts";
import { EXIT_API_FAILURE, EXIT_MISUSE } from "../lib/core/exit-codes.ts";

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

const USAGE_TEXT = `Usage: devenv-channel-promote <source> <destination> [--push]

Advance the destination release channel to the source channel's tip, fast-forward
only (canary -> beta, beta -> master). The destination moves; the source stays.
"master" is a valid destination but never a source — nothing is more released
than master.

Default: print the planned advance and the push command, change nothing.
--push: run the push (a normal fast-forward push; the server independently
rejects non-fast-forward updates). The working tree and the checked-out branch
are never touched: users on a channel update afterwards via devenv-update.

Channels: master (released), beta (channels/beta), canary (channels/canary).

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
    --push                      Perform the push (default: plan only)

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
}

function parseArgs(): Args {
  let push = false;
  let positionals: string[] = [];
  try {
    const cli = toolCli({
      name: "devenv-channel-promote",
      version: SCRIPT_VERSION,
      argv: process.argv.slice(2),
      noDryRun: true,
      options: {
        push: { type: "boolean", default: false },
      },
    });
    if (cli.common.help) usage();
    push = cli.values["push"] === true;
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
  return { source: positionals[0] ?? "", destination: positionals[1] ?? "", push };
}

function main(): void {
  const { source, destination, push } = parseArgs();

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

  // Fast-forward check: the source tip must descend from the destination tip.
  const ff = gitCheck(null, ["merge-base", "--is-ancestor", dstTip, srcTip]);
  if (!ff.ok) {
    logError(
      `not a fast-forward: ${srcRef} (${srcTip.slice(0, 12)}) does not descend from ${dstRef} (${dstTip.slice(0, 12)}).\n` +
      "The destination has commits the source lacks — a promotion would discard them.\n" +
      "Reconcile the channels by hand (cherry-pick or rebase the missing commits), then promote.",
    );
    process.exit(EXIT_API_FAILURE);
  }

  if (srcTip === dstTip) {
    logInfo(`${destination} is already at ${source}'s tip (${srcTip.slice(0, 12)}); nothing to promote.`);
    return;
  }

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

main();
