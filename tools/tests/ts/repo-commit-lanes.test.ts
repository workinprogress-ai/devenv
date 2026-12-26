// repo-commit without an editor: each lane commits with the message it is given or keeps the one
// that is there, the checks and hooks still decide, and --push publishes the branch without ever
// forcing. No terminal anywhere: every run uses plain pipes. The only remote is a bare repo in the
// fixture.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bulletProblems } from "../../lib/core/commit-format.ts";
import { installChangeIdHook } from "./harness/fork-fixture.ts";
import {
  createRepoCommitHarness,
  harnessGit,
  harnessHeadSubject,
  harnessRunTool,
  harnessSeedCommit,
  harnessStageFile,
  type Harness,
} from "./harness/repo-commit.ts";

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

let h: Harness;
const git = (...args: string[]): string => harnessGit(h, ...args).trim();
const head = (): string => git("rev-parse", "HEAD");
const body = (ref = "HEAD"): string => git("log", "-1", "--format=%B", ref);
/** Run without a terminal; an editor in the environment that fails proves none is opened. */
const run = (...args: string[]) => harnessRunTool(h, args, { noTty: true, envEditor: "false" });
const remote = (branch: string): string =>
  harnessGit(h, "ls-remote", "origin", `refs/heads/${branch}`).split("\t")[0] ?? "";

function messageFile(text: string): string {
  const p = join(h.root, "message.txt");
  writeFileSync(p, text);
  return p;
}

function hook(name: string, script: string): void {
  const dir = join(h.repo, ".git", "hooks");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, name), 0o755);
}

beforeEach(() => {
  h = createRepoCommitHarness({ bareRemote: true, seed: { subject: "chore: base", file: "base.txt" } });
  harnessGit(h, "push", "-q", "origin", "master");
  harnessGit(h, "checkout", "-q", "-b", "42-work");
});
afterEach(() => h.dispose());

