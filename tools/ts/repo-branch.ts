#!/usr/bin/env node
// repo-branch.ts - Create, switch, update and finish branches without raw git
// Version: 1.0.0
// Description: Always works from a fresh fetch, and refuses whatever could lose
//   work or change files under somebody who is working in the repo. It never
//   stashes, resets, rebases, forces, pushes or deletes a remote branch.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { existsSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { branchExistsLocal, branchExistsRemote, branchLanded, changedFiles, defaultRemoteRef, fetchOrigin, getCurrentBranch, getRepoRoot, gitCheck, operationInProgress } from "../lib/core/git.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { isProtectedBranch } from "../lib/core/protected-branch.ts";
import { canonicalRepo, listAllRecords, withAgentsLock, type WorkerRecord } from "../lib/domain/agents/records.ts";
import { agentContext, AgentRefusal, AgentUsageError, EXIT_REFUSED, liveStates, need, parsed, refuseWorkerCaller, runAgentTool, text, type AgentContext } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "repo-branch";
const FETCHES_AT_ONCE = 4;

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} status REPO... [--json]
       ${TOOL_NAME} start REPO --name NAME
       ${TOOL_NAME} switch REPO NAME
       ${TOOL_NAME} update REPO...
       ${TOOL_NAME} finish REPO... | REPO --branch NAME

For: you, and the orchestrating session.

Keep the branches of cloned repos current. REPO is the folder of a clone. Every
command fetches first; when that fails, nothing is changed.

    status      Shows the branch, uncommitted files, commits that are on no
                remote branch, and how far the branch is behind its remote and
                behind the default branch. Changes no branch and no file
    start       Creates the branch NAME from the remote's default branch and
                switches to it. It tracks nothing until its first push
    switch      Switches to an existing branch, also one that is only on the
                remote
    update      Fast-forwards the current branch to its remote
    finish      After the merge: checks that the work of the current branch is on
                the remote's default branch, also when a rebase merge rewrote it,
                switches to the default branch, fast-forwards it and deletes the
                local branch. When work is missing there, it names the commits
                and changes nothing. With --branch it does this for that branch;
                when another one is checked out, it only deletes the local NAME
                once its work has landed, and changes no file

It never stashes, resets, rebases, forces, pushes, or deletes a remote branch. It
refuses a repo with uncommitted files, with a rebase or merge in progress, or with
HEAD on no branch; one that a worker which has not ended uses for another ticket,
or for the same ticket when it changes code, is in the middle of a turn or open with
you; and the devenv workspace itself. The ticket of a branch is the number its name
starts with. finish also refuses while any worker of that ticket has not ended.
Ignored files do not count as uncommitted, and are never overwritten.

Of several repos, the ones that are not refused are done.

Options:
    --name NAME                 The new branch (start), such as 41-short-topic
    --branch NAME               The merged branch (finish)
    --json                      Print the status as JSON
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 success
    1 git failed
    2 invalid arguments
    3 at least one repo was refused, or could not be fetched

Examples:
    ${TOOL_NAME} status repos/app repos/web
    ${TOOL_NAME} start repos/app --name 41-export-csv
    ${TOOL_NAME} finish repos/app --branch 41-export-csv
