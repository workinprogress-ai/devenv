// Commits and PRs only under the user's own identity: the one in the global git config. The case
// behind it is a clone whose own config still held `t <t@t>` from a test. Every repository, remote
// and global config here is a throwaway one in the fixture.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { impossibleAddress } from "../../lib/core/commit-identity.ts";
import { createRepoCommitHarness, harnessGit, harnessRunTool, harnessSeedCommit, harnessStageFile, type Harness } from "./harness/repo-commit.ts";

const TS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "ts");
const USER = "Uma User <uma@users-mail.dev>";
const STRAY = "t <t@t>";

let h: Harness;
let env: Record<string, string>;
const git = (...args: string[]): string => harnessGit(h, ...args).trim();
const run = (...args: string[]) => harnessRunTool(h, args, { noTty: true, envEditor: "false", env });
const tool = (name: string, args: string[]) => {
  const r = spawnSync("node", [join(TS, `${name}.ts`), ...args], { cwd: h.repo, encoding: "utf8", input: "", env: { ...process.env, ...env } });
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
};
const who = (ref = "HEAD"): string => git("log", "-1", "--format=%an <%ae>|%cn <%ce>", ref);

/** Leave the stray identity behind in the clone's own config. */
function stray(): void {
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
}
function noStray(): void {
  git("config", "--unset-all", "user.name");
  git("config", "--unset-all", "user.email");
}
/** A commit made past the tools, by whoever the options name. */
function commitAs(identity: string, file: string): string {
  const [, name = "", email = ""] = /^(.*) <(.*)>$/.exec(identity) ?? [];
  writeFileSync(join(h.repo, file), `${file}\n`);
  git("add", "--", file);
  git("-c", `user.name=${name}`, "-c", `user.email=${email}`, "commit", "-q", "-m", `feat: ${file}`);
  return git("rev-parse", "HEAD");
}

beforeEach(() => {
  h = createRepoCommitHarness({ bareRemote: true, seed: { subject: "chore: base", file: "base.txt" } });
  harnessGit(h, "push", "-q", "origin", "master");
  harnessGit(h, "checkout", "-q", "-b", "42-work");
  const included = join(h.root, "included.gitconfig");
  writeFileSync(included, "[user]\n\temail = uma@users-mail.dev\n");
  const config = join(h.root, "global.gitconfig");
  writeFileSync(config, `[user]\n\tname = Uma User\n[include]\n\tpath = ${included}\n[protocol "file"]\n\tallow = always\n`);
  env = { GIT_CONFIG_GLOBAL: config };
});
afterEach(() => h.dispose());