describe("lanes without an editor", () => {
  it("commits the staged changes only, keeping lines that start with #", () => {
    harnessStageFile(h, "a.txt", "a\n");
    writeFileSync(join(h.repo, "b.txt"), "b\n");
    const r = run("feat: add a\n\n#42 asks for it");
    expect(r.out).toContain("commit created");
    expect(r.status).toBe(0);
    expect(r.out).not.toContain("opening editor");
    expect(body()).toBe("feat: add a\n\n#42 asks for it");
    expect(git("status", "--porcelain")).toBe("?? b.txt");
  });

  it("--dry-run checks the message and the push, needs nothing staged and changes nothing", () => {
    const before = head();
    const r = run("feat: later", "--push", "--dry-run");
    expect(r.status).toBe(0);
    expect(r.out).toContain("passes the checks");
    expect(r.out).toContain("would push to origin/42-work");
    expect(run(`feat: later\n\n${"- one\n".repeat(6)}`, "--dry-run").status).toBe(1);
    expect(head()).toBe(before);
    expect(remote("42-work")).toBe("");
  });

  it("refuses a message identical to HEAD's", () => {
    harnessSeedCommit(h, "feat: one", "one.txt");
    harnessStageFile(h, "a.txt", "a\n");
    const before = head();
    const r = run("feat: one");
    expect(r.status).toBe(1);
    expect(r.out).toContain("identical to HEAD's");
    expect(head()).toBe(before);
  });

  it("--amend keeps the message, or takes the one of --file and keeps the Change-Id", () => {
    installChangeIdHook(h.repo, TOOLS);
    harnessStageFile(h, "one.txt", "1\n");
    expect(run("feat: one").status).toBe(0);
    const id = /^Change-Id: \S+$/m.exec(body())?.[0] ?? "";
    expect(id).not.toBe("");

    harnessStageFile(h, "two.txt", "2\n");
    const kept = body();
    expect(run("--amend").status).toBe(0);
    expect(body()).toBe(kept);
    expect(git("show", "--stat", "--format=", "HEAD")).toContain("two.txt");

    const r = run("--amend", "--file", messageFile("feat: one and two\n"));
    expect(r.status).toBe(0);
    expect(harnessHeadSubject(h)).toBe("feat: one and two");
    expect(body().match(/^Change-Id: .*$/gm)).toEqual([id]);
  });

  it("--amend refuses when there is nothing to change, and when the kept message credits an AI", () => {
    harnessSeedCommit(h, "feat: one\n\nCo-Authored-By: Claude <noreply@anthropic.com>", "one.txt");
    const before = head();
    expect(run("--amend").out).toContain("nothing is staged and no new message");
    harnessStageFile(h, "two.txt", "2\n");
    const r = run("--amend");
    expect(r.status).toBe(1);
    expect(r.out).toContain("AI attribution is not allowed");
    expect(head()).toBe(before);
  });

  it("--reword takes the message of --file, keeps the Change-Id and the later commits", () => {
    installChangeIdHook(h.repo, TOOLS);
    harnessStageFile(h, "one.txt", "1\n");
    run("feat: one");
    harnessStageFile(h, "two.txt", "2\n");
    run("feat: two");
    const id = /^Change-Id: \S+$/m.exec(body("HEAD~1"))?.[0];
    const tree = git("rev-parse", "HEAD^{tree}");
    const r = run("--reword", "HEAD~1", "--file", messageFile("fix: one\n\n#7 is the reason\n"));
    expect(r.out).toContain("reworded.");
    expect(r.status).toBe(0);
    expect(body("HEAD~1")).toBe(`fix: one\n\n#7 is the reason\n\n${id}`);
    expect(harnessHeadSubject(h)).toBe("feat: two");
    expect(git("rev-parse", "HEAD^{tree}")).toBe(tree);
  });

  it("--edit opens the new message of --file for --amend and --reword", () => {
    harnessSeedCommit(h, "feat: one", "one.txt");
    harnessSeedCommit(h, "feat: two", "two.txt");
    writeFileSync(h.editorScript, `#!/bin/sh\nsed -i 's/given/given and edited/' "$1"\n`);
    const file = messageFile("fix: given\n");
    expect(harnessRunTool(h, ["--reword", "HEAD~1", "--file", file, "--edit"]).status).toBe(0);
    expect(harnessRunTool(h, ["--amend", "--file", file, "--edit"]).status).toBe(0);
    expect(git("log", "--format=%s", "-2")).toBe("fix: given and edited\nfix: given and edited");
  });

  it.each([
    [["--amend", "a message"], "--file"],
    [["--reword", "HEAD"], "--reword needs the new message"],
    [["--reword", "HEAD", "a message"], "--file"],
    [["--fix", "HEAD~1", "--edit"], "--edit applies to"],
    [["--wip", "--push"], "already pushes"],
    [["--fold-window", "--push"], "read-only"],
    [["--push", "--edit"], "nothing to --edit"],
    [["--approval-session", "x", "feat: a"], "options are refused by design"],
  ])("refuses %j as misuse", (args, text) => {
    const r = run(...args);
    expect(r.status).toBe(2);
    expect(r.out).toContain(text);
  });
});