`);
  process.exit(0);
}

const COMMANDS = ["status", "start", "switch", "update", "finish"] as const;

interface RepoStatus {
  repo: string;
  /** Null when HEAD is on no branch. */
  branch: string | null;
  default_branch: string | null;
  uncommitted: string[];
  in_progress: string | null;
  /** Commits of HEAD that are on no branch of the remote. */
  unpushed: number;
  /** Null when the branch is not on the remote. */
  behind_remote: number | null;
  behind_default: number | null;
  /** Tickets of workers that have not ended and use the repo. */
  workers: string[];
  /** Why the numbers may be old, or why the repo could not be read. */
  problem: string;
}

/** A git command that has to work. */
function must(repo: string, args: string[]): string {
  const r = gitCheck(repo, args);
  if (!r.ok) throw new Error(`${repo}: git ${args[0]} failed: ${r.err.trim() || r.out.trim()}`);
  return r.out.trim();
}

const count = (repo: string, ...range: string[]): number => Number(must(repo, ["rev-list", "--count", ...range]));

function resolveRepo(ctx: AgentContext, dir: string): string {
  const path = resolve(dir);
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new AgentUsageError(`${dir} is not a folder`);
  if (getRepoRoot(path) === null) throw new AgentRefusal(`${dir} is not in a git repo`);
  const repo = canonicalRepo(path);
  const workspaces = [ctx.root, process.env["DEVENV_ROOT"] ?? ""].filter((w) => w !== "").map(canonicalRepo);
  if (workspaces.includes(repo)) throw new AgentRefusal(`${dir} belongs to the devenv workspace itself (${repo}), which changes only through its own update`);
  return repo;
}

/** The remote branch that a local branch follows. A branch that was set up to track the default branch does not count as following it. */
function remoteOf(repo: string, branch: string, base: string | null): string | null {
  const upstream = gitCheck(repo, ["for-each-ref", "--format=%(upstream:short)", `refs/heads/${branch}`]).out.trim();
  if (upstream.startsWith("origin/") && (upstream !== base || upstream === `origin/${branch}`) && branchExistsRemote(repo, "origin", upstream.slice("origin/".length))) return upstream;
  return branchExistsRemote(repo, "origin", branch) ? `origin/${branch}` : null;
}

const workersIn = (ctx: AgentContext, repo: string): WorkerRecord[] => listAllRecords(ctx.agents).filter((r) => !r.ended && r.repo === repo);

function status(ctx: AgentContext, repo: string, fetchProblem: string | null): RepoStatus {
  const branch = getCurrentBranch(repo);
  const base = defaultRemoteRef(repo);
  const hasCommits = gitCheck(repo, ["rev-parse", "--verify", "--quiet", "HEAD"]).ok;
  const remote = branch === null ? null : remoteOf(repo, branch, base);
  return {
    repo,
    branch,
    default_branch: base?.slice("origin/".length) ?? null,
    uncommitted: changedFiles(repo).map((f) => f.path),
    in_progress: operationInProgress(repo),
    unpushed: hasCommits ? count(repo, "HEAD", "--not", "--remotes=origin") : 0,
    behind_remote: remote === null || !hasCommits ? null : count(repo, `HEAD..${remote}`),
    behind_default: base === null || !hasCommits ? null : count(repo, `HEAD..${base}`),
    workers: [...new Set(workersIn(ctx, repo).map((w) => w.ticket))],
    problem: fetchProblem === null ? "" : `could not fetch, so this may be old: ${fetchProblem}`,
  };
}

const plural = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

function describe(s: RepoStatus): string {
  const parts = [
    s.branch === null ? "HEAD is on no branch" : `on ${s.branch}`,
    s.in_progress === null ? "" : `${s.in_progress} in progress`,
    s.uncommitted.length === 0 ? "no uncommitted files" : `${plural(s.uncommitted.length, "uncommitted file")} (${s.uncommitted.slice(0, 5).join(", ")}${s.uncommitted.length > 5 ? ", …" : ""})`,
    s.unpushed === 0 ? "nothing unpushed" : `${plural(s.unpushed, "commit")} not pushed`,
    s.branch === null ? "" : s.behind_remote === null ? "not on the remote" : s.behind_remote === 0 ? "" : `${s.behind_remote} behind its remote`,
    s.default_branch === null ? "the remote's default branch is not known" : s.branch === s.default_branch ? "" : s.behind_default === 0 ? `up to date with ${s.default_branch}` : `${s.behind_default} behind ${s.default_branch}`,
    s.workers.length === 0 ? "" : `used by workers for ${s.workers.join(", ")}`,
  ];
  return `${s.repo}: ${parts.filter((p) => p !== "").join("; ")}${s.problem === "" ? "" : `\n  ${s.problem}`}`;
}

const ticketNumber = (branch: string): string => /^(\d+)(?:-|$)/.exec(branch)?.[1] ?? "";

type Live = ReturnType<typeof liveStates>;

/** What has to hold before any branch or file is changed. Returns the current branch. */
function mayChange(ctx: AgentContext, repo: string, live: Live, ticketBranch: string | null, sameTicketToo = false): string {
  const branch = getCurrentBranch(repo);
  const busy = operationInProgress(repo);
  if (busy !== null) throw new AgentRefusal(`${repo}: a ${busy} is in progress`);
  if (branch === null) throw new AgentRefusal(`${repo}: HEAD is on no branch`);
  const files = changedFiles(repo).map((f) => f.path);
  if (files.length > 0) throw new AgentRefusal(`${repo}: ${plural(files.length, "uncommitted file")}: ${files.slice(0, 5).join(", ")}${files.length > 5 ? ", …" : ""}`);
  const number = ticketNumber(ticketBranch ?? branch);
  const workers = workersIn(ctx, repo);
  const other = workers.find((w) => sameTicketToo || w.changesCode || number === "" || !w.ticket.endsWith(`#${number}`));
  if (other) throw new AgentRefusal(`${repo}: worker ${other.worker} uses it for ticket ${other.ticket} and has not ended`);
  // What is left are workers of this ticket that write documents. They read the code, so not in the middle of a turn.
  for (const w of workers) {
    const now = live.get(`${w.run}/${w.worker}`) ?? { state: "unknown", detail: "it has just been started" };
    if (now.state === "working" || now.state === "with-user" || now.state === "unknown") throw new AgentRefusal(`${repo}: worker ${w.worker} for ${w.ticket} ${now.state === "working" ? "is in the middle of a turn" : now.state === "with-user" ? "is open with the user" : `could not be looked at (${now.detail})`}`);
  }
  return branch;
}