describe("the identity of a new commit", () => {
  it("is the user's, also when it comes from an included file", () => {
    harnessStageFile(h, "a.txt", "a\n");
    expect(run("feat: a").status).toBe(0);
    expect(who()).toBe(`${USER}|${USER}`);
  });

  it("is the user's, also when an includeIf for this remote sets the address", () => {
    const work = join(h.root, "work.gitconfig");
    writeFileSync(work, "[user]\n\temail = uma@work-mail.dev\n");
    writeFileSync(env["GIT_CONFIG_GLOBAL"] ?? "", `[user]\n\tname = Uma User\n\temail = uma@users-mail.dev\n[includeIf "hasconfig:remote.*.url:**"]\n\tpath = ${work}\n`);
    harnessStageFile(h, "a.txt", "a\n");
    expect(run("feat: a")).toMatchObject({ status: 0 });
    expect(who()).toContain("<uma@work-mail.dev>|");
    stray();
    harnessStageFile(h, "b.txt", "b\n");
    expect(run("feat: b").out).toContain("but you are Uma User <uma@work-mail.dev>");
  });

  it("is the user's, also when it stands in ~/.config/git/config next to a ~/.gitconfig without one", () => {
    const home = join(h.root, "home");
    mkdirSync(join(home, ".config", "git"), { recursive: true });
    writeFileSync(join(home, ".config", "git", "config"), "[user]\n\tname = Uma User\n\temail = uma@users-mail.dev\n");
    writeFileSync(join(home, ".gitconfig"), "[pull]\n\trebase = true\n");
    const r = spawnSync("node", ["--input-type=module", "-e", `import { identityProblems } from ${JSON.stringify(join(TS, "..", "lib", "core", "commit-identity.ts"))}; console.log(JSON.stringify(identityProblems()));`], { cwd: h.repo, encoding: "utf8", env: { PATH: process.env["PATH"], HOME: home } });
    expect([r.stdout.trim(), r.stderr]).toEqual(["[]", ""]);
  });

  it("refuses one from the repo's own config in every lane, and names the way out", () => {
    harnessSeedCommit(h, "feat: one", "one.txt");
    harnessSeedCommit(h, "feat: two", "two.txt");
    harnessStageFile(h, "a.txt", "a\n");
    stray();
    const head = git("rev-parse", "HEAD");
    const file = join(h.root, "message.txt");
    writeFileSync(file, "fix: one\n");
    for (const args of [["feat: a"], ["feat: a", "--edit"], ["--amend"], ["--fix", "HEAD~1"], ["--reword", "HEAD~1", "--file", file]]) {
      const r = run(...args);
      expect(r.status).toBe(1);
      expect(r.out).toContain(`git would use ${STRAY} as the author, but you are ${USER}`);
      expect(r.out).toContain(".git/config (user.email); remove it with: git config --local --unset-all user.email");
      expect(git("rev-parse", "HEAD")).toBe(head);
    }
    expect(git("diff", "--cached", "--name-only")).toBe("a.txt");
  });

  it("refuses one from the environment, and accepts the user's own there", () => {
    harnessStageFile(h, "a.txt", "a\n");
    env["GIT_COMMITTER_EMAIL"] = "bot@users-mail.dev";
    const r = run("feat: a");
    expect(r.status).toBe(1);
    expect(r.out).toContain("as the committer");
    expect(r.out).toContain("unset GIT_COMMITTER_EMAIL");
    env["GIT_COMMITTER_EMAIL"] = "uma@users-mail.dev";
    expect(run("feat: a").status).toBe(0);
  });

  it("refuses when the global config holds no identity", () => {
    harnessStageFile(h, "a.txt", "a\n");
    stray();
    writeFileSync(env["GIT_CONFIG_GLOBAL"] ?? "", "");
    const r = run("feat: a");
    expect(r.status).toBe(1);
    expect(r.out).toContain("no name and address");
  });

  it("git-wip refuses it too, before it stages anything", () => {
    writeFileSync(join(h.repo, "a.txt"), "a\n");
    stray();
    const r = tool("git-wip", ["--allow-non-tty", "x"]);
    expect(r.status).toBe(3);
    expect(r.out).toContain("only under your own identity");
    expect(git("status", "--porcelain")).toBe("?? a.txt");
    noStray();
    expect(tool("git-wip", ["--allow-non-tty", "x"]).status).toBe(0);
    expect(who()).toBe(`${USER}|${USER}`);
  });
});