describe("what still decides", () => {
  it.each([
    ["AI attribution", "feat: a\n\nCo-Authored-By: Claude <noreply@anthropic.com>", "AI attribution"],
    ["six bullets", `feat: a\n\n${"- one\n".repeat(6)}`, "6 bullets"],
    ["a long bullet", `feat: a\n\n- ${"x".repeat(60)}\n  ${"y".repeat(60)}\n`, "121 characters"],
  ])("refuses a message with %s in every lane that takes one", (_label, text, reason) => {
    harnessSeedCommit(h, "feat: one", "one.txt");
    harnessSeedCommit(h, "feat: two", "two.txt");
    harnessStageFile(h, "a.txt", "a\n");
    const before = head();
    const file = messageFile(text);
    for (const args of [["--file", file], ["--amend", "--file", file], ["--reword", "HEAD~1", "--file", file]]) {
      const r = run(...args);
      expect(r.status).toBe(1);
      expect(r.out).toContain(reason);
    }
    expect(head()).toBe(before);
    expect(git("branch", "--list", "backup/*")).toBe("");
    expect(git("diff", "--cached", "--name-only")).toBe("a.txt");
  });

  it("does not hold what the user saved in the editor to the bullet limits", () => {
    harnessStageFile(h, "a.txt", "a\n");
    writeFileSync(h.editorScript, `#!/bin/sh\nprintf 'feat: mine\\n\\n- 1\\n- 2\\n- 3\\n- 4\\n- 5\\n- 6\\n' > "$1"\n`);
    expect(harnessRunTool(h, ["feat: a", "--edit"]).status).toBe(0);
    expect(body()).toContain("- 6");
  });

  it("counts neither trailers, code, nor a breaking change as bullets", () => {
    const bullets = "- a\n- b\n- c\n- d\n- e\n";
    expect(bulletProblems(`feat!: x\n\n${bullets}- BREAKING CHANGE: ${"z".repeat(200)}\n\n\`\`\`\n- code\n\`\`\`\n\nBREAKING CHANGE: list\n- f\n\nRefs: #1`)).toEqual([]);
    expect(bulletProblems(`feat: x\n\n${bullets}1. f\n`)).toHaveLength(1);
  });

  it.each(["pre-commit", "commit-msg"])("a failing %s hook leaves every lane without a commit and pushes nothing", (name) => {
    harnessSeedCommit(h, "feat: one", "one.txt");
    harnessSeedCommit(h, "feat: two", "two.txt");
    harnessStageFile(h, "a.txt", "a\n");
    hook(name, "echo HOOK-SAYS-NO >&2; exit 1");
    const before = head();
    const lanes = [["feat: a"], ["--amend"], ["--fix", "HEAD~1"]];
    if (name === "commit-msg") lanes.push(["--reword", "HEAD~1", "--file", messageFile("fix: one\n")]);
    for (const args of lanes) {
      const r = run(...args, "--push");
      expect(r.status).toBe(1);
      expect(r.out).toContain("HOOK-SAYS-NO");
      expect(head()).toBe(before);
    }
    expect(git("diff", "--cached", "--name-only")).toBe("a.txt");
    expect(remote("42-work")).toBe("");
  });
});