function requireBase(repo: string): string {
  const base = defaultRemoteRef(repo);
  if (base === null) throw new AgentRefusal(`${repo}: the remote's default branch is not known. The user can record it with: git -C ${repo} remote set-head origin --auto`);
  return base;
}

/** Fast-forward the checked-out branch. Git refuses when that is not possible, or would overwrite an ignored file. */
const forward = (repo: string, to: string): string => must(repo, ["merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "--quiet", to]);
const switchTo = (repo: string, ...args: string[]): string => must(repo, ["switch", "--no-overwrite-ignore", "--quiet", ...args]);

function start(ctx: AgentContext, repo: string, live: Live, name: string): string {
  if (!gitCheck(repo, ["check-ref-format", "--branch", name]).ok || name.startsWith("-") || name.startsWith("@")) throw new AgentUsageError(`"${name}" is not a valid branch name`);
  const base = requireBase(repo);
  if (isProtectedBranch(name, base.slice("origin/".length))) throw new AgentRefusal(`${repo}: ${name} is the name of a protected branch`);
  const where = [branchExistsLocal(repo, name) ? "locally" : "", branchExistsRemote(repo, "origin", name) ? "on the remote" : ""].filter((w) => w !== "");
  if (where.length > 0) throw new AgentRefusal(`${repo}: branch ${name} exists already, ${where.join(" and ")}. To go on with it: ${TOOL_NAME} switch ${repo} ${name}`);
  mayChange(ctx, repo, live, name);
  switchTo(repo, "--no-track", "-c", name, base);
  return `created ${name} from ${base} (${must(repo, ["log", "-1", "--format=%h %s"])}) and switched to it`;
}

function switchBranch(ctx: AgentContext, repo: string, live: Live, name: string): string {
  const local = branchExistsLocal(repo, name);
  if (!local && !branchExistsRemote(repo, "origin", name)) throw new AgentRefusal(`${repo}: there is no branch ${name}, locally or on the remote. To create it: ${TOOL_NAME} start ${repo} --name ${name}`);
  if (getCurrentBranch(repo) !== name) {
    mayChange(ctx, repo, live, name);
    if (local) switchTo(repo, name);
    else switchTo(repo, "--track", "-c", name, `origin/${name}`);
  }
  const remote = remoteOf(repo, name, defaultRemoteRef(repo));
  const behind = remote === null ? 0 : count(repo, `HEAD..${remote}`);
  return `on ${name}${behind === 0 ? "" : `, ${behind} behind its remote; bring it up to date with: ${TOOL_NAME} update ${repo}`}`;
}

function update(ctx: AgentContext, repo: string, live: Live): string {
  const branch = mayChange(ctx, repo, live, null);
  const remote = remoteOf(repo, branch, defaultRemoteRef(repo));
  if (remote === null) throw new AgentRefusal(`${repo}: branch ${branch} is not on the remote, so there is nothing to update it from`);
  const behind = count(repo, `HEAD..${remote}`);
  if (behind === 0) return `${branch} is up to date`;
  const ahead = count(repo, `${remote}..HEAD`);
  if (ahead > 0) throw new AgentRefusal(`${repo}: ${branch} has ${plural(ahead, "commit")} that ${remote} does not have, and is ${behind} behind it, so it cannot be fast-forwarded`);
  forward(repo, remote);
  return `${branch} fast-forwarded by ${plural(behind, "commit")}`;
}

/** Delete a branch that is not checked out, once its work has landed. Touches no file, so it does not matter who works in the repo now. */
function finishOther(ctx: AgentContext, repo: string, name: string, base: string): string {
  if (isProtectedBranch(name, base.slice("origin/".length))) throw new AgentRefusal(`${repo}: ${name} is a protected branch, not the branch of a ticket`);
  if (!branchExistsLocal(repo, name)) return `there is no local branch ${name}, so nothing was to do`;
  const number = ticketNumber(name);
  const user = workersIn(ctx, repo).find((w) => number !== "" && w.ticket.endsWith(`#${number}`));
  if (user) throw new AgentRefusal(`${repo}: worker ${user.worker} uses it for ticket ${user.ticket} and has not ended`);
  const tip = must(repo, ["rev-parse", `refs/heads/${name}`]);
  requireLanded(repo, name, tip, base);
  must(repo, ["branch", "--quiet", "-D", name]);
  return `the work of ${name} is on ${base}; deleted the local ${name} (it was ${tip.slice(0, 9)}) and stayed on ${getCurrentBranch(repo) ?? "no branch"}`;
}

function requireLanded(repo: string, branch: string, tip: string, base: string): void {
  const work = branchLanded(repo, tip, base);
  if (work.landed === false) throw new AgentRefusal(`${repo}: ${plural(work.missing.length, "commit")} of ${branch} not found on ${base}, so nothing was changed:\n${work.missing.map((m) => `  ${m}`).join("\n")}`);
}

function finish(ctx: AgentContext, repo: string, name: string): string {
  const base = requireBase(repo);
  if (name !== "" && getCurrentBranch(repo) !== name) return finishOther(ctx, repo, name, base);
  const main = base.slice("origin/".length);
  const branch = mayChange(ctx, repo, new Map(), null, true);
  if (branch !== main && isProtectedBranch(branch, main)) throw new AgentRefusal(`${repo}: ${branch} is a protected branch, not the branch of a ticket`);
  const tip = must(repo, ["rev-parse", `refs/heads/${branch}`]);
  if (branch !== main) requireLanded(repo, branch, tip, base);
  // Before anything changes: a default branch with commits of its own could not be fast-forwarded afterwards.
  if (branchExistsLocal(repo, main)) {
    const own = count(repo, `${base}..refs/heads/${main}`);
    if (own > 0) throw new AgentRefusal(`${repo}: the local ${main} has ${plural(own, "commit")} that ${base} does not have, so nothing was changed`);
  }
  if (branch !== main) {
    if (branchExistsLocal(repo, main)) switchTo(repo, main);
    else switchTo(repo, "--track", "-c", main, base);
  }
  forward(repo, base);
  if (branch === main) return `${main} is up to date`;
  if (must(repo, ["rev-parse", `refs/heads/${branch}`]) !== tip) throw new AgentRefusal(`${repo}: on ${main} now, but ${branch} got new commits in the meantime and was kept`);
  must(repo, ["branch", "--quiet", "-D", branch]);
  return `the work of ${branch} is on ${base}; switched to ${main}, brought it up to date and deleted the local ${branch} (it was ${tip.slice(0, 9)})`;
}

/** Fetch the repos, a few at a time; the result holds the reason for each that failed. */
async function fetchAll(repos: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const queue = [...repos];
  await Promise.all(Array.from({ length: Math.min(FETCHES_AT_ONCE, queue.length) }, async () => {
    for (let repo = queue.shift(); repo !== undefined; repo = queue.shift()) out.set(repo, await fetchOrigin(repo));
  }));
  return out;
}

await runAgentTool(async () => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, name: TOOL_NAME, version: SCRIPT_VERSION, noDryRun: true, options: { name: { type: "string" }, branch: { type: "string" }, json: { type: "boolean", default: false } } }));
  if (cli.common.help) showUsage();
  const [given, ...rest] = cli.positionals;
  const command = COMMANDS.find((c) => c === given);
  if (command === undefined) throw new AgentUsageError(given === undefined ? `say what to do: ${COMMANDS.join(", ")}` : `"${given}" is not a command (${COMMANDS.join(", ")})`);
  if (cli.values["name"] !== undefined && command !== "start") throw new AgentUsageError("--name belongs to start");
  if (cli.values["branch"] !== undefined && (command !== "finish" || rest.length !== 1)) throw new AgentUsageError("--branch belongs to finish, with one repo");
  if (cli.values["json"] === true && command !== "status") throw new AgentUsageError("--json belongs to status");
  const name = command === "start" ? need(cli, "name") : command === "switch" ? (rest[1] ?? "") : "";
  if (command === "start" && rest.length !== 1) throw new AgentUsageError("start takes one repo");
  if (command === "switch" && rest.length !== 2) throw new AgentUsageError("switch takes one repo and one branch");
  if (rest.length === 0) throw new AgentUsageError("name at least one repo folder");

  const ctx = agentContext(import.meta.url);
  if (command !== "status") refuseWorkerCaller(ctx.agents);
  let refused = false;
  const refuse = (message: string): void => {
    refused = true;
    console.error(`refused: ${message}`);
  };
  const repos = new Set<string>();
  for (const dir of command === "switch" ? rest.slice(0, 1) : rest) {
    try {
      repos.add(resolveRepo(ctx, dir));
    } catch (e) {
      if (!(e instanceof AgentRefusal)) throw e;
      refuse(e.message);
    }
  }
  const fetched = await fetchAll([...repos]);

  if (command === "status") {
    const all = [...repos].map((repo) => status(ctx, repo, fetched.get(repo) ?? null));
    if (all.some((s) => s.problem !== "")) refused = true;
    console.log(cli.values["json"] === true ? JSON.stringify(all, null, 2) : all.map(describe).join("\n"));
    return refused ? EXIT_REFUSED : 0;
  }

  let failed = false;
  for (const repo of repos) {
    const problem = fetched.get(repo) ?? null;
    if (problem !== null) {
      refuse(`${repo}: could not fetch, so nothing was changed: ${problem}`);
      continue;
    }
    try {
      // The CLI can take long to answer, and other tools wait for the lock only shortly, so it is asked before.
      const live: Live = command === "finish" ? new Map() : liveStates(workersIn(ctx, repo));
      // Under the lock no worker can be started between the check and the change.
      const did = withAgentsLock(ctx.agents, () => (command === "start" ? start(ctx, repo, live, name) : command === "switch" ? switchBranch(ctx, repo, live, name) : command === "update" ? update(ctx, repo, live) : finish(ctx, repo, text(cli, "branch"))));
      console.log(`${basename(repo)}: ${did}`);
    } catch (e) {
      if (e instanceof AgentRefusal) refuse(e.message);
      else if (e instanceof AgentUsageError) throw e;
      else {
        failed = true;
        console.error(errorMessage(e));
      }
    }
  }
  return failed ? 1 : refused ? EXIT_REFUSED : 0;
});