describe("the identities of commits that are published", () => {
  it.each([["the stray one", STRAY], ["an example address", "Bob <bob@mail.example.com>"], ["a test domain", "Bob <bob@x.test>"]])(
    "--push refuses a commit under %s and pushes nothing",
    (_label, identity) => {
      const sha = commitAs(identity, "one.txt");
      const r = run("--push");
      expect(r.status).toBe(1);
      expect(r.out).toContain(`author ${identity}`);
      expect(r.out).toContain(`git rebase ${git("rev-parse", "--short", sha)}^ --exec`);
      expect(git("ls-remote", "origin", "refs/heads/42-work")).toBe("");
    },
  );

  it("refuses an address that looks real when it was set in the repo's own config", () => {
    commitAs("Uma User <old@former-job.dev>", "one.txt");
    expect(run("--push").status).toBe(0);
    commitAs("Uma User <old@former-job.dev>", "two.txt");
    git("config", "user.email", "old@former-job.dev");
    const r = tool("pr-create-for-review", ["look", h.repo, "HEAD", "HEAD"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("old@former-job.dev");
  });

  it("lets commits of other people through, and names a careful way out next to them", () => {
    commitAs("Ann Other <ann@users-mail.dev>", "one.txt");
    expect(run("--push").status).toBe(0);
    commitAs(STRAY, "two.txt");
    commitAs("Ann Other <ann@users-mail.dev>", "three.txt");
    const r = run("--push");
    expect(r.status).toBe(1);
    expect(r.out).toContain("marking exactly these as edit");
    expect(r.out).not.toContain("--exec");
  });

  it("does not judge what a protected branch already has", () => {
    git("checkout", "-q", "master");
    commitAs(STRAY, "landed.txt");
    git("push", "-q", "origin", "master");
    git("checkout", "-q", "-b", "43-next");
    harnessStageFile(h, "a.txt", "a\n");
    expect(run("feat: a", "--push").status).toBe(0);
  });

  it("the command it names puts the user's identity on the commits", () => {
    commitAs(STRAY, "one.txt");
    commitAs(STRAY, "two.txt");
    const command = /(git rebase \S+ --exec .*)$/m.exec(run("--push").out)?.[1] ?? "";
    const fixed = spawnSync("sh", ["-c", command], { cwd: h.repo, encoding: "utf8", env: { ...process.env, ...env } });
    expect(fixed.status, fixed.stderr).toBe(0);
    expect([who(), who("HEAD~1")]).toEqual([`${USER}|${USER}`, `${USER}|${USER}`]);
    expect(run("--push").status).toBe(0);
  });
});

describe("--amend and --fix put a wrong author right", () => {
  it("--amend does, with or without other changes, and can push", () => {
    commitAs(STRAY, "one.txt");
    const r = run("--amend", "--push");
    expect(r.out).toContain(`putting ${USER} in its place`);
    expect(r.status).toBe(0);
    expect(who()).toBe(`${USER}|${USER}`);
    expect(git("ls-remote", "origin", "refs/heads/42-work")).toContain(git("rev-parse", "HEAD"));
  });

  it("--fix does for the target only, and keeps the author of other people", () => {
    commitAs(STRAY, "one.txt");
    commitAs("Ann Other <ann@users-mail.dev>", "two.txt");
    harnessStageFile(h, "one.txt", "changed\n");
    const r = run("--fix", "HEAD~1");
    expect(r.out).toContain("putting");
    expect(r.status).toBe(0);
    expect(who("HEAD~1")).toBe(`${USER}|${USER}`);
    expect(who()).toContain("Ann Other");
    expect(git("show", "HEAD~1:one.txt")).toBe("changed");
    harnessStageFile(h, "two.txt", "changed\n");
    expect(run("--amend").status).toBe(0);
    expect(who()).toContain("Ann Other <ann@users-mail.dev>|");
  });

  it("gives the user the commands when the commit is already on the remote", () => {
    const sha = commitAs(STRAY, "one.txt");
    git("push", "-q", "origin", "42-work");
    harnessStageFile(h, "one.txt", "changed\n");
    const r = run("--amend");
    expect(r.status).toBe(1);
    expect(r.out).toContain("already on the remote");
    expect(r.out).toContain("git push --force-with-lease");
    expect(git("rev-parse", "HEAD")).toBe(sha);
  });
});

it("tells impossible addresses from possible ones", () => {
  for (const bad of ["t@t", "", "bob", "a@localhost", "a@example.com", "a@sub.example.org", "a@x.test", "a@x.invalid", "a b@c.de"]) expect(impossibleAddress(bad), bad).toBe(true);
  for (const good of ["a@b.de", "1+x@users.noreply.github.com", "noreply@github.com", "a@testing.dev", "a@myexample.com"]) expect(impossibleAddress(good), good).toBe(false);
});
