#!/usr/bin/env node
// repo-commit.ts - The single sanctioned commit wrapper.
// Version: 2.0.0
//
// Contract:
//   - The commit is made from the EXISTING index only, with the message given on argv or via
//     --file. Who approved it is settled before the call; the tool asks nothing.
//   - --edit opens the user's configured git editor on the message instead: the save is then the
//     approval, and an emptied message means no commit.
//   - The message is checked before git runs (the repo's commitlint rules, AI attribution, the
//     number and length of bullets), and the commit hooks always run. No option skips either.
//   - --push pushes the branch afterwards under its own name. Never by force, never a protected
//     branch, and what forbids it is found out before anything is committed.
//   - --wip delegates to git-wip (stage-all, hooks bypassed, WIP: prefix, push, refs/wip/last);
//     WIP commit shape lives in git-wip alone.
//   - This tool never stages (except via the --wip delegation) and never tests.
//
// Only /devenv-commit may invoke this tool, /devenv-delegate at the commit points of its plan, and /devenv-open-pr its --push (governance rule; not technically enforceable).
// Requirements: Node >= 23.6 (native type-stripping execution)

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scopedTempDir } from "../lib/core/temp-dir.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { attributionRejection, findAttribution } from "../lib/core/attribution-patterns.ts";
import { outgoing, planPush, pushBranch, rewriteNeedsForce, type PushPlan } from "../lib/core/branch-push.ts";
import { formatIdentity, identityProblems, notOnProtected, rangeIdentityProblems, userIdentity, wrongAuthor } from "../lib/core/commit-identity.ts";
import { changeIdGetTrailer } from "../lib/core/change-id.ts";
import { bulletProblems } from "../lib/core/commit-format.ts";
import { gitCapture, gitCheck, gitInherit, getDefaultBranch } from "../lib/core/git.ts";
import { toolCli } from "../lib/core/cli.ts";
import { editorIsNoninteractive, vscodeRemoteCli } from "../lib/core/editor.ts";
import { siblingInvocation } from "../lib/core/sibling.ts";
import { EXIT_CONFLICT, EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { markSanctionedCommit } from "../lib/core/sanctioned-commit.ts";

assertNodeFloor();
// Its git calls run the commit hooks; the AI-host commit gate lets a sanctioned wrapper's commits through.
markSanctionedCommit();


function die(...lines: string[]): never {
  for (const l of lines) console.error(`repo-commit: ${l}`);
  process.exit(EXIT_GENERAL_ERROR);
}

// Usage errors (bad flags, flag combinations, missing operands) are misuse.
function dieUsage(...lines: string[]): never {
  for (const l of lines) console.error(`repo-commit: ${l}`);
  process.exit(EXIT_MISUSE);
}

function git(args: string[], opts: { cwd?: string } = {}): { status: number; out: string } {
  // gitCapture merges stdout+stderr: hook failures (the commit gates) write
  // to stderr, so an out.trim() built from stdout alone reports an empty
  // diagnostic.
  return gitCapture(opts.cwd ?? null, args);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

// Editor-gated git spawns (amend/commit/fold/reword) stay on raw spawnSync
// with a named reason: each injects GIT_EDITOR/GIT_SEQUENCE_EDITOR env and
// needs editor-shaped stdio (full inherit, so hook output streams live and
// terminal editors keep the TTY) — a shape the shared runners deliberately do
// not model. Everything else in this file routes through
// gitCapture/gitCheck.

// --- The fold-window boundary: master-reachability, not remote-ref presence.
// This workflow's PR branches are rebased and force-pushed routinely, so a
// pushed-but-unlanded commit stays foldable; master (local branch or its
// remote-tracking ref) and tags are the permanent record. One helper serves
// both fold lanes (--amend HEAD check, --fix target check) and the picker's
// eligibility filter, so the boundary cannot drift between them.
function foldWindowClosed(shaOrRef: string): boolean {
  const resolved = gitCheck(null, ["rev-parse", "--verify", `${shaOrRef}^{commit}`]);
  // An unresolvable ref cannot be proven foldable: fail closed.
  if (!resolved.ok) return true;
  const sha = resolved.out.trim();
  if (sha === "") return true;
  const tagged = git(["tag", "--contains", sha]).out.trim() !== "";
  if (tagged) return true;
  // The default branch is whatever origin/HEAD names; without that pointer the
  // conventional names are probed so a `main` repo is not judged by `master`.
  const known = getDefaultBranch();
  const names = known !== null ? [known] : ["main", "master"];
  const remoteName = names.find((n) => git(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${n}`]).status === 0);
  if (remoteName !== undefined) {
    // The permanent record is the remote-tracking default branch: a commit it
    // reaches has landed, one it does not reach is unlanded even if a local
    // branch (or a pushed feature branch) contains it. The local branch ref is
    // skipped here deliberately — HEAD sitting on the default branch is always
    // trivially "contained" by it, which would refuse every amend on a
    // default-branch checkout.
    return git(["merge-base", "--is-ancestor", sha, `refs/remotes/origin/${remoteName}`]).status === 0;
  }
  // No remote-tracking default branch (local-only repo): the local one is the
  // record. When no default branch resolves at all, landing cannot be judged:
  // fail closed.
  const localName = names.find((n) => git(["rev-parse", "--verify", "--quiet", `refs/heads/${n}`]).status === 0);
  return localName === undefined
    || git(["merge-base", "--is-ancestor", sha, `refs/heads/${localName}`]).status === 0;
}

/** A comment character no line of the given texts starts with: `#` unless a
 * line already does. `--cleanup=strip` drops every line starting with git's
 * comment character, so a body line such as `#42 fixes the thing` would be
 * silently eaten; the banner and git's own template use the chosen character. */
function pickCommentChar(...texts: string[]): string {
  const starts = new Set<string>();
  for (const t of texts) for (const line of t.split("\n")) if (line !== "") starts.add(line[0] ?? "");
  const pick = ["#", ";", "@", "!", "%", "|", "~", "^", "`"].find((c) => !starts.has(c));
  if (pick === undefined) die("cannot choose a comment character: every candidate starts a line of the message");
  return pick;
}

function usage(): void {
  console.log(`Usage: repo-commit "<commit message>" [--edit] [--push]
       repo-commit --file <message-file> [--edit] [--push] [--dry-run]
       repo-commit --push [--dry-run]
       repo-commit --amend [--file <message-file>] [--edit] [--push] [--dry-run]
       repo-commit --reword <ref> (--file <message-file> | --edit) [--push] [--dry-run]
       repo-commit --fix [<ref>] [--push] [--dry-run]
       repo-commit --wip ["<wip message words...>"] [--file <message-file>] [--staged-only]
       repo-commit --fold-window

Commits the staged changes with the given message. The message is checked before git
runs, and the commit hooks run as always.

  --file <path>   Read the message from a file (verbatim; use it for more than a
                  title instead of a long argument).
  --edit          Open the configured git editor on the message. Saving it is the
                  approval; an emptied message cancels.
  --push          Push the branch after the commit, and set its upstream on the
                  first push. Alone, with nothing staged, it pushes the commits
                  that are there. Names every commit it publishes, and refuses
                  unpushed WIP commits. If the push fails, the commit stays.
  --amend         Fold the staged changes into HEAD and keep its message, or replace
                  the message with --file. With nothing staged only the message
                  changes. Refused once master has HEAD.
  --reword <ref>  Change an earlier commit's message only: preflight -> backup branch
                  -> reword -> verify -> report. <ref> may be HEAD when nothing is
                  staged.
  --fix [<ref>]   Fold the staged changes into an earlier commit: preflight -> backup
                  branch -> fixup commit -> autosquash rebase -> verify -> report.
                  Bare --fix on a TTY opens the eligible-target picker.
  --dry-run       Check and print what would happen, change nothing. For a normal commit it
                  checks the message, the identity and the push; nothing need be staged.
                  With --push it names the commits that are there and would go along.
  --fold-window   Read-only report: the branch's foldable commits (not landed in
                  master) newest-first with the files each touched, plus a cross-check
                  of staged/working changes that overlap a foldable commit's files.
  --wip           WIP snapshot: delegates to git-wip (stages everything unless
                  --staged-only, hooks bypassed, "WIP: " prefix added by git-wip,
                  pushes, records refs/wip/last).

Refuses:
  - an empty index (nothing staged)
  - a message that breaks the repo's commitlint rules, credits an AI, has more than 5
    bullets or a bullet longer than 100 characters. What the user saves in the editor is
    not held to the bullet limits
  - a message identical to HEAD's, unless --edit is given
  - --push on a protected branch (the default branch, master, main, develop, trunk,
    release/*, channels/*), or when it would need force: after rewriting a commit that
    is already on the remote, or when the remote has commits the branch lacks
  - a commit under any identity but the one in the user's global git config, whether the other
    one comes from the repo's config or the environment; and --push of commits whose author or
    committer is nobody, such as t@t. --amend and --fix put the user's identity in place of
    such an author, unless the commit is already on the remote
  - --edit without a terminal, except in a VS Code tab: git config core.editor exactly
    "code --wait", a VS Code session attached (VSCODE_IPC_HOOK_CLI) and the real
    remote-cli under ~/.vscode-server/bin. An editor from the environment is no proof
    of a human
  - --edit with a non-interactive editor (true, :, echo, cat, exit), also behind a
    wrapper or a shell. Such a value in GIT_EDITOR or core.editor counts as unset, and
    the next source is tried

git's output is never captured: the hooks stream live, so a long gate is visible.

Never stages (except via --wip), never runs tests, never skips hooks.
Only /devenv-commit may invoke this tool, /devenv-delegate at the commit points of its
plan, and /devenv-open-pr its --push.`);
}

let editor = "";
// The one human gate accepted without a terminal: a VS Code tab. The user's own
// git config must name exactly this editor, a VS Code session must be attached,
// and the tab is opened through the real remote-cli found by absolute path
// under ~/.vscode-server — never through PATH, where a planted `code` could
// stand in for a human. Environment-supplied editors play no part.
const GUI_EDITOR_CONFIG = "code --wait";

function refuseWithoutTerminal(reason: string): never {
  dieUsage(
    "--edit: refusing to open an editor without a terminal: stdin and stdout must both be a TTY — the save is the approval",
    `the no-terminal VS Code gate is not available: ${reason}`,
    "run it from an interactive terminal, or without --edit (an env-supplied GIT_EDITOR/EDITOR/VISUAL is not accepted as proof of a human)",
  );
}

function resolveGuiEditorWithoutTty(): void {
  const configured = git(["config", "--get", "core.editor"]).out.trim().split(/\s+/).join(" ");
  if (configured !== GUI_EDITOR_CONFIG) {
    refuseWithoutTerminal(`git config core.editor must be exactly "${GUI_EDITOR_CONFIG}"`);
  }
  if ((process.env.VSCODE_IPC_HOOK_CLI ?? "") === "") {
    refuseWithoutTerminal("no VS Code session is attached (VSCODE_IPC_HOOK_CLI is unset)");
  }
  const cli = vscodeRemoteCli();
  if (cli === null) {
    refuseWithoutTerminal("no VS Code remote-cli was found under ~/.vscode-server/bin");
  }
  if (spawnSync(cli, ["--version"], { stdio: "ignore", timeout: 10_000 }).status !== 0) {
    refuseWithoutTerminal(`the VS Code remote-cli at ${cli} does not launch`);
  }
  editor = `'${cli.replace(/'/g, `'\\''`)}' --wait`;
  console.log("repo-commit: no terminal — the VS Code tab is the human gate: close it to commit the message, or empty the message and save to cancel.");
}

/** Resolve the interactive editor once (shared by the normal and amend
 * lanes): non-interactive values are treated as UNSET — automation hosts
 * inject no-op editors; the user's own config must outrank them. */
function resolveEditor(): void {
  // An env-supplied editor is no proof of a human: only a terminal on both
  // stdin and stdout is — or, without one, the single GUI gate below. The
  // deny-list further down stays as an additional layer on the terminal path.
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    resolveGuiEditorWithoutTty();
    return;
  }
  const candidates: string[] = [
    process.env.GIT_EDITOR ?? "",
    git(["config", "--get", "core.editor"]).out.trim(),
    // The session tab before the bare PATH probe: on hosts where the `code`
    // shim cannot launch, this is the only VS Code-shaped candidate that
    // works — and a visible tab beats a terminal TUI. `nano` is LAST: the
    // env-provided editor wrappers (VISUAL/EDITOR) are deliberate machine
    // configuration and must never be skipped for the hardcoded fallback.
    remoteCliCandidate(),
    commandExists("code") ? "code --wait" : "",
    process.env.VISUAL ?? "",
    process.env.EDITOR ?? "",
    commandExists("nano") ? "nano" : "",
  ];
  for (const candidate of candidates) {
    if (candidate === "") continue;
    if (!editorIsNoninteractive(candidate) && vscodeCliLaunches(candidate)) {
      editor = candidate;
      break;
    }
  }
  if (editor === "") {
    die("refusing non-interactive editor — with --edit the save is the approval");
  }
}

// --- Staged-stat echo: the save/abort decision sees content size, not just
// the message. +A −B from the staged numstat (binary files excluded).
function stagedStat(): string {
  const r = git(["diff", "--cached", "--numstat"]);
  let add = 0;
  let del = 0;
  let files = 0;
  for (const line of r.out.split("\n")) {
    if (line === "") continue;
    const [a, d] = line.split("\t");
    if (a === "-" || d === "-") continue; // binary
    add += Number.parseInt(a ?? "0", 10) || 0;
    del += Number.parseInt(d ?? "0", 10) || 0;
    files += 1;
  }
  return `${files} file${files === 1 ? "" : "s"}, +${add} −${del}`;
}

// --- Argument parsing: message via argv or --file; --wip delegates to git-wip;
// --amend rewrites HEAD not yet landed in master under the editor gate.
// The fold window closes when origin/master reaches the commit, or a tag
// names it — the remote-tracking master is the permanent record (local
// master governs only in repos without one).
// Remote-only branch membership (pushed feature branches, routine in this
// rebase-and-force-push workflow) keeps the commit foldable.
let msgfileArg = "";
let wipLane = false;
let amendLane = false;
let fixLane = false;
let foldWindowLane = false;
let rewordLane = false;
let fixRef = "";
let rewordRef = "";
let dryRun = false;
let editFlag = false;
let pushFlag = false;
const wipArgs: string[] = [];
const rest: string[] = [];

// One strict parse (toolCli): unknown options are refused by design — there
// is no -m and no way to skip a check — and exit as misuse. --fix/--reword take their
// optional ref as the first positional; --wip takes message words; a message
// that looks like an option is only reachable after `--`.
try {
  const cli = toolCli({
    name: "repo-commit",
    version: "2.0.0",
    argv: process.argv.slice(2),
    options: {
      file: { type: "string" },
      wip: { type: "boolean", default: false },
      amend: { type: "boolean", default: false },
      fix: { type: "boolean", default: false },
      "fold-window": { type: "boolean", default: false },
      reword: { type: "boolean", default: false },
      "staged-only": { type: "boolean", default: false },
      edit: { type: "boolean", default: false },
      push: { type: "boolean", default: false },
    },
  });
  if (cli.common.help) {
    usage();
    process.exit(0);
  }
  if (typeof cli.values["file"] === "string") {
    if (cli.values["file"] === "") dieUsage("--file requires a path argument");
    msgfileArg = cli.values["file"];
  }
  wipLane = cli.values["wip"] === true;
  amendLane = cli.values["amend"] === true;
  fixLane = cli.values["fix"] === true;
  foldWindowLane = cli.values["fold-window"] === true;
  rewordLane = cli.values["reword"] === true;
  dryRun = cli.common.dryRun; // context validated below (order-free)
  editFlag = cli.values["edit"] === true;
  pushFlag = cli.values["push"] === true;
  const positionals = [...cli.positionals];
  if (cli.values["staged-only"] === true) {
    if (!wipLane) dieUsage("options are refused by design ('--staged-only' outside --wip)");
    wipArgs.push("--staged-only");
  }
  if (fixLane) fixRef = positionals.shift() ?? "";
  else if (rewordLane) rewordRef = positionals.shift() ?? "";
  if (wipLane) wipArgs.push("--", ...positionals);
  else rest.push(...positionals);
} catch (err) {
  const unknown = /Unknown option '([^']+)'/.exec(errorMessage(err));
  if (unknown !== null) console.error(`repo-commit: options are refused by design ('${unknown[1] ?? ""}'); the message is an argument or --file, and no check can be skipped`);
  else console.error(`repo-commit: ${errorMessage(err)}`);
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

// --- Lane-flag validation: exclusivity + --dry-run context, checked after
// the full argv is parsed (order-free) and before ANY lane runs (a late
// guard after the wip/amend lanes would be dead code — those lanes exit
// first, silently swallowing the other flag).
{
  if (dryRun && (wipLane || foldWindowLane)) {
    dieUsage("--dry-run applies to a normal commit, --amend, --fix and --reword");
  }
  const lanes = [wipLane, amendLane, fixLane, foldWindowLane, rewordLane].filter(Boolean).length;
  if (lanes > 1) dieUsage("--wip, --amend, --fix, --fold-window, and --reword are mutually exclusive");
  if (rewordLane && rewordRef === "") dieUsage("--reword requires a target ref (--reword <commit-ish>)");
  if (foldWindowLane && (msgfileArg !== "" || rest.length > 0 || dryRun)) {
    dieUsage("--fold-window takes no message, no --file, and no --dry-run (read-only report)");
  }
  if (fixLane && (msgfileArg !== "" || rest.length > 0)) {
    dieUsage("--fix takes no message (its fixup! subject is machine-written and consumed by the fold)");
  }
  if ((amendLane || rewordLane) && rest.length > 0) {
    dieUsage(`${amendLane ? "--amend" : "--reword"} takes its new message with --file`);
  }
  if (rewordLane && !dryRun && msgfileArg === "" && !editFlag) {
    dieUsage("--reword needs the new message: --file <message-file>, or --edit to write it in the editor");
  }
  if (lanes === 0) {
    if (msgfileArg !== "" && rest.length > 0) dieUsage("--file and a positional message are mutually exclusive");
    if (rest.length > 1) dieUsage("exactly one argument (the message) or --file is required");
    if (msgfileArg === "" && rest.length === 0 && !pushFlag) {
      console.error("Usage: repo-commit \"<commit message>\"");
      dieUsage("a commit message is required as the only argument (or pass --file <message-file>)");
    }
  }
  if (editFlag && (wipLane || fixLane || foldWindowLane)) {
    dieUsage("--edit applies to a normal commit, --amend and --reword");
  }
  if (pushFlag && (wipLane || foldWindowLane)) {
    dieUsage(wipLane ? "--wip already pushes; leave --push out" : "--fold-window is a read-only report and takes no --push");
  }
}

// --- Scratchpad refusal: repo-commit is blocked while a scratchpad is active in
// this repo — sandbox commits belong on the scratch branch via `repo-scratchpad
// commit`, and the WIP lane would push. Standalone implementation (this tool has
// no lib deps beyond core): same sentinel text as the scratchpad_refuse contract
// in scratchpad.bash, exit EXIT_CONFLICT.
if (git(["rev-parse", "--is-inside-work-tree"]).status === 0) {
  if (git(["show-ref", "--verify", "--quiet", "refs/scratchpad/state"]).status === 0) {
    const spBranch = git(["for-each-ref", "--format=%(refname:short)", "refs/heads/scratchpad/"])
      .out.split("\n")
      .find((l) => l !== "");
    console.error(`Error: repo-commit is blocked while a scratchpad is active (${spBranch ?? "scratchpad branch"}).`);
    console.error("Salvage: repo-scratchpad promote <sha> · or leave the mode: repo-scratchpad exit");
    process.exit(EXIT_CONFLICT);
  }
}

// --- Every commit made here is the user's, under the identity of their global git config.
if (!foldWindowLane && !wipLane) {
  const problems = identityProblems();
  if (problems.length > 0) die(...problems, "nothing was changed");
}

// --- Everything that forbids the push is refused here, before any lane changes something.
const pushPlan: PushPlan | null = pushFlag ? plannedPush() : null;

function plannedPush(): PushPlan {
  const check = planPush();
  if (!check.ok) die(`--push: ${check.reason[0] ?? ""}`, ...check.reason.slice(1), "nothing was changed");
  // The commit an amend or a fix puts right is not held against it: the check runs again before the push.
  if (!amendLane && !fixLane) refuseWrongIdentities(check.plan, "nothing was changed");
  // An amend or a rewording can be what gives a snapshot its real message.
  const renamed = amendLane ? "HEAD" : rewordLane ? rewordRef : "";
  refuseSnapshots(check.plan, "nothing was changed", renamed === "" ? "" : git(["rev-parse", "--verify", "--quiet", `${renamed}^{commit}`]).out.trim());
  return check.plan;
}

/** Refuse to publish an unpushed WIP snapshot together with real commits. */
function refuseSnapshots(plan: PushPlan, state: string, except = ""): void {
  const wip = outgoing(plan).filter((c) => c.sha !== except && /^WIP:/i.test(c.subject));
  if (wip.length > 0) die("--push refused: these commits are WIP snapshots and would be published too:", ...wip.map((c) => `${c.sha.slice(0, 9)} ${c.subject}`), "git-unwip takes them back; the user decides", state);
}

/** Name what the push publishes, so that an earlier commit does not go along unseen. */
function listOutgoing(plan: PushPlan, heading: string): void {
  const commits = outgoing(plan);
  if (commits.length === 0) return;
  console.log(`repo-commit: ${heading}`);
  for (const c of commits) console.log(`  ${c.sha.slice(0, 9)} ${c.subject}`);
}

/** Refuse to publish commits under an identity that is not a person's. */
function refuseWrongIdentities(plan: PushPlan, state: string): void {
  const problems = rangeIdentityProblems(null, ["HEAD", ...notOnProtected(null, plan.remote)]);
  if (problems.length > 0) die("--push refused:", ...problems, state);
}

/**
 * The user's identity to put in place of the author of `sha`, when that one is nobody's; null
 * when the author stays. A commit that is already on a remote is the user's to correct.
 */
function authorCorrection(sha: string): string | null {
  const wrong = wrongAuthor(null, sha);
  const user = userIdentity(null);
  if (wrong === null || user === null) return null;
  if (git(["branch", "-r", "--contains", sha]).out.trim() !== "") {
    die(
      `the author ${formatIdentity(wrong)} is not a person's identity, and the commit is already on the remote`,
      ...rangeIdentityProblems(null, [sha, `^${sha}^@`]).slice(2),
      "nothing was changed",
    );
  }
  console.log(`repo-commit: the author ${formatIdentity(wrong)} is not a person's identity — putting ${formatIdentity(user)} in its place`);
  return formatIdentity(user);
}

/** Refuse `--push` when the lane is about to rewrite a commit the remote branch already has. */
function refuseForcePush(sha: string): void {
  if (pushPlan === null) return;
  const reason = rewriteNeedsForce(pushPlan, sha);
  if (reason !== null) die(`--push: ${reason[0] ?? ""}`, ...reason.slice(1), "nothing was changed");
}

/** The end of every successful lane: push when asked, and say plainly what is where. */
function finish(): never {
  if (pushPlan === null) process.exit(0);
  refuseWrongIdentities(pushPlan, "nothing was pushed; the local commits stay as they are");
  refuseSnapshots(pushPlan, "nothing was pushed; the local commits stay as they are");
  const target = `${pushPlan.remote}/${pushPlan.branch}`;
  listOutgoing(pushPlan, `pushing to ${target}:`);
  if (!pushBranch(pushPlan)) {
    die(`the push to ${target} failed (git's output is above)`, "the commits stay on the local branch; push them later with: repo-commit --push");
  }
  console.log(`repo-commit: pushed to ${target}.`);
  process.exit(0);
}

/** The message of --file, or a refusal. */
function readMessageFile(): string {
  if (!existsSync(msgfileArg)) die(`message file not found: ${msgfileArg}`);
  const text = readFileSync(msgfileArg, "utf8");
  if (text.trim() === "") die(`message file is empty: ${msgfileArg}`);
  return text;
}

/** Every check a message passes before git runs; the first failure ends the tool. */
function validateMessage(message: string): void {
  validateAttribution(message);
  const problems = bulletProblems(message);
  if (problems.length > 0) {
    die("commit message rejected:", ...problems, "keep what a reader of the history must know; reasons and details belong in the PR");
  }
  validateWithCommitlint(message);
}

/** A new message for an existing commit keeps that commit's Change-Id unless it carries its own. */
function keepChangeId(message: string, old: string): string {
  const id = changeIdGetTrailer(old, "Change-Id");
  if (id === "" || changeIdGetTrailer(message, "Change-Id") !== "") return message;
  // git takes trailing comment lines for no part of the message and would put the trailer above them.
  const r = gitCheck(null, ["-c", `core.commentChar=${pickCommentChar(message)}`, "interpret-trailers", "--trailer", `Change-Id: ${id}`], message.endsWith("\n") ? message : `${message}\n`);
  return r.ok ? r.out : die(`cannot carry over the Change-Id: ${r.err.trim()}`);
}


// --- Fold-window report: read-only map of the branch's foldable commits.
if (foldWindowLane) {
  const log = git(["log", "--format=%h%x09%H%x09%s", "--name-only", "-n", "50"]).out.split("\n");
  // Parse the interleaved format: header line, then file lines, then blank.
  type Entry = { short: string; full: string; subject: string; files: string[] };
  const entries: Entry[] = [];
  let current: Entry | undefined;
  for (const line of log) {
    if (line === "") continue; // separator between entries; next header rebinds
    const [short, full, subject] = line.split("\t");
    if (short !== undefined && full !== undefined && subject !== undefined) {
      current = { short, full, subject, files: [] };
      entries.push(current);
    } else if (current !== undefined && line.trim() !== "") {
      current.files.push(line);
    }
  }
  const foldable = entries.filter((e) => !foldWindowClosed(e.full));
  if (foldable.length === 0) {
    console.log("repo-commit: fold window is empty — every commit on this branch has landed in master (or is tagged)");
    process.exit(0);
  }
  console.log(`repo-commit: fold window (${foldable.length} foldable commit(s), newest first):`);
  for (const e of foldable) {
    console.log(`  ${e.short} ${e.subject}`);
    for (const f of e.files) console.log(`      ${f}`);
  }
  // Overlap cross-check: staged/working changes that touch a foldable commit's
  // files — purely presentational; the commit skill's interview decides folds.
  // Staged + unstaged + untracked paths, statuses stripped (XY + space).
  const working = new Set(
    git(["status", "--porcelain"]).out.split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => l.replace(/^..\s+/, "").replace(/^"|"$/g, "").trim()),
  );
  const overlaps = foldable.filter((e) => e.files.some((f) => working.has(f)));
  if (overlaps.length > 0) {
    console.log("repo-commit: staged/working changes overlap foldable commit(s):");
    for (const e of overlaps) {
      const hit = e.files.filter((f) => working.has(f)).join(", ");
      console.log(`  fold candidate: ${e.short} ${e.subject} — ${hit}`);
    }
  } else {
    console.log("repo-commit: no staged/working overlap with the fold window");
  }
  process.exit(0);
}

// --- Push only: no message, no lane, nothing staged.
if (pushFlag && !amendLane && !fixLane && !rewordLane && rest.length === 0 && msgfileArg === "") {
  if (dryRun) {
    if (outgoing(pushPlan!).length === 0) console.log("repo-commit: dry-run: there is nothing to push");
    else listOutgoing(pushPlan!, `dry-run: --push would publish to ${pushPlan!.remote}/${pushPlan!.branch}:`);
    process.exit(0);
  }
  if (editFlag) dieUsage("--push alone makes no commit, so there is nothing to --edit");
  if (git(["diff", "--cached", "--quiet"]).status !== 0) {
    dieUsage("there are staged changes: give a message to commit them, or unstage them to push only what is committed");
  }
  finish();
}

// --- WIP lane: delegate to git-wip; WIP commit shape lives there alone.
if (wipLane) {
  if (msgfileArg !== "") wipArgs.unshift("--file", msgfileArg);
  const wip = siblingInvocation("git-wip", wipArgs);
  const r = spawnSync(wip.command, wip.args, { stdio: "inherit" });
  process.exit(r.status ?? EXIT_GENERAL_ERROR);
}

// --- Amend lane: rewrite HEAD not yet landed in master. It keeps HEAD's message, takes a new
// one from --file, or opens either in the editor with --edit; hooks run. Refuses fail-closed when
// master already reached HEAD — amending landed history must never happen
// silently (remediation: --fix for an earlier commit, or a plain fix commit).
// A commit reachable from a remote branch but NOT from master stays foldable:
// pushed-but-unlanded is the normal state of PR branches here.
if (amendLane) {
  // An empty index is allowed when the message changes: git replaces the message and leaves the
  // tree alone. That is the route for changing HEAD's message on a clean tree.
  const hasStaged = git(["diff", "--cached", "--quiet"]).status !== 0;
  if (foldWindowClosed("HEAD")) {
    die(
      "HEAD is already landed in master (or named by a tag) — its fold window is closed",
      "remediation: use --fix <ref> for an earlier commit, or land a plain fix commit",
    );
  }
  const newAuthor = authorCorrection("HEAD");
  if (!hasStaged && msgfileArg === "" && !editFlag && !dryRun && newAuthor === null) {
    die("nothing is staged and no new message is given — --amend has nothing to change", "stage the changes, or give the new message with --file or --edit");
  }
  refuseForcePush("HEAD");
  const headMsg = git(["log", "-1", "--format=%B"]).out;
  if (headMsg.trim() === "") die("HEAD has no message to preload — refusing to amend blindly");
  let amendMessage = headMsg;
  if (msgfileArg !== "") {
    amendMessage = keepChangeId(readMessageFile(), headMsg);
    validateMessage(amendMessage);
  } else if (!editFlag) {
    // The message stays as it is, but not when it credits an AI: that is what a new one is for.
    validateAttribution(headMsg);
  }
  if (dryRun) {
    console.log(`repo-commit: --amend dry-run`);
    console.log(hasStaged
      ? `  would fold staged content into HEAD`
      : `  message-only rewrite (index clean); no content changes`);
    console.log(`  message:  ${msgfileArg !== "" ? "replaced from --file" : "kept"}${editFlag ? ", opened in the editor first" : ""}`);
    console.log(`  staged: ${stagedStat()}`);
    process.exit(0);
  }
  if (editFlag) resolveEditor();
  const headSha = git(["log", "-1", "--format=%h %s"]).out.trim();
  console.log(`repo-commit: staged: ${stagedStat()}${hasStaged ? "" : "  (index clean: this amend rewrites HEAD's message only)"}`);
  const amendTmp = scopedTempDir("repo-commit-msg-");
  const amendMsgfile = join(amendTmp.path, "message");
  const body = amendMessage.endsWith("\n") ? amendMessage : `${amendMessage}\n`;
  let amendArgs: string[];
  if (editFlag) {
    console.log(`repo-commit: opening editor: ${editor}  (amend: save & close to fold staged content into HEAD; empty/abort cancels)`);
    // Leading comment lines make the re-edit unmistakable in the editor; git's
    // --cleanup=strip removes every comment line before the message is used.
    const ac = pickCommentChar(amendMessage);
    const amendBanner = [
      `${ac} EDIT of a previous commit — this is NOT a new commit.`,
      `${ac} Re-editing: ${headSha}`,
      `${ac} Save & close to fold the staged content into it; empty the message to cancel.`,
      "",
    ].join("\n");
    writeFileSync(amendMsgfile, `${amendBanner}${body}`);
    amendArgs = ["-c", `core.commentChar=${ac}`, "commit", "--cleanup=strip", "--amend", "--edit", "-F", amendMsgfile];
  } else {
    // whitespace: with no editor there are no comment lines, so a line starting with # is text.
    // The comment character is for the hooks, which add a trailer below the last line of text.
    writeFileSync(amendMsgfile, body);
    amendArgs = ["-c", `core.commentChar=${pickCommentChar(amendMessage)}`, "commit", "--cleanup=whitespace", "--amend", "--no-edit", "-F", amendMsgfile];
  }
  if (newAuthor !== null) amendArgs.push(`--author=${newAuthor}`);
  const amend = spawnSync("git", amendArgs, {
    stdio: "inherit",
    env: editFlag ? { ...process.env, GIT_EDITOR: editor } : process.env,
  });
  amendTmp.cleanup();
  if (amend.status !== 0) {
    die(`amend did not complete (${editFlag ? "editor session aborted, or " : ""}a commit hook or git refused it; the output is above) — index left untouched`);
  }
  const amendLog = git(["log", "-1", "--format=%h %s"]).out.trim();
  console.log(`repo-commit: amended. ${amendLog}`);
  finish();
}

// --- Fix lane: fold staged content into an EARLIER commit as one operation,
// batteries included, editorless by design (the fixup message is machine-
// written and consumed by the fold; consent is the explicit invocation plus
// the preflight refusals, the backup branch, and hooks — which run).
// Sequence: preflight -> backup branch -> fixup commit -> autosquash rebase
// -> verify -> report. Any surprise auto-aborts to a git-status-describable
// state with the work preserved as an ordinary commit.
if (fixLane) {
  if (git(["diff", "--cached", "--quiet"]).status === 0) {
    die("nothing is staged — --fix folds staged content into an earlier commit; stage first");
  }
  // Resolve the target: explicit ref, or the interactive picker over
  // eligible commits (ancestors of HEAD whose fold window is still open).
  let target = fixRef;
  if (target === "") {
    const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
    if (!interactive) {
      die("--fix without a ref needs a TTY for the target picker — pass a ref (--fix <commit-ish>)");
    }
    let select: <T>(opts: { message: string; fallback: T; options: { value: T; label: string; hint?: string }[] }) => Promise<T>;
    try {
      ({ select } = await import("../lib/ui/prompts.ts"));
    } catch {
      die("the interactive picker is unavailable (@clack/prompts not resolvable) — pass a ref (--fix <commit-ish>)");
    }
    const head = git(["rev-parse", "HEAD"]).out.trim();
    // eligible: local-only ancestors of HEAD (per-commit --contains check)
    // eligible: ancestors of HEAD with an open fold window (not reachable
    // from master, not named by a tag — per-commit check)
    const log = git(["log", "--format=%H%x09%h%x09%s", "-n", "50"]).out.split("\n").filter((l) => l !== "");
    const eligible: { value: string; label: string; hint?: string }[] = [];
    for (const line of log) {
      const [full, short, subject] = line.split("\t");
      if (full === undefined || short === undefined || subject === undefined) continue;
      if (foldWindowClosed(full)) continue; // landed: not foldable
      if (full === head) continue; // HEAD routes to --amend
      eligible.push({ value: full, label: `${short} ${subject}` });
    }
    if (eligible.length === 0) {
      die("no eligible targets: every ancestor has landed in master or is HEAD (use --amend for HEAD)");
    }
    target = await select({
      message: "Fold staged content into which commit?",
      fallback: "",
      options: eligible,
    });
    if (target === "") die("no target selected — aborting");
  }
  // Resolve + preflight the target ref.
  const resolved = git(["rev-parse", "--verify", `${target}^{commit}`]);
  if (resolved.status !== 0) die(`cannot resolve '${target}' as a commit`);
  const targetSha = resolved.out.trim();
  const isAncestor = git(["merge-base", "--is-ancestor", targetSha, "HEAD"]).status === 0;
  if (!isAncestor) die(`'${target}' is not an ancestor of HEAD — you can only fold into your own stack`);
  if (targetSha === git(["rev-parse", "HEAD"]).out.trim()) {
    die("target is HEAD — use --amend instead");
  }
  // Root-commit refusal precedes the fold-window check: the structural reason
  // (no parent to autosquash onto) is the truer one for a landed root commit.
  const hasParent = git(["rev-parse", "--verify", "--quiet", `${targetSha}^`]).status === 0;
  if (!hasParent) {
    die(
      `target '${target}' is the root commit — folding into it would rewrite the entire history start`,
      "remediation: land a plain fix commit instead",
    );
  }
  if (foldWindowClosed(targetSha)) {
    die(
      `'${target}' is already landed in master (or named by a tag) — its fold window is closed`,
      "remediation: land a plain fix commit instead",
    );
  }
  // A plain autosquash rebase linearizes merge commits silently, so a range
  // containing one is refused (an unreadable range is refused too).
  const merges = gitCheck(null, ["rev-list", "--merges", `${targetSha}..HEAD`]);
  if (!merges.ok) die(`cannot inspect ${targetSha.slice(0, 8)}..HEAD for merge commits: ${merges.err.trim()}`);
  if (merges.out.trim() !== "") {
    die(
      `the range ${targetSha.slice(0, 8)}..HEAD contains merge commit(s) — a fold would flatten them`,
      "remediation: land a plain fix commit instead, or fold by hand with git rebase --rebase-merges",
    );
  }
  // The fold is `rebase --autosquash` over the whole range: any other pending
  // fixup!/squash!/amend! commit there would be folded too, so only a range
  // whose sole autosquash commit is the one created below is accepted.
  const pendingFix = pendingAutosquashSubjects(`${targetSha}~1..HEAD`);
  if (pendingFix.length > 0) {
    die(
      `the range ${targetSha.slice(0, 8)}..HEAD already holds ${pendingFix.length} pending autosquash commit(s) (first: ${pendingFix[0]}) — a fold would squash them too`,
      "remediation: fold or drop those commits first (git rebase -i --autosquash), then re-run --fix",
    );
  }
  refuseForcePush(targetSha);
  const newAuthor = authorCorrection(targetSha);
  const targetSubject = git(["log", "-1", "--format=%s", targetSha]).out.trim();
  const oldHead = git(["rev-parse", "HEAD"]).out.trim();
  const oldHeadShort = git(["rev-parse", "--short", oldHead]).out.trim();

  if (dryRun) {
    const rehashed = git(["rev-list", "--count", `${targetSha}..HEAD`]).out.trim();
    console.log(`repo-commit: --fix dry-run`);
    console.log(`  target:   ${targetSha.slice(0, 8)} ${targetSubject}`);
    console.log(`  staged:   ${stagedStat()}`);
    console.log(`  rehash:   ${rehashed} commit(s) after the target would be rewritten`);
    console.log(`  backup:   backup/pre-fixup-${oldHeadShort} would be created`);
    process.exit(0);
  }

  // Backup branch: the recovery point, reported with a one-line recipe.
  // Force-create: a same-named branch can only come from a previous attempt
  // at this same HEAD (the name encodes it) — a stale backup must not block
  // the retry, and overwriting re-points it at the identical commit.
  const backup = `backup/pre-fixup-${oldHeadShort}`;
  const bk = git(["branch", "-f", backup, oldHead]);
  if (bk.status !== 0) die(`failed to create backup branch ${backup}: ${bk.out.trim()}`);
  console.log(`repo-commit: backup branch ${backup} (recovery: git reset --soft ${backup})`);

  // Fixup commit: machine message, hooks run (the commitlint ignores entry
  // exists precisely so this passes). Hook output must stream live: git
  // forwards it to stderr, and a slow gate (the full test suite) would
  // otherwise look like a hang behind a captured, silent spawn.
  const fixup = gitInherit(null, ["commit", "--fixup=" + targetSha]);
  if (!fixup.ok) {
    die("fixup commit failed (hook output above)", `recovery: the backup branch ${backup} holds the old stack`);
  }

  // The fold must reproduce the fixup commit's tree exactly: record it first.
  const fixupTree = gitCheck(null, ["rev-parse", "HEAD^{tree}"]);
  if (!fixupTree.ok) die(`cannot read the fixup commit's tree: ${fixupTree.err.trim()}`, `recovery: the backup branch ${backup} holds the old stack`);

  // Autosquash fold: GIT_SEQUENCE_EDITOR=: runs the todo-list editor as a
  // no-op — the standard non-interactive autosquash. --autostash preserves
  // unstaged work (built to be reversible).
  // A corrected author needs one step more, right after the fixup. It changes neither content nor
  // message, which both passed the hooks before, so like the rebase's own steps it runs none.
  const seqTemp = scopedTempDir("repo-commit-fix-");
  let sequenceEditor = ":";
  if (newAuthor !== null) {
    const step = `exec git commit --amend --no-edit --no-verify --author=${shellQuote(newAuthor)}`;
    const seqEditor = join(seqTemp.path, "seq.mjs");
    writeFileSync(seqEditor, [
      'import { readFileSync, writeFileSync } from "node:fs";',
      "const file = process.argv[2];",
      'const lines = readFileSync(file, "utf8").split("\\n");',
      "const at = lines.findIndex((l) => /^(?:fixup|f) /.test(l));",
      "if (at === -1) process.exit(1);",
      `lines.splice(at + 1, 0, ${JSON.stringify(step)});`,
      'writeFileSync(file, lines.join("\\n"));',
      "",
    ].join("\n"));
    sequenceEditor = `${shellQuote(process.execPath)} ${shellQuote(seqEditor)}`;
  }
  const fold = spawnSync(
    "git",
    // updateRefs=false: a user-level rebase.updateRefs=true would otherwise
    // drag the backup branch (which names the old tip) onto the new stack.
    ["-c", "rebase.updateRefs=false", "rebase", "--autosquash", "--autostash", "-i", `${targetSha}~1`],
    { encoding: "utf8", env: { ...process.env, GIT_SEQUENCE_EDITOR: sequenceEditor } },
  );
  seqTemp.cleanup();
  const foldDiagnostics = `${fold.stdout ?? ""}${fold.stderr ?? ""}`.trim();
  if (fold.status !== 0) {
    // Fail to a describable state: abort the rebase (the fixup commit
    // survives at HEAD — the work is an ordinary commit, nothing lost).
    if (foldDiagnostics !== "") console.error(foldDiagnostics);
    const aborted = gitCheck(null, ["rebase", "--abort"]);
    const fixupAtHead = git(["log", "-1", "--format=%s"]).out.trim().startsWith("fixup!");
    if (!aborted.ok) {
      die(
        `autosquash rebase failed AND the abort failed (${aborted.err.trim()}) — the repository may be mid-rebase`,
        `inspect with git status; recover: git rebase --abort, then git reset --soft ${oldHead}`,
      );
    }
    die(
      `autosquash rebase failed (conflict) — rebase aborted${fixupAtHead ? "; the fixup commit is preserved at HEAD" : ""}`,
      `resolve manually or recover (the staged fix stays staged): git reset --soft ${oldHead}`,
    );
  }

  // Verify + report. The fixup! grep is scoped to the rewritten range —
  // an unscoped scan would flag pre-existing fixup! subjects anywhere in
  // history and "fail" after a successful fold.
  const newHead = git(["rev-parse", "HEAD"]).out.trim();
  const foldedSubject = git(["log", "--format=%s", `--grep=^fixup!`, `${targetSha}..HEAD`]).out.trim();
  const newTree = gitCheck(null, ["rev-parse", "HEAD^{tree}"]);
  if (newHead === oldHead || foldedSubject !== "" || !newTree.ok || newTree.out.trim() !== fixupTree.out.trim()) {
    if (foldDiagnostics !== "") console.error(foldDiagnostics);
    die(
      "fold verification failed (HEAD unchanged, a fixup! commit remains, or the resulting tree differs from the fixup tip's tree) — inspect manually",
      `recovery: git reset --soft ${oldHead}`,
    );
  }
  const newTarget = git(["log", "--format=%h %s", `--grep=${escapeGrep(targetSubject)}`, "-1", `${targetSha}..HEAD`]).out.trim();
  console.log(`repo-commit: folded staged content into ${newTarget || targetSubject}`);
  console.log(`  old stack: ${backup}`);
  console.log(`  note: ${remoteNote()}`);
  finish();
}

// --- Reword lane: change an earlier commit's message only. No staged content
// required (a reword changes no content). The new message comes from --file, or
// is written in the editor with --edit. Safety spine
// mirrors --fix: preflight -> backup branch -> reword -> verify -> report.
if (rewordLane) {
  // Preflight. Staged content is explicitly NOT required — a reword rewrites
  // messages only; requiring staging would fail-closed on nothing.
  const resolved = git(["rev-parse", "--verify", `${rewordRef}^{commit}`]);
  if (resolved.status !== 0) die(`cannot resolve '${rewordRef}' as a commit`);
  const targetSha = resolved.out.trim();
  const isAncestor = git(["merge-base", "--is-ancestor", targetSha, "HEAD"]).status === 0;
  if (!isAncestor) die(`'${rewordRef}' is not an ancestor of HEAD — you can only reword your own stack`);
  if (targetSha === git(["rev-parse", "HEAD"]).out.trim()) {
    // HEAD is a valid reword target when the index is clean (message-only
    // rewrite, same semantics as the clean-index amend): run the same rebase
    // lane — the machinery below handles a HEAD target identically (rebase
    // -i <HEAD~1> with the entry marked reword). With staged content, refuse:
    // folding it would breach the reword's message-only contract — --amend is
    // the deliberate-fold route.
    if (git(["diff", "--cached", "--quiet"]).status !== 0) {
      die(
        "target is HEAD and content is staged — folding staged content needs --amend (a reword is message-only)",
        "remediation: --amend with the content staged, or unstage and re-run --reword HEAD",
      );
    }
  }
  // Root-commit refusal precedes the fold-window check: the structural reason
  // (no parent to reword onto) is the truer one for a landed root commit.
  const hasParent = git(["rev-parse", "--verify", "--quiet", `${targetSha}^`]).status === 0;
  if (!hasParent) {
    die(
      `target '${rewordRef}' is the root commit — rewording it would rewrite the entire history start`,
      "remediation: rebase -i manually, or accept the history start as-is",
    );
  }
  if (foldWindowClosed(targetSha)) {
    die(
      `'${rewordRef}' is already landed in master (or named by a tag) — its fold window is closed`,
      "remediation: land a plain docs/fix commit noting the correction instead",
    );
  }
  // An interactive rebase without --rebase-merges flattens merge commits
  // silently (the tree check cannot see it), so such a range is refused.
  const rewordMerges = gitCheck(null, ["rev-list", "--merges", `${targetSha}..HEAD`]);
  if (!rewordMerges.ok) die(`cannot inspect ${targetSha.slice(0, 8)}..HEAD for merge commits: ${rewordMerges.err.trim()}`);
  if (rewordMerges.out.trim() !== "") {
    die(
      `the range ${targetSha.slice(0, 8)}..HEAD contains merge commit(s) — a reword would flatten them`,
      "remediation: reword by hand with git rebase --rebase-merges, or land a plain docs/fix commit instead",
    );
  }
  // A reword must not reorder or squash anything: a range holding an
  // autosquash-subject commit is refused outright (the rebase below also
  // disables autosquash, whatever the user's configuration says).
  const pendingReword = pendingAutosquashSubjects(`${targetSha}~1..HEAD`);
  if (pendingReword.length > 0) {
    die(
      `the range ${targetSha.slice(0, 8)}..HEAD holds ${pendingReword.length} autosquash commit(s) (first: ${pendingReword[0]}) — a reword would risk folding them`,
      "remediation: fold or drop those commits first (git rebase -i --autosquash), then re-run --reword",
    );
  }
  refuseForcePush(targetSha);
  const targetSubject = git(["log", "-1", "--format=%s", targetSha]).out.trim();
  const targetMessage = git(["log", "-1", "--format=%B", targetSha]).out.trim();
  const newText = msgfileArg === "" ? null : keepChangeId(readMessageFile(), targetMessage);
  if (newText !== null) validateMessage(newText);
  const oldHead = git(["rev-parse", "HEAD"]).out.trim();
  const oldHeadShort = git(["rev-parse", "--short", oldHead]).out.trim();

  if (dryRun) {
    const rehashed = git(["rev-list", "--count", `${targetSha}..HEAD`]).out.trim();
    console.log(`repo-commit: --reword dry-run`);
    console.log(`  target:   ${targetSha.slice(0, 8)} ${targetSubject}`);
    console.log(`  rehash:   ${rehashed} commit(s) after the target would be rewritten`);
    console.log(`  backup:   backup/pre-reword-${oldHeadShort} would be created`);
    process.exit(0);
  }

  // The editor is resolved before any mutation, so a refusal leaves no backup branch behind.
  if (editFlag) resolveEditor();

  // Force-create: same rationale as the fix lane — a same-named backup can
  // only come from a previous attempt at this same HEAD (the name encodes
  // it); a stale backup must not block the retry.
  const backup = `backup/pre-reword-${oldHeadShort}`;
  const backupPreexisting = git(["rev-parse", "--verify", "--quiet", `refs/heads/${backup}`]).status === 0;
  const bk = git(["branch", "-f", backup, oldHead]);
  if (bk.status !== 0) die(`failed to create backup branch ${backup}: ${bk.out.trim()}`);

  // The reword: one rebase whose GIT_SEQUENCE_EDITOR script flips the target's
  // todo entry from "pick" to "reword"; git then runs GIT_EDITOR on the message
  // file. That is a script which puts the new message there, the user's editor
  // (--edit; an emptied message aborts the rebase), or one after the other.
  // Todo shas vary in length (core.abbrev, repository size) and the command
  // word is a single letter under rebase.abbreviateCommands, so the entry is
  // matched as `<pick|p> <sha7><more hex> `. The edit is verified: zero or
  // several matches abort loudly instead of rewording the wrong commit. The
  // todo is rewritten in-process (no sed: portable across platforms).
  const todoSha = git(["rev-parse", "--short=7", targetSha]).out.trim();
  const seqDir = scopedTempDir("repo-commit-reword-");
  const seqEditor = join(seqDir.path, "seq.mjs");
  writeFileSync(
    seqEditor,
    [
      'import { readFileSync, writeFileSync } from "node:fs";',
      'const file = process.argv[2];',
      'const sha = process.env.REPO_COMMIT_REWORD_SHA ?? "";',
      'const re = new RegExp(`^(?:pick|p) (${sha}[0-9a-f]*) `);',
      'const lines = readFileSync(file, "utf8").split("\\n");',
      'const hits = lines.filter((l) => re.test(l));',
      'if (hits.length !== 1) {',
      '  console.error("repo-commit: reword preflight failed — target entry not found (or ambiguous) in the rebase todo");',
      '  process.exit(1);',
      '}',
      'writeFileSync(file, lines.map((l) => (re.test(l) ? l.replace(/^(?:pick|p) /, "reword ") : l)).join("\\n"));',
      "",
    ].join("\n"),
  );
  const messageEditor = join(seqDir.path, "message.sh");
  const newMessageFile = join(seqDir.path, "message");
  if (newText !== null) writeFileSync(newMessageFile, newText);
  writeFileSync(messageEditor, [
    "#!/bin/sh",
    ...(newText !== null ? [`cp ${shellQuote(newMessageFile)} "$1" || exit 1`] : []),
    ...(editFlag ? [`${editor} "$1"`] : []),
    "",
  ].join("\n"), { mode: 0o700 });
  // The message file is stripped of comment lines, so none of the message may look like one.
  const rc = pickCommentChar(targetMessage, newText ?? "");
  const reword = spawnSync(
    "git",
    // updateRefs=false: keeps the backup branch on the old tip (see the fix lane).
    ["-c", `core.commentChar=${rc}`, "-c", "rebase.updateRefs=false", "-c", "rebase.autoSquash=false", "rebase", "--autostash", "-i", `${targetSha}~1`],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        GIT_EDITOR: shellQuote(messageEditor),
        GIT_SEQUENCE_EDITOR: `${shellQuote(process.execPath)} ${shellQuote(seqEditor)}`,
        REPO_COMMIT_REWORD_SHA: todoSha,
      },
    },
  );
  seqDir.cleanup();
  if (reword.status !== 0) {
    gitCheck(null, ["rebase", "--abort"]);
    die(
      "reword rebase failed (a conflict, a commit hook, or an aborted editor; the output is above) — rebase aborted; the stack is unchanged",
      `recovery: git reset --keep ${backup}`,
    );
  }

  // Verify: after the rebase, the OLD sha is orphaned — locate the target by
  // its position in the new stack instead (parent-of-target's parent count is
  // unchanged; the target sits at the same ancestry depth). The surest check:
  // the subject AT the target's depth must differ from the old subject, and
  // the content tree must be untouched (a reword rewrites messages only).
  const depth = git(["rev-list", "--count", `${targetSha}~1..${oldHead}`]).out.trim();
  const newShas = git(["rev-list", "-n", depth, "HEAD"]).out.split("\n").filter((l) => l.trim() !== "");
  // newShas is newest-first over the rewritten range; the target is the
  // OLDEST entry in that range (depth-th from HEAD).
  const newTargetSha = newShas[newShas.length - 1] ?? "";
  const newSubject = git(["log", "-1", "--format=%s", newTargetSha]).out.trim();
  const newMessage = git(["log", "-1", "--format=%B", newTargetSha]).out.trim();
  if (newMessage === targetMessage) {
    // The message is the one the commit already has: nothing to rewrite. Put the branch
    // back exactly where it was (the rebase may have re-stamped the commits)
    // and drop the backup this run created, so the repository is unchanged.
    if (git(["rev-parse", "HEAD"]).out.trim() !== oldHead) {
      const restore = git(["reset", "--keep", oldHead]);
      if (restore.status !== 0) {
        die(`message unchanged, but restoring the branch failed: ${restore.out.trim()}`, `recovery: git reset --keep ${backup}`);
      }
    }
    if (!backupPreexisting) git(["branch", "-D", backup]);
    console.log("repo-commit: reword: the message was left unchanged — nothing to do, no commits were rewritten.");
    finish();
  }
  console.log(`repo-commit: backup branch ${backup} (recovery: git reset --keep ${backup})`);
  // Compared against the saved old tip, not the backup branch name.
  const treeDiff = git(["diff", "--stat", oldHead, "HEAD"]).out.trim();
  if (treeDiff !== "") {
    die("reword verification failed (content changed — a reword must not touch the tree)", `recovery: git reset --keep ${oldHead}`);
  }
  console.log(`repo-commit: reworded. was: ${targetSubject}`);
  console.log(`  now: ${newSubject}`);
  console.log(`  old stack: ${backup}`);
  console.log(`  note: ${remoteNote()}`);
  finish();
}

/** Subjects git's autosquash acts on (fixup!/squash!/amend!) among the commits
 * of `range`, newest first. */
function pendingAutosquashSubjects(range: string): string[] {
  return git(["log", "--format=%s", range]).out
    .split("\n")
    .filter((subject) => /^(?:fixup|squash|amend)! /.test(subject));
}

/** One-line description of the branch against its upstream after a history
 * rewrite: diverged only when it is both ahead of and behind it. */
function remoteNote(): string {
  const counts = gitCheck(null, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]);
  if (!counts.ok) return "no remote tracking";
  const [behind = 0, ahead = 0] = counts.out.trim().split(/\s+/).map(Number);
  if (ahead > 0 && behind > 0) return "branch diverged from its remote — push with --force-with-lease when ready";
  if (ahead > 0) return `branch is ahead of its remote by ${ahead} commit(s) — a plain push suffices`;
  if (behind > 0) return `branch is behind its remote by ${behind} commit(s)`;
  return "branch is in sync with its remote";
}

/** Escape ERE metacharacters for --grep (subjects may contain them).
 *
 * git log --grep matches with basic/extended regex (basic by default),
 * not fixed strings, so metacharacters in a subject would otherwise be
 * interpreted. (The report line below is the only match-sensitive consumer.)
 * For callers wanting literal matching, `git log -F --grep=<s>` is the
 * honest alternative; kept as escaping here so --grep stays consistent. */
function escapeGrep(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// --- Resolve the message.
const suggested = msgfileArg !== "" ? readMessageFile() : rest[0] ?? "";

// --- Refuse an empty index (staging stays 100% manual).
if (!dryRun && git(["diff", "--cached", "--quiet"]).status === 0) {
  die("nothing is staged — staging is manual; use git add yourself, then re-run");
}

// User-authored via --file: validated below, never rewritten (the wrap at the
// write site applies only to the tool-crafted argv message).
const wrapEligible = msgfileArg === "";

// --- Resolve the editor: VS Code first, nano fallback (user ruling).
// Non-interactive values are treated as UNSET: automation hosts inject no-op
// editors (GIT_EDITOR=:) into terminals; the user's own core.editor must outrank
// them. The gate above still refuses if EVERY source resolves non-interactive.
function commandExists(cmd: string): boolean {
  return spawnSync("sh", ["-c", `command -v ${cmd} >/dev/null 2>&1`]).status === 0;
}

// `code` can exist on PATH yet be unusable: the devcontainer shim exits 127
// ("code or code-insiders is not installed") when no VS Code remote-cli follows
// it on PATH, as in shells not spawned by a VS Code terminal. Existence is not
// launchability, so a VS Code CLI candidate must answer --version before it is
// chosen; any other editor is judged by the existing checks alone. The launcher
// is recognised by the BASENAME of the command that actually runs, looking
// through a leading `env` (and its options) and VAR=value assignments, so
// `/usr/bin/code --wait` and `env code --wait` are probed as well as the bare
// form. The probe runs the configured path itself with the assignments applied.
function vscodeCliLaunches(candidate: string): boolean {
  const words = candidate.trim().split(/\s+/).filter((w) => w !== "");
  const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/;
  const probeEnv: NodeJS.ProcessEnv = { ...process.env };
  let i = 0;
  while (i < words.length) {
    const w = words[i] ?? "";
    if (assignment.test(w)) {
      probeEnv[w.slice(0, w.indexOf("="))] = w.slice(w.indexOf("=") + 1);
      i += 1;
    } else if ((w.split("/").pop() ?? w) === "env") {
      i += 1;
      while (i < words.length && ((words[i] ?? "").startsWith("-") || assignment.test(words[i] ?? ""))) {
        const o = words[i] ?? "";
        if (assignment.test(o)) probeEnv[o.slice(0, o.indexOf("="))] = o.slice(o.indexOf("=") + 1);
        i += 1;
      }
    } else break;
  }
  const cmd = words[i] ?? "";
  const base = cmd.split("/").pop() ?? cmd;
  if (base !== "code" && base !== "code-insiders") return true;
  return spawnSync(cmd, ["--version"], { stdio: "ignore", timeout: 10_000, env: probeEnv }).status === 0;
}

// A remote-cli editor candidate for the session's own VS Code server: it
// opens a visible tab where the devcontainer's PATH `code` shim cannot
// (exit 127 there). Returned UNQUOTED on purpose: candidates are word
// strings that the shared launchability probe re-parses by basename, and a
// shell-quoted path comes back with a quote-suffixed basename (`code'`)
// that misses the code dispatch — the probe then never runs and the
// candidate ships unverified. The machine-generated path (homedir + 40-hex
// server hash) carries no spaces, so no quoting is needed. Gated on an
// attached session (VSCODE_IPC_HOOK_CLI) — the only runtime signal that a
// tab opened through this cli will reach the user's window; launchability
// itself is the shared probe's job (one --version, at candidate time).
function remoteCliCandidate(): string {
  if ((process.env.VSCODE_IPC_HOOK_CLI ?? "") === "") return "";
  const cli = vscodeRemoteCli();
  if (cli === null) return "";
  return `${cli} --wait`;
}


// True when the message the editor saved has no content once comment lines and
// whitespace are stripped — git's own condition for "Aborting commit due to
// empty commit message". git leaves the edited message in COMMIT_EDITMSG.
function savedMessageIsEmpty(commentChar: string): boolean {
  const path = git(["rev-parse", "--git-path", "COMMIT_EDITMSG"]).out.trim();
  if (path === "" || !existsSync(path)) return false;
  return readFileSync(path, "utf8")
    .split("\n")
    .every((line) => line.startsWith(commentChar) || line.trim() === "");
}

// --- Wrap the suggested BODY at 72 columns (git-standard width) so the
// crafter sees the final shape in the editor — nothing to fix after the fact.
// The header (line 0) is NEVER wrapped: a folded header is not a header — and
// wrapping it would hide an over-long subject from the commitlint check below
// (validate-then-wrap, in that order, at the call site). Comment lines
// (#-leading) and trailer-shaped lines (`Key: value` — wrapping a trailer
// breaks git's trailer parsing) pass through untouched.
export function wrapBodyAt72(message: string): string {
  const lines = message.replace(/\n+$/, "").split("\n");
  const out: string[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx] ?? "";
    if (idx === 0 || line.length <= 72 || line.startsWith("#") || line.trim() === "" || /^[A-Za-z][A-Za-z-]*: /.test(line)) {
      out.push(line);
      continue;
    }
    let rest = line;
    while (rest.length > 72) {
      let cut = rest.lastIndexOf(" ", 72);
      if (cut <= 0) cut = 72; // one unbreakable token longer than the width
      out.push(rest.slice(0, cut));
      rest = "  " + rest.slice(cut).replace(/^ +/, ""); // hanging indent
    }
    out.push(rest);
  }
  return out.join("\n");
}

// --- Validate the message against the CURRENT repo's commitlint rules BEFORE
// git runs: hook order runs pre-commit (the multi-minute test suite) before
// commit-msg (the message rules), so a hook-time rejection burns the whole
// suite on a bad message; a rejection here costs nothing. Runs only when the
// current repo has a commitlint setup (config + local install at its toplevel)
// — foreign repos without one keep working, matching the hook's own no-config
// pass-through. Runs the LOCAL install via its exact bin path (never a
// bare-PATH spawn); failures carry commitlint's own rule report so the fix is
// obvious without a rerun.
function validateWithCommitlint(message: string): void {
  const root = git(["rev-parse", "--show-toplevel"]).out.trim();
  if (root === "") return; // not in a repo (unreachable here — index was checked)
  const config = existsSync(join(root, "commitlint.config.js"));
  const bin = join(root, "node_modules", ".bin", "commitlint");
  if (!config || !existsSync(bin)) return; // no commitlint setup: nothing to enforce
  const r = spawnSync(bin, [], { encoding: "utf8", input: message, cwd: root });
  if (r.status !== 0) {
    console.error((r.stdout ?? "") + (r.stderr ?? ""));
    die("commit message rejected by commitlint (pre-git validation — fix the message above; no test time was spent)");
  }
}

// AI attribution in a message is rejected before git or the editor
// runs: every change is attributed to the human who owns it. The check applies
// to every repository (no commitlint setup needed). Nothing is modified on a
// rejection, so the caller's message (argv or --file) stays as it was.
function validateAttribution(message: string): void {
  const hits = findAttribution(message);
  if (hits.length === 0) return;
  die(...attributionRejection(hits, "commit message").split("\n"), "nothing was committed and the index is untouched; fix the message and run repo-commit again.");
}

// A message identical to HEAD's is almost never intended for a NEW commit — it is the signature
// of a stale one (the previous commit's message reused). Only the user, who sees both in the
// editor, can decide that it is meant.
const headMsg = git(["log", "-1", "--format=%B"]).out.trim();
const duplicateOfHead = suggested.trim() === headMsg && headMsg !== "";
if (duplicateOfHead && !editFlag) {
  die("the message is identical to HEAD's — a new commit needs its own", "to change HEAD instead use --amend; if the duplicate is meant, confirm it in the editor with --edit");
}
if (duplicateOfHead) {
  console.warn(`repo-commit: WARNING — the suggested message is byte-identical to HEAD's (${git(["log", "-1", "--format=%h"]).out.trim()}).`);
  console.warn("repo-commit:   if this is a re-edit, abort and use --amend (or --fix <ref>); if a true duplicate is wanted, save as-is.");
}
const headShort = git(["log", "-1", "--format=%h %s"]).out.trim();
// msgfile is a temp file for the editor session — removed afterwards.
const messageTemp = scopedTempDir("repo-commit-msg-");
const tmpDir = messageTemp.path;
const msgfile = join(tmpDir, "message");
// Order matters: wrap FIRST, then validate the FINAL composed message —
// still before git runs, so a rejection costs no test time. The header
// (line 0) is never wrapped, so it is byte-identical in raw and final form:
// a too-long subject dies at commitlint exactly as it would on the raw
// message, never laundered into a folded "legal" header. The body IS
// wrapped, so validating the raw form would wrongly reject wrap-solvable
// over-length — a 160-char bullet is legal once folded to 72 columns
// (body-max-line-length fired before the wrap could run).
const finalMessage = wrapEligible ? wrapBodyAt72(suggested) : suggested;
// The bullets are measured as they were written: the wrap only folds them.
validateMessage(finalMessage);
if (dryRun) {
  messageTemp.cleanup();
  console.log(`repo-commit: dry-run: the message passes the checks; staged now: ${stagedStat()}`);
  if (pushPlan !== null) listOutgoing(pushPlan, `--push would publish, before the new commit, to ${pushPlan.remote}/${pushPlan.branch}:`);
  if (pushPlan !== null) console.log(`  would push to ${pushPlan.remote}/${pushPlan.branch} after the commit`);
  process.exit(0);
}
if (editFlag) resolveEditor();
console.log(`repo-commit: staged: ${stagedStat()}`);
if (!editFlag) {
  writeFileSync(msgfile, `${finalMessage}\n`);
  console.log("repo-commit: the commit hooks run now and their output streams below; a repository with a full test gate takes minutes.");
  // whitespace: with no editor there are no comment lines, so a line starting with # is text.
  // The comment character is for the hooks, which add a trailer below the last line of text.
  const made = spawnSync("git", ["-c", `core.commentChar=${pickCommentChar(finalMessage)}`, "commit", "--cleanup=whitespace", "-F", msgfile], { stdio: "inherit" });
  messageTemp.cleanup();
  if (made.status !== 0) {
    die("a commit hook or git refused the commit (the output is above) — no commit exists, index untouched");
  }
  confirmCommit();
}

// Context banner: what this commit lands on, so a stale prefill is visible
// against its neighbor. Comment lines are stripped by --cleanup=strip.
const cc = pickCommentChar(finalMessage);
const contextBanner = [
  `${cc} NEW commit on top of: ${headShort}`,
  ...(duplicateOfHead
    ? [`${cc} WARNING: this message is identical to the commit above — abort or edit unless a verbatim duplicate is intended.`, ""]
    : [""]),
].join("\n");
writeFileSync(msgfile, `${contextBanner}${finalMessage}\n`);

// GIT_EDITOR must win over any config for this invocation; export explicitly.
// --edit forces the editor open on the supplied message; without it git skips
// the editor entirely — the save IS the approval. git aborts the
// commit when the editor session empties the message; that abort IS the cancel
// path. git's stdout/stderr pass through UNREDIRECTED (stdio inherit): terminal
// editors draw their UI on the TTY. The one-line notice says which editor is
// taking over the terminal.
console.log(`repo-commit: opening editor: ${editor}  (after the pre-commit hooks; save & close to commit; empty/abort cancels)`);
console.log("repo-commit: pre-commit hooks run first and their output streams below; on this repo the suite takes minutes — wait for the editor to open, do not assume a hang.");
// All three stdio streams are inherited: hook output (git forwards it to
// stderr) must reach the terminal live, and terminal editors draw their UI on
// the TTY. Nothing is captured, so the failure class is read from observed
// facts instead of stderr text: the editor runs through a thin launcher that
// records the editor's own exit status in a marker file (absent = the editor
// never ran, so the failure came before it — pre-commit and prepare-commit-msg
// run first), and the saved message tells an emptied-message cancel from a
// post-editor failure. These are independent of git's (translatable) message
// text and of the user's locale, which is left untouched for the editor, hooks
// and everything printed. The launcher runs exactly the vetted editor string
// and adds no other behavior.
const editorStatusFile = join(tmpDir, "editor-status");
const editorLauncher = join(tmpDir, "editor-launch.sh");
writeFileSync(editorLauncher, `#!/bin/sh\n${editor} "$@"\ns=$?\nprintf '%s' "$s" > '${editorStatusFile}'\nexit "$s"\n`, { mode: 0o700 });
const commit = spawnSync("git", ["-c", `core.commentChar=${cc}`, "commit", "--cleanup=strip", "--edit", "-F", msgfile], {
  stdio: "inherit",
  env: { ...process.env, GIT_EDITOR: `'${editorLauncher}'` },
});
const editorStatus = existsSync(editorStatusFile) ? readFileSync(editorStatusFile, "utf8").trim() : "";
messageTemp.cleanup();
if (commit.status !== 0) {
  // The editor's recorded exit status says it failed to launch or exited
  // non-zero.
  if (editorStatus !== "" && editorStatus !== "0") {
    die("the editor failed to launch or exited non-zero — no commit exists, index untouched");
  }
  // No marker: the editor never ran, so the failure came before it — a
  // pre-commit (or prepare-commit-msg) hook rejection, whose output streamed
  // above. Naming it prevents misreading a failed suite as an editor abort.
  if (editorStatus === "") {
    die("commit rejected by a pre-commit hook (or failed before the editor opened) — no commit exists, index untouched (the failure's output is above)");
  }
  // The editor ran and exited cleanly: an emptied message is the user
  // cancelling; anything else is a commit-msg hook rejection or a git failure.
  if (savedMessageIsEmpty(cc)) {
    die("commit did not complete (editor session aborted or git failed) — index left untouched");
  }
  // The temp message file is gone, but git leaves the edited message in its
  // COMMIT_EDITMSG file when a commit-msg hook rejects it, so what the human
  // typed is not lost: name it. The failure may also be one git raised before it
  // wrote that file, so the wording claims only what git guarantees for a hook
  // rejection and never that the file holds this particular edit.
  const kept = resolve(git(["rev-parse", "--git-path", "COMMIT_EDITMSG"]).out.trim());
  die(
    "commit rejected or failed after the editor closed (a commit-msg hook or git) — no commit exists, index untouched (the failure's output is above)",
    ...(existsSync(kept) ? [`if a commit-msg hook rejected it, git kept the text you saved at ${kept}`] : []),
  );
}

confirmCommit();

/** Say what was committed, then push when asked. */
function confirmCommit(): never {
  if (git(["diff", "--cached", "--quiet"]).status !== 0) die("commit did not complete — index left untouched");
  console.log("repo-commit: commit created.");
  console.log(`repo-commit: ${git(["log", "-1", "--format=%h %s"]).out.trim()}`);
  finish();
}
