// repo-branch against throwaway repos with a throwaway remote.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NO_LATER_FIELDS, updateRecord, writeRecord } from "../../lib/domain/agents/records.ts";
import { installClaudeStub, type ClaudeStub } from "./harness/agent-cli-stub.ts";
import { REPO_ROOT, runTool, type RunToolResult } from "./harness/run-tool.ts";

let dir: string;
let remote: string;
let repo: string;
let other: string;
let agents: string;
let stub: ClaudeStub;

function git(at: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", at, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function commit(at: string, file: string, text = file): string {
  mkdirSync(dirname(join(at, file)), { recursive: true });
  writeFileSync(join(at, file), `${text}\n`);
  git(at, "add", "-f", file);
  git(at, "commit", "-q", "-m", `add ${file}`);
  return git(at, "rev-parse", "HEAD");
}
const run = (...args: string[]): RunToolResult => runTool("repo-branch", args, { cwd: dir, env: { ...stub.env(), DEVENV_AGENTS_DIR: agents, DEVENV_AGENT_WORKER: undefined, CLAUDE_CODE_SESSION_ID: undefined } });
const branch = (at = repo): string => git(at, "branch", "--show-current");
const branches = (): string[] => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
/** Everything a refused call must leave alone. */
const state = (): string => [branch(), git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"), git(repo, "status", "--porcelain")].join("\n");
/** The remote's default branch moves on without the clone. */
function remoteMovesOn(file = "later.txt"): string {
  git(other, "pull", "-q");
  const sha = commit(other, file);
  git(other, "push", "-q");
  return sha;
}
function worker(ticket: string, over: { changesCode?: boolean; ended?: boolean } = {}): void {
  if (stub.sessions().length === 0) stub.add({ id: "s1", sessionId: "s1", name: "n", cwd: repo, kind: "background", pid: 1, status: "idle", state: "blocked" });
  writeRecord(agents, { run: "run-a", worker: "w1", orchestrator: "", ticket, skill: "devenv-plan", attended: true, changesCode: false, repo, cli: "claude", cliVersion: "1", model: "", effort: "", sessionId: "s1", name: "n", startedAt: new Date().toISOString(), ended: false, released: false, handledReports: 0, reportsAtSend: 0, shownReports: 0, shownSilence: "", handledSilence: "", heldSince: "", ...NO_LATER_FIELDS, ...over });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "repo-branch-"));
  remote = join(dir, "remote.git");
  other = join(dir, "other");
  repo = join(dir, "app");
  agents = join(dir, "agents");
  stub = installClaudeStub(dir);
  git(dir, "init", "-q", "--bare", "-b", "master", remote);
  git(dir, "clone", "-q", remote, other);
  commit(other, "a.txt");
  git(other, "push", "-q", "origin", "HEAD:master");
  git(dir, "clone", "-q", remote, repo);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("status", () => {
  it("shows branch, files, unpushed commits and both distances from a fresh fetch, and changes nothing", () => {
    git(repo, "switch", "-q", "-c", "7-x");
    commit(repo, "mine.txt");
    git(repo, "push", "-q", "-u", "origin", "7-x");
    git(other, "fetch", "-q");
    git(other, "switch", "-q", "7-x");
    commit(other, "theirs.txt");
    git(other, "push", "-q", "origin", "7-x");
    git(other, "switch", "-q", "master");
    remoteMovesOn();
    commit(repo, "local.txt");
    writeFileSync(join(repo, "dirty.txt"), "x");
    const before = state();
    const r = run("status", repo, "--json");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([{ repo, branch: "7-x", default_branch: "master", uncommitted: ["dirty.txt"], in_progress: null, unpushed: 1, behind_remote: 1, behind_default: 1, workers: [], problem: "" }]);
    expect(state()).toBe(before);
    expect(run("status", repo).stdout).toMatch(/on 7-x; 1 uncommitted file \(dirty\.txt\); 1 commit not pushed; 1 behind its remote; 1 behind master/);
  });

  it("does the other repos when one cannot be fetched or is no repo, and says so in the exit code", () => {
    git(other, "remote", "set-url", "origin", join(dir, "gone.git"));
    const r = run("status", other, repo, dir);
    expect(r.status).toBe(3);
    expect(r.stdout).toMatch(/could not fetch, so this may be old/);
    expect(r.stdout).toMatch(/app: on master; no uncommitted files; nothing unpushed/);
    expect(r.stderr).toMatch(/is not in a git repo/);
  });
});

