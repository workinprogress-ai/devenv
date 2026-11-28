#!/usr/bin/env node
// git-merge-into.ts — fast-forward a target branch to another branch
// without checking out the target.
//
// The primitive: `git fetch . <src>:<dst>` — fast-forward-only by
// construction (rejects non-FF, refuses when dst is the checked-out
// branch, and never touches the working tree). `git branch -f` is NOT
// used: it force-moves the ref with no FF check.
//
// Safety: a missing target branch is refused rather than silently created
// (the raw primitive creates it — a footgun); --create is the explicit
// opt-in.
//
// Requirements: Node >= 23.6 (native type-stripping execution).

import { gitCapture, getCurrentBranch } from "../lib/core/git.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";

function git(args: string[]): { status: number; out: string } {
  return gitCapture(null, args);
}

function usageError(msg: string): never {
  logError(msg);
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

interface Parsed {
  create: boolean;
  target: string;
  source: string | undefined;
}

function parseArgs(): Parsed {
  let create = false;
  let positionals: string[] = [];
  try {
    const cli = toolCli({
      name: "git-merge-into",
      version: SCRIPT_VERSION,
      argv: process.argv.slice(2),
      allowPositionals: true,
      options: {
        create: { type: "boolean", default: false },
      },
    });
    if (cli.common.help) {
      console.log(`Usage: git-merge-into <target> [<source>] [--create]

Fast-forward <target> to <source> without checking out <target>.
<source> defaults to the current branch.

  <target>    The branch to move. Must already exist unless --create is
              given (the raw primitive silently creates it — the tool
              refuses instead, so a typo cannot invent a branch).
  <source>    The branch to fast-forward to. Defaults to the current
              branch when omitted.
  --create    Allow <target> to be created at <source>'s commit.

Fast-forward-only by construction: a diverged or ahead target is refused
with guidance, never force-moved. The checked-out branch can never be the
target.

Examples:
  git-merge-into master              # FF master to the current branch
  git-merge-into master feature      # FF master to feature
  git-merge-into release/x feature   # any pair of branches

Options:
${usageCommonFlags({ noDevenv: true })}`);
      process.exit(0);
    }
    create = cli.values["create"] === true;
    positionals = cli.positionals;
  } catch (err) {
    logError(errorMessage(err));
    console.error("Use --help for usage information");
    process.exit(EXIT_MISUSE);
  }
  if (positionals.length === 0) usageError("missing <target>");
  if (positionals.length > 2) usageError("too many arguments — expected <target> [<source>]");
  return { create, target: positionals[0]!, source: positionals[1] };
}

const { create, target, source } = parseArgs();
const currentBranch = getCurrentBranch();
const effectiveSource = source ?? currentBranch;

if (!effectiveSource) {
  usageError("cannot determine <source>: none given and HEAD is detached or not in a git repository");
}
if (target === effectiveSource) {
  usageError(`<target> and <source> are both '${target}' — a branch cannot fast-forward to itself`);
}
if (target === currentBranch) {
  usageError(`refusing to move the checked-out branch '${target}' — check out the source and merge normally if that is the intent`);
}

const targetExists = git(["rev-parse", "--verify", "--quiet", `refs/heads/${target}`]).status === 0;
if (!targetExists && !create) {
  usageError(`target branch '${target}' does not exist — refusing to silently create it (use --create to create it at ${effectiveSource}'s commit)`);
}
const sourceExists = git(["rev-parse", "--verify", "--quiet", `refs/heads/${effectiveSource}`]).status === 0;
if (!sourceExists) {
  usageError(`source branch '${effectiveSource}' does not exist`);
}

// Fast-forward-only by construction of the primitive.
const r = git(["fetch", ".", `${effectiveSource}:${target}`]);
if (r.status !== 0) {
  process.stderr.write(r.out);
  if (r.out.includes("[rejected]") || r.out.toLowerCase().includes("non-fast-forward")) {
    process.stderr.write(
      `\n'${target}' has commits that '${effectiveSource}' lacks — this tool never force-moves a branch.\n` +
        `To integrate: check out '${target}' and merge or rebase '${effectiveSource}' for real.\n`,
    );
  }
  process.exit(r.status === 0 ? 1 : r.status);
}
const shortSha = git(["rev-parse", "--short", effectiveSource]).out.trim();
console.log(`${target} fast-forwarded to ${effectiveSource} (${shortSha}) — no checkout needed`);