describe("--push", () => {
  it("pushes after the commit and sets the upstream on the first push", () => {
    harnessStageFile(h, "a.txt", "a\n");
    const r = run("feat: a", "--push");
    expect(r.out).toContain("pushed to origin/42-work");
    expect(r.status).toBe(0);
    expect(remote("42-work")).toBe(head());
    expect(git("rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/42-work");
  });

  it("goes to the branch's own name even when it tracks the default branch", () => {
    git("branch", "--set-upstream-to=origin/master");
    git("config", "push.default", "upstream");
    const master = remote("master");
    harnessStageFile(h, "a.txt", "a\n");
    expect(run("feat: a", "--push").status).toBe(0);
    expect(remote("42-work")).toBe(head());
    expect(remote("master")).toBe(master);
  });

  it("alone pushes the commits that are there, and refuses while something is staged", () => {
    harnessSeedCommit(h, "feat: a", "a.txt");
    expect(run("--push").status).toBe(0);
    expect(remote("42-work")).toBe(head());
    harnessStageFile(h, "b.txt", "b\n");
    const r = run("--push");
    expect(r.status).toBe(2);
    expect(r.out).toContain("staged changes");
  });

  it.each(["master", "main", "release/1.2", "channels/canary"])("refuses the protected branch %s before it commits", (branch) => {
    if (branch === "master") git("checkout", "-q", "master");
    else git("checkout", "-q", "-b", branch);
    harnessStageFile(h, "a.txt", "a\n");
    const before = head();
    const r = run("feat: a", "--push");
    expect(r.status).toBe(1);
    expect(r.out).toContain("protected branch");
    expect(head()).toBe(before);
    expect(run("--push").status).not.toBe(0);
    if (branch !== "master") expect(remote(branch)).toBe("");
  });

  it("refuses a detached HEAD and a repository without a remote before it commits", () => {
    harnessStageFile(h, "a.txt", "a\n");
    const before = head();
    git("checkout", "-q", "--detach");
    expect(run("feat: a", "--push").out).toContain("detached");
    git("checkout", "-q", "42-work");
    git("remote", "remove", "origin");
    expect(run("feat: a", "--push").out).toContain("no remote");
    expect(head()).toBe(before);
  });

  it("a failed push keeps the commit and says so", () => {
    harnessStageFile(h, "a.txt", "a\n");
    rmSync(h.remote ?? "", { recursive: true, force: true });
    const r = run("feat: a", "--push");
    expect(r.status).toBe(1);
    expect(r.out).toContain("commit created");
    expect(r.out).toContain("the push to origin/42-work failed");
    expect(harnessHeadSubject(h)).toBe("feat: a");
  });

  it("refuses to rewrite a pushed commit, and to push one that was rewritten before", () => {
    harnessSeedCommit(h, "feat: one", "one.txt");
    harnessSeedCommit(h, "feat: two", "two.txt");
    expect(run("--push").status).toBe(0);
    harnessStageFile(h, "a.txt", "a\n");
    const before = head();
    for (const args of [["--amend"], ["--fix", "HEAD~1"], ["--reword", "HEAD~1", "--file", messageFile("fix: one\n")]]) {
      const r = run(...args, "--push");
      expect(r.status).toBe(1);
      expect(r.out).toContain("would need force");
      expect(head()).toBe(before);
    }
    expect(git("branch", "--list", "backup/*")).toBe("");

    expect(run("--amend").status).toBe(0);
    const r = run("--push");
    expect(r.status).toBe(1);
    expect(r.out).toContain("would need force");
    expect(remote("42-work")).toBe(before);
  });

  it("names every commit it publishes, and refuses WIP snapshots among them", () => {
    harnessSeedCommit(h, "feat: earlier", "one.txt");
    harnessStageFile(h, "a.txt", "a\n");
    expect(run("--file", messageFile("feat: a\n"), "--push", "--dry-run").out).toMatch(/would publish, before the new commit[^\n]*\n {2}\w+ feat: earlier\n/);
    expect(run("feat: a", "--push").out).toMatch(/pushing to origin\/42-work:\n {2}\w+ feat: earlier\n {2}\w+ feat: a\n/);
    const published = remote("42-work");

    harnessSeedCommit(h, "WIP: junk", "two.txt");
    harnessSeedCommit(h, "feat: later", "three.txt");
    expect(run("--push", "--dry-run").status).toBe(1);
    harnessStageFile(h, "b.txt", "b\n");
    const before = head();
    const r = run("feat: b", "--push");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/WIP snapshots[\s\S]*WIP: junk/);
    expect([head(), remote("42-work")]).toEqual([before, published]);
  });

  it("counts a commit that is only on another ticket's remote branch, and refuses before an amend", () => {
    harnessSeedCommit(h, "WIP: half", "one.txt");
    git("push", "-q", "origin", "42-work");
    git("checkout", "-q", "-b", "43-next");
    harnessSeedCommit(h, "feat: next", "two.txt");
    expect(run("--push").out).toMatch(/WIP snapshots[\s\S]*WIP: half/);
    harnessStageFile(h, "b.txt", "b\n");
    const before = head();
    expect(run("--amend", "--push").out).toMatch(/WIP: half[\s\S]*nothing was changed/);
    expect([head(), remote("43-next")]).toEqual([before, ""]);
    // The snapshot itself gets a real message.
    git("checkout", "-q", "-B", "44-other", "HEAD~1");
    expect(run("--amend", "--file", messageFile("feat: whole\n"), "--push").status).toBe(0);
    expect(remote("44-other")).toBe(head());
  });

  it("--push --dry-run names what would go, and pushes nothing", () => {
    harnessSeedCommit(h, "feat: one", "one.txt");
    const r = run("--push", "--dry-run");
    expect([r.status, r.out]).toEqual([0, expect.stringMatching(/would publish to origin\/42-work:\n {2}\w+ feat: one\n/) as string]);
    expect(remote("42-work")).toBe("");
    run("--push");
    expect(run("--push", "--dry-run").out).toContain("nothing to push");
  });

  it("pushes a rewrite of commits that were never pushed", () => {
    harnessSeedCommit(h, "feat: one", "one.txt");
    expect(run("--push").status).toBe(0);
    harnessSeedCommit(h, "feat: two", "two.txt");
    harnessSeedCommit(h, "feat: three", "three.txt");
    harnessStageFile(h, "two.txt", "changed\n");
    expect(run("--fix", "HEAD~1", "--push").status).toBe(0);
    expect(run("--push").status).toBe(0);
    expect(remote("42-work")).toBe(head());
  });
});