describe("start", () => {
  it("starts from the remote's default branch although the local one is old, and tracks nothing", () => {
    const newest = remoteMovesOn();
    const r = run("start", repo, "--name", "41-export");
    expect(r.output).toMatch(/created 41-export from origin\/master/);
    expect(r.status).toBe(0);
    expect(branch()).toBe("41-export");
    expect(git(repo, "rev-parse", "HEAD")).toBe(newest);
    expect(git(repo, "for-each-ref", "--format=%(upstream)", "refs/heads/41-export")).toBe("");
  });

  it("creates nothing when the fetch fails", () => {
    const before = state();
    renameSync(remote, `${remote}.away`);
    const r = run("start", repo, "--name", "41-export");
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/could not fetch, so nothing was changed/);
    expect(state()).toBe(before);
  });

  it("refuses a name that exists locally or only on the remote, and names switch", () => {
    git(repo, "branch", "41-here");
    git(other, "push", "-q", "origin", "HEAD:refs/heads/41-there");
    for (const [name, where] of [["41-here", "locally"], ["41-there", "on the remote"]] as const) {
      const r = run("start", repo, "--name", name);
      expect(r.status).toBe(3);
      expect(r.stderr).toMatch(new RegExp(`exists already, ${where}.*repo-branch switch`));
    }
    expect(branch()).toBe("master");
  });

  it("rejects bad and protected names", () => {
    expect(run("start", repo, "--name", "a..b").status).toBe(2);
    expect(run("start", repo, "--name=-x").status).toBe(2);
    expect(run("start", repo, "--name", "release/1.0").status).toBe(3);
    expect(run("start", repo).status).toBe(2);
    expect(branches()).toEqual(["master"]);
  });
});

describe("switch", () => {
  it("switches to a local branch and to one that is only on the remote", () => {
    git(repo, "branch", "41-here");
    git(other, "push", "-q", "origin", "HEAD:refs/heads/41-there");
    expect(run("switch", repo, "41-here").status).toBe(0);
    expect(branch()).toBe("41-here");
    expect(run("switch", repo, "41-there").status).toBe(0);
    expect(branch()).toBe("41-there");
    expect(git(repo, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/41-there");
    const none = run("switch", repo, "41-nowhere");
    expect(none.status).toBe(3);
    expect(none.stderr).toMatch(/there is no branch 41-nowhere/);
  });

  it("does not overwrite an ignored file that the other branch has", () => {
    git(other, "switch", "-q", "-c", "41-has-file");
    commit(other, "notes.local", "from the branch");
    git(other, "push", "-q", "origin", "41-has-file");
    writeFileSync(join(repo, ".git", "info", "exclude"), "notes.local\n");
    writeFileSync(join(repo, "notes.local"), "mine");
    const r = run("switch", repo, "41-has-file");
    expect(r.status).toBe(1);
    expect(readFileSync(join(repo, "notes.local"), "utf8")).toBe("mine");
    expect(branch()).toBe("master");
  });
});

describe("update", () => {
  it("fast-forwards, and refuses a branch that went its own way or is not on the remote", () => {
    const newest = remoteMovesOn();
    expect(run("update", repo).stdout).toMatch(/master fast-forwarded by 1 commit/);
    expect(git(repo, "rev-parse", "HEAD")).toBe(newest);
    expect(run("update", repo).stdout).toMatch(/up to date/);
    remoteMovesOn("more.txt");
    commit(repo, "own.txt");
    const before = state();
    const r = run("update", repo);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/has 1 commit that origin\/master does not have/);
    expect(state()).toBe(before);
    git(repo, "switch", "-q", "--track", "-c", "9-new", "origin/master");
    expect(run("update", repo).stderr).toMatch(/9-new is not on the remote/);
  });

  it("does the other repos when one is refused", () => {
    const second = join(dir, "second");
    git(dir, "clone", "-q", remote, second);
    remoteMovesOn();
    writeFileSync(join(repo, "dirty.txt"), "x");
    const r = run("update", repo, second);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/app: 1 uncommitted file: dirty\.txt/);
    expect(r.stdout).toMatch(/second: master fast-forwarded/);
  });
});

describe("finish", () => {
  /** A ticket branch with two commits; the remote takes the given ones over with new hashes. */
  function ticket(landed: number): void {
    git(repo, "switch", "-q", "-c", "41-work");
    const shas = [commit(repo, "one.txt"), commit(repo, "two.txt")];
    git(repo, "push", "-q", "origin", "41-work");
    remoteMovesOn();
    git(other, "fetch", "-q");
    for (const sha of shas.slice(0, landed)) git(other, "cherry-pick", sha);
    git(other, "push", "-q");
  }

  it("recognizes a rebase merge, goes back to a current default branch and deletes the local branch only", () => {
    ticket(2);
    const r = run("finish", repo);
    expect(r.output).toMatch(/deleted the local 41-work/);
    expect(r.status).toBe(0);
    expect(branches()).toEqual(["master"]);
    expect(git(repo, "rev-parse", "HEAD")).toBe(git(other, "rev-parse", "HEAD"));
    expect(git(remote, "branch", "--list", "41-work")).toContain("41-work");
    expect(run("finish", repo).stdout).toMatch(/master is up to date/);
  });

  it("deletes a branch without commits, although the default branch has moved on", () => {
    git(repo, "switch", "-q", "-c", "41-work");
    remoteMovesOn();
    expect(run("finish", repo, "--branch", "41-work").status).toBe(0);
    expect(branches()).toEqual(["master"]);
    expect(git(repo, "rev-parse", "HEAD")).toBe(git(other, "rev-parse", "HEAD"));
  });

  it("changes nothing when only a part is there, and names the missing commit", () => {
    ticket(1);
    const before = state();
    const r = run("finish", repo);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/1 commit of 41-work not found on origin\/master/);
    expect(r.stderr).toMatch(/[0-9a-f]{7,} add two\.txt/);
    expect(state()).toBe(before);
  });

  it("counts a merge commit with changes of its own as missing, and a plain one not", () => {
    ticket(2);
    git(repo, "fetch", "-q");
    git(repo, "merge", "-q", "--no-edit", "--no-ff", "origin/master~2");
    const plain = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "one.txt"), "only in the merge\n");
    git(repo, "add", "one.txt");
    git(repo, "commit", "-q", "--amend", "--no-edit");
    expect(run("finish", repo).stderr).toMatch(/1 commit of 41-work not found/);
    expect(branch()).toBe("41-work");
    git(repo, "reset", "-q", "--hard", plain);
    expect(run("finish", repo).status).toBe(0);
  });

  it("refuses before any change when the local default branch has commits of its own", () => {
    commit(repo, "own.txt");
    git(repo, "switch", "-q", "-c", "41-work", "origin/master");
    const before = state();
    const r = run("finish", repo);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/the local master has 1 commit/);
    expect(state()).toBe(before);
  });
});

describe("finish --branch", () => {
  it("deletes the merged branch only, while the next ticket works in the clone", () => {
    git(repo, "switch", "-q", "-c", "41-work");
    commit(repo, "work.txt");
    expect(run("finish", repo, "--branch", "41-work").stderr).toMatch(/1 commit of 41-work not found/);
    git(repo, "push", "-q", "origin", "41-work:master");
    git(repo, "switch", "-q", "-c", "42-next");
    writeFileSync(join(repo, "open.txt"), "x");
    worker("acme/app#42", { changesCode: true });
    const files = git(repo, "status", "--porcelain");
    const r = run("finish", repo, "--branch", "41-work");
    expect([r.status, r.stdout]).toEqual([0, expect.stringMatching(/deleted the local 41-work .* stayed on 42-next/) as string]);
    expect(branches()).toEqual(["42-next", "master"]);
    expect([branch(), git(repo, "status", "--porcelain")]).toEqual(["42-next", files]);
    expect(run("finish", repo, "--branch", "41-work").stdout).toMatch(/there is no local branch 41-work/);
  });

  it("refuses unlanded work, a branch whose worker has not ended, and a protected one", () => {
    git(repo, "switch", "-q", "-c", "41-work");
    commit(repo, "work.txt");
    git(repo, "switch", "-q", "-c", "42-next", "origin/master");
    const before = state();
    expect(run("finish", repo, "--branch", "41-work").stderr).toMatch(/1 commit of 41-work not found/);
    git(repo, "push", "-q", "origin", "41-work:master");
    worker("acme/app#41");
    expect(run("finish", repo, "--branch", "41-work").stderr).toMatch(/worker w1 uses it/);
    expect(run("finish", repo, "--branch", "master").status).toBe(3);
    expect(run("finish", repo, other, "--branch", "41-work").status).toBe(2);
    expect(state()).toBe(before);
  });
});

describe("what it refuses", () => {
  const changes = (): RunToolResult[] => [run("start", repo, "--name", "41-new"), run("switch", repo, "41-there"), run("update", repo), run("finish", repo)];
  beforeEach(() => {
    git(repo, "branch", "41-there");
  });

  it.each([
    ["uncommitted files", /1 uncommitted file/, (): unknown => writeFileSync(join(repo, "new.txt"), "x")],
    ["a merge in progress", /a merge is in progress/, (): unknown => writeFileSync(join(repo, ".git", "MERGE_HEAD"), git(repo, "rev-parse", "HEAD"))],
    ["a rebase in progress", /a rebase is in progress/, (): unknown => mkdirSync(join(repo, ".git", "rebase-merge"))],
    ["HEAD on no branch", /HEAD is on no branch/, (): unknown => git(repo, "switch", "-q", "--detach")],
    ["a worker for another ticket", /worker w1 uses it for ticket acme\/app#42/, (): unknown => worker("acme/app#42")],
  ] satisfies [string, RegExp, () => unknown][])("%s", (_name, why, prepare) => {
    prepare();
    const before = state();
    for (const r of changes()) {
      expect(r.stderr).toMatch(why);
      expect(r.status).toBe(3);
    }
    expect(state()).toBe(before);
  });

  it("lets the ticket's own worker and an ended one be, but finishes only when no worker is left", () => {
    worker("acme/app#41");
    expect(run("start", repo, "--name", "41-new").status).toBe(0);
    expect(run("start", repo, "--name", "4-new").status).toBe(3);
    expect(run("finish", repo).stderr).toMatch(/worker w1 uses it/);
    updateRecord(agents, "run-a", "w1", (w) => {
      w.ended = true;
    });
    expect(run("finish", repo).status).toBe(0);
  });

  it("the ticket's own worker, when it changes code or is in the middle of a turn", () => {
    worker("acme/app#41");
    stub.patch("s1", (s) => { s.status = "busy"; s.state = "working"; });
    const before = state();
    for (const r of changes().slice(0, 2)) expect([r.status, r.stderr]).toEqual([3, expect.stringMatching(/worker w1 for acme\/app#41 is in the middle of a turn/) as string]);
    stub.patch("s1", (s) => { s.status = "idle"; s.state = "blocked"; });
    worker("acme/app#41", { changesCode: true });
    for (const r of changes().slice(0, 2)) expect([r.status, r.stderr]).toEqual([3, expect.stringMatching(/worker w1 uses it for ticket acme\/app#41/) as string]);
    expect(state()).toBe(before);
  });

  it("ignores ignored files", () => {
    writeFileSync(join(repo, ".git", "info", "exclude"), ".local-artifacts/\n");
    mkdirSync(join(repo, ".local-artifacts"));
    writeFileSync(join(repo, ".local-artifacts", "plan.md"), "x");
    expect(run("start", repo, "--name", "41-new").status).toBe(0);
    expect(existsSync(join(repo, ".local-artifacts", "plan.md"))).toBe(true);
  });

  it("the workspace itself, a call from a worker, and calls it cannot read", () => {
    const own = run("status", REPO_ROOT);
    expect(own.status).toBe(3);
    expect(own.stderr).toMatch(/belongs to the devenv workspace itself/);
    expect(runTool("repo-branch", ["update", repo], { env: { DEVENV_AGENTS_DIR: agents, DEVENV_ROOT: repo } }).status).toBe(3);
    expect(runTool("repo-branch", ["update", repo], { env: { DEVENV_AGENTS_DIR: agents, DEVENV_AGENT_WORKER: "w" } }).stderr).toMatch(/this session is worker/);
    for (const args of [[], ["merge", repo], ["update"], ["switch", repo], ["update", repo, "--name", "x"], ["finish", repo, "--json"], ["update", join(dir, "none")]]) expect(run(...args).status, args.join(" ")).toBe(2);
  });
});
