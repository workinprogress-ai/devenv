// `--fix`: the guided repair of a promotion that stops, driven through its real
// prompts against a throwaway origin.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createChannelFixture, type ChannelFixture } from "./harness/channel-promote-fixtures.ts";
import { drivePty, type Answer, type Key } from "./harness/pty.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "ts", "devenv-channel-promote.ts");
const CANARY = "channels/canary";
const BETA = "channels/beta";

let TMP = "";
let fx: ChannelFixture;
let original = "";

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), "chanfix-"));
  fx = createChannelFixture(join(TMP, "fx"));
  vi.stubEnv("HOME", join(TMP, "fx", "home"));
  for (const who of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${who}_NAME`, "t");
    vi.stubEnv(`GIT_${who}_EMAIL`, "t@example.test");
  }
  fx.git(["push", "-q", "origin", "master", `master:${BETA}`, `master:${CANARY}`]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(TMP, { recursive: true, force: true });
});

/** A commit picked to beta and then amended on canary: the builds differ. */
function amendedPick(): void {
  fx.checkout("canary-work", `origin/${CANARY}`);
  const sha = fx.commit("f.txt", "first\n", "feat: f\n\nChange-Id: IAmendedPick");
  fx.git(["push", "-q", "origin", `canary-work:${CANARY}`]);
  fx.checkout("beta-work", `origin/${BETA}`);
  fx.git(["cherry-pick", "-x", sha]);
  fx.git(["push", "-q", "origin", `beta-work:${BETA}`]);
  fx.checkout("canary-work");
  writeFileSync(join(fx.clone, "f.txt"), "amended\n");
  fx.git(["commit", "-q", "-a", "--amend", "--no-edit"]);
  fx.git(["push", "-q", "-f", "origin", `canary-work:${CANARY}`]);
  fx.checkout("master");
  original = fx.originTip(CANARY);
}

/** A commit only beta has, in a file of its own. */
function betaHotfix(): void {
  fx.checkout("hotfix-work", `origin/${BETA}`);
  fx.commit("only.txt", "keep\n", "fix: beta only");
  fx.git(["push", "-q", "origin", `hotfix-work:${BETA}`]);
  fx.checkout("master");
}

const repairBranches = (): string => fx.git(["for-each-ref", "--format=%(refname:short)", "refs/heads/repair/"]).out.trim();

const at = (prompt: string) => (...keys: Key[]): Answer => ({ prompt, keys });
const repair = at("Repair it?");
const whichFiles = at("Which files should canary have?");
const firstLine = at("First line of the new commit");
const betaChanges = at(`Is it right for ${BETA} to change in those files?`);
const push = at(`Push ${CANARY}?`);
const resolved = at("Continue when the files are resolved");
const edited = at("Continue when the files are as you want them");

const run = (keys: Answer[]): Promise<{ status: number; out: string }> =>
  drivePty("node", [SCRIPT, "canary", "beta", "--fix"], { keys, cwd: fx.clone, timeoutMs: 80_000 });

/** The one folder the tool made for the user to work in. */
function workFolder(scratch: string, prefix: string): string {
  const names = readdirSync(scratch).filter((n) => n.startsWith(prefix));
  expect(names).toHaveLength(1);
  return join(scratch, names[0] ?? "");
}
const local = (ref: string): string => fx.git(["rev-parse", "--verify", "--quiet", ref]).out.trim();
const backupName = (): string => `backup/canary-${original.slice(0, 12)}`;

describe("--fix", () => {
  it("rewrites only canary, after a backup, so that the promotion fast-forwards", async () => {
    amendedPick();
    const beta = fx.originTip(BETA);
    const head = fx.git(["symbolic-ref", "HEAD"]).out;

    const r = await run([repair("y"), whichFiles("r"), push("y")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("paired, but not the same patch:");
    expect(r.out).toContain("Repaired: channels/canary");
    expect(r.out).toContain("Restore (before you promote):");
    expect(r.out).toContain("devenv-channel-promote canary beta --push");
    expect(fx.originTip(BETA)).toBe(beta);
    expect(fx.originTip(CANARY)).toBe(beta);
    expect(local(backupName())).toBe(original);
    expect(fx.git(["symbolic-ref", "HEAD"]).out).toBe(head);

    const restore = /git push (--force-with-lease=\S+) origin (\S+)/.exec(r.out);
    expect(fx.git(["push", "-q", restore?.[1] ?? "", "origin", restore?.[2] ?? ""]).status).toBe(0);
    expect(fx.originTip(CANARY)).toBe(original);
  });

  it.each<[string, Answer[], boolean]>([
    ["consent is not given", [repair("r")], false],
    ["Quit is chosen", [repair("y"), whichFiles("d", "d", "d", "r")], true],
    ["the push is not confirmed", [repair("y"), whichFiles("r"), push("r")], true],
  ])("changes nothing on origin when %s", async (_when, keys, backedUp) => {
    amendedPick();
    const refs = fx.git(["for-each-ref"], fx.origin).out;
    const r = await run(keys);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("nothing was changed on origin");
    expect(fx.git(["for-each-ref"], fx.origin).out).toBe(refs);
    expect(local(backupName())).toBe(backedUp ? original : "");
    expect(r.out.includes("Push it, if")).toBe(keys.length === 3);
    expect(r.out.includes("Restore after that")).toBe(keys.length === 3);
  });

  it("asks only about the push when beta gets no different file", async () => {
    amendedPick();
    betaHotfix();
    const r = await run([repair("y"), whichFiles("r"), push("y")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Repaired: channels/canary");
    expect(r.out).not.toContain("changes these files on");
    expect(repairBranches()).toBe("");
  });

  it("does not overwrite a source that moved meanwhile", async () => {
    amendedPick();
    // Move canary on the origin at the moment the backup branch is made.
    const tree = fx.git(["rev-parse", `${original}^{tree}`]).out.trim();
    const newer = fx.git(["commit-tree", tree, "-p", original, "-m", "feat: meanwhile"]).out.trim();
    fx.git(["push", "-q", "origin", `${newer}:refs/heads/parked`]);
    const hook = join(fx.clone, ".git", "hooks", "reference-transaction");
    writeFileSync(hook, `#!/bin/sh\n[ "$1" = committed ] && grep -q refs/heads/backup/ && git -C "${fx.origin}" update-ref refs/heads/${CANARY} ${newer}\nexit 0\n`);
    chmodSync(hook, 0o755);

    const r = await run([repair("y"), whichFiles("r"), push("y")]);
    expect(r.status, r.out).toBe(4);
    expect(r.out).toContain("push refused");
    expect(fx.originTip(CANARY)).toBe(newer);
    const kept = /kept on the local branch (repair\/canary-[0-9a-f]{12})\./.exec(r.out)?.[1] ?? "";
    expect(local(kept)).not.toBe("");
    expect(r.out).toContain(`origin ${kept}:refs/heads/${CANARY}`);
    expect(r.out).toContain(`origin ${backupName()}:refs/heads/${CANARY}`);
  });
});

describe("--fix at a conflict", () => {
  let scratch = "";

  /** canary and a beta hotfix edit the same file: applying one on the other conflicts. */
  function conflicting(): void {
    fx.checkout("canary-work", `origin/${CANARY}`);
    fx.commit("base", "canary\n", "feat: canary edit\n\nChange-Id: ICanaryEdit");
    fx.git(["push", "-q", "origin", `canary-work:${CANARY}`]);
    fx.checkout("beta-work", `origin/${BETA}`);
    fx.commit("base", "hotfix\n", "fix: beta hotfix");
    fx.git(["push", "-q", "origin", `beta-work:${BETA}`]);
    fx.checkout("master");
    original = fx.originTip(CANARY);
    scratch = join(TMP, "tmp");
    mkdirSync(scratch);
    vi.stubEnv("TMPDIR", scratch);
  }

  /** Resolve the conflict while the tool waits for it, then continue. */
  const resolveAs = (content: string, unadded?: string, file = "base"): Answer => ({
    ...resolved("r"),
    before: () => {
      const dir = workFolder(scratch, "channel-replay-");
      expect(fx.git(["diff", "--name-only", "--diff-filter=U"], dir).out.trim()).toBe(file);
      writeFileSync(join(dir, file), content);
      if (unadded !== undefined) writeFileSync(join(dir, unadded), "new\n");
      expect(fx.git(["add", file], dir).status).toBe(0);
    },
  });

  const worktrees = (): number => fx.git(["worktree", "list"]).out.trim().split("\n").length;

  it("goes on with the resolved commit, keeping its message and author", async () => {
    conflicting();
    const r = await run([repair("y"), resolveAs("both\n"), whichFiles("r"), betaChanges("y"), push("y")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Conflict applying");
    const tip = fx.originTip(CANARY);
    expect(fx.git(["show", `${tip}:base`], fx.origin).out).toBe("both\n");
    expect(fx.git(["log", "-1", "--format=%an %ad|%B", tip], fx.origin).out).toBe(fx.git(["log", "-1", "--format=%an %ad|%B", original]).out);
    expect(fx.git(["rev-parse", `${tip}^`], fx.origin).out.trim()).toBe(fx.originTip(BETA));
    expect(worktrees()).toBe(1);
  });

  it("asks before beta loses its hotfix to a resolution, and No pushes nothing", async () => {
    conflicting();
    const refs = fx.git(["for-each-ref"], fx.origin).out;
    const r = await run([repair("y"), resolveAs("canary\n"), whichFiles("r"), betaChanges("r")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Not verified:");
    expect(r.out).toContain("changes these files on channels/beta: base");
    expect(fx.git(["for-each-ref"], fx.origin).out).toBe(refs);
    expect(fx.git(["show", `${repairBranches()}:base`]).out).toBe("canary\n");
  });

  it("asks when a hotfix that a rename moved would be replaced", async () => {
    const lines = (l: string): string => `1\n2\n3\n4\n5\n6\n7\n${l}\n9\n10\n`;
    const move = (): void => {
      fx.git(["mv", "x.txt", "y.txt"]);
      fx.git(["commit", "-q", "-m", "refactor: move\n\nChange-Id: IMove"]);
    };
    fx.checkout("work", "origin/master");
    fx.commit("x.txt", lines("8"), "chore: lines");
    fx.git(["push", "-q", "-f", "origin", "work:master", `work:${BETA}`, `work:${CANARY}`]);
    fx.checkout("beta-work", "work");
    fx.commit("x.txt", lines("hotfix"), "fix: beta only");
    move();
    fx.git(["push", "-q", "origin", `beta-work:${BETA}`]);
    fx.checkout("canary-work", "work");
    move();
    fx.commit("y.txt", lines("canary"), "feat: canary edit");
    fx.git(["push", "-q", "origin", `canary-work:${CANARY}`]);
    fx.checkout("master");
    original = fx.originTip(CANARY);
    scratch = join(TMP, "tmp");
    mkdirSync(scratch);
    vi.stubEnv("TMPDIR", scratch);
    const refs = fx.git(["for-each-ref"], fx.origin).out;

    const r = await run([repair("y"), resolveAs(lines("canary"), undefined, "y.txt"), whichFiles("r"), betaChanges("r")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("changes these files on channels/beta: y.txt");
    expect(fx.git(["for-each-ref"], fx.origin).out).toBe(refs);
  });

  it("does not take a new file that an ignore rule would leave behind", async () => {
    conflicting();
    writeFileSync(join(fx.clone, ".git", "info", "exclude"), "*.log\n");
    const r = await run([repair("y"), resolveAs("both\n", "extra.log"), resolved("d", "r")]);
    expect(r.out).toContain("untracked files");
    expect(r.out).toContain("extra.log");
    expect(fx.originTip(CANARY)).toBe(original);
  });

  it("goes on and prints the commit when the result cannot be kept on a branch", async () => {
    conflicting();
    fx.git(["branch", "repair", "master"]);
    const r = await run([repair("y"), resolveAs("both\n"), whichFiles("r"), betaChanges("r")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Could not create the branch repair/canary-");
    expect(r.out).toMatch(/The result is commit [0-9a-f]{40}\./);
  });

  it("does not go on while a new file is not added", async () => {
    conflicting();
    const r = await run([repair("y"), resolveAs("both\n", "extra.txt"), resolved("d", "r")]);
    expect(r.out).toContain("untracked files");
    expect(r.out).toContain("extra.txt");
    expect(fx.originTip(CANARY)).toBe(original);
  });

  it("does not go on while files are unmerged, and quitting removes the worktree", async () => {
    conflicting();
    const refs = fx.git(["for-each-ref"], fx.origin).out;
    const r = await run([repair("y"), resolved("r"), resolved("d", "r")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("still unmerged: base");
    expect(r.out).toContain("nothing was changed on origin");
    expect(fx.git(["for-each-ref"], fx.origin).out).toBe(refs);
    expect(worktrees()).toBe(1);
    expect(readdirSync(scratch).filter((n) => n.startsWith("channel-replay-"))).toEqual([]);
  });

  it("does not take a file that still has conflict markers", async () => {
    conflicting();
    const r = await run([repair("y"), resolveAs("<<<<<<< HEAD\nhotfix\n=======\ncanary\n>>>>>>> theirs\n"), resolved("d", "r")]);
    expect(r.out).toContain("conflict markers remain in: base");
    expect(fx.originTip(CANARY)).toBe(original);
  });
});

describe("--fix when the results differ", () => {
  const message = (ref: string): string => fx.git(["log", "-1", "--format=%B", ref], fx.origin).out;
  const content = (name: string): string => fx.git(["show", `${CANARY}:${name}`], fx.origin).out;

  /** Edit the files while the tool waits for it, then continue. */
  const editing = (scratch: string, edit: (dir: string) => void): Answer => ({
    ...edited("r"),
    before: () => edit(workFolder(scratch, "channel-edit-")),
  });

  it("adds canary's version as one new commit with its own Change-Id", async () => {
    amendedPick();
    const beta = fx.originTip(BETA);
    const r = await run([repair("y"), whichFiles("d", "r"), firstLine("r"), betaChanges("y"), push("y")]);
    expect(r.status, r.out).toBe(0);
    expect(content("f.txt")).toBe("amended\n");
    expect(fx.git(["rev-parse", `${CANARY}^`], fx.origin).out.trim()).toBe(beta);
    expect(message(CANARY)).toMatch(/^fix: keep canary's version when reconciling with beta\n\nDevenv-Action: nothing\nChange-Id: [0-9A-Za-z]{12}\n/);
    expect(message(CANARY)).not.toContain("IAmendedPick");
  });

  it("asks again for a first line without a type, and takes a typed one", async () => {
    amendedPick();
    const r = await run([repair("y"), whichFiles("d", "r"), firstLine("no type here"), firstLine("patch: canary wins"), betaChanges("y"), push("y")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Give a first line like");
    expect(message(CANARY).split("\n")[0]).toBe("patch: canary wins");
  });

  it("asks before an edit that deletes a file only beta has is pushed", async () => {
    amendedPick();
    betaHotfix();
    const refs = fx.git(["for-each-ref"], fx.origin).out;
    const scratch = join(TMP, "tmp");
    mkdirSync(scratch);
    vi.stubEnv("TMPDIR", scratch);
    const edit = editing(scratch, (dir) => {
      expect(existsSync(join(dir, "only.txt"))).toBe(true);
      rmSync(join(dir, "only.txt"));
    });
    const r = await run([repair("y"), whichFiles("d", "d", "r"), edit, firstLine("r"), betaChanges("r")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("changes these files on channels/beta: only.txt");
    expect(fx.git(["for-each-ref"], fx.origin).out).toBe(refs);
    expect(repairBranches()).toMatch(/^repair\/canary-/);
  });

  it("asks when two changes that look like one patch would be undone", async () => {
    // Identical blocks: an edit in the second and one in the first have the
    // same patch id.
    const k = "k\nk\nk\n";
    const blocks = (a: string, b: string): string => `h\n${k}${a}\n${k}m1\nm2\nm3\nm4\nm5\nm6\nm7\nm8\n${k}${b}\n${k}`;
    fx.checkout("work", "origin/master");
    fx.commit("dup", blocks("x", "x"), "chore: blocks");
    fx.git(["push", "-q", "-f", "origin", "work:master", `work:${BETA}`, `work:${CANARY}`]);
    fx.checkout("beta-work", "work");
    fx.commit("dup", blocks("x", "Z"), "fix: f\n\nChange-Id: IDup");
    fx.git(["push", "-q", "origin", `beta-work:${BETA}`]);
    fx.checkout("canary-work", "work");
    fx.commit("dup", blocks("Z", "x"), "fix: f\n\nChange-Id: IDup");
    fx.git(["push", "-q", "origin", `canary-work:${CANARY}`]);
    fx.checkout("master");
    const refs = fx.git(["for-each-ref"], fx.origin).out;

    const r = await run([repair("y"), whichFiles("d", "r"), firstLine("r"), betaChanges("r")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("changes these files on channels/beta: dup");
    expect(fx.git(["for-each-ref"], fx.origin).out).toBe(refs);
  });

  it("does not take a new file in the edit folder that an ignore rule would leave behind", async () => {
    amendedPick();
    writeFileSync(join(fx.clone, ".git", "info", "exclude"), "*.log\n");
    const scratch = join(TMP, "tmp");
    mkdirSync(scratch);
    vi.stubEnv("TMPDIR", scratch);
    const edit = editing(scratch, (dir) => {
      expect(existsSync(join(dir, "f.txt"))).toBe(true);
      writeFileSync(join(dir, "extra.log"), "new\n");
    });
    const r = await run([repair("y"), whichFiles("d", "d", "r"), edit, edited("d", "r")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("untracked files");
    expect(r.out).toContain("extra.log");
    expect(fx.originTip(CANARY)).toBe(original);
  });

  it("commits the user's edit of the files", async () => {
    amendedPick();
    const scratch = join(TMP, "tmp");
    mkdirSync(scratch);
    vi.stubEnv("TMPDIR", scratch);
    const edit = editing(scratch, (dir) => {
      expect(existsSync(join(dir, "f.txt"))).toBe(true);
      writeFileSync(join(dir, "f.txt"), "edited\n");
    });
    const r = await run([repair("y"), whichFiles("d", "d", "r"), edit, firstLine("r"), betaChanges("y"), push("y")]);
    expect(r.status, r.out).toBe(0);
    expect(content("f.txt")).toBe("edited\n");
    expect(message(CANARY)).toContain("fix: settle the files when reconciling canary with beta");
    expect(readdirSync(scratch).filter((n) => n.startsWith("channel-"))).toEqual([]);
  });
});

describe("--fix, then the promotion", () => {
  /** A commit picked to beta with a hand-resolved content. */
  function resolvedPick(): void {
    fx.checkout("canary-work", `origin/${CANARY}`);
    const sha = fx.commit("f.txt", "first\n", "feat: f");
    fx.git(["push", "-q", "origin", `canary-work:${CANARY}`]);
    fx.checkout("beta-work", `origin/${BETA}`);
    fx.commit("f.txt", "resolved\n", `feat: f\n\n(cherry picked from commit ${sha})`);
    fx.git(["push", "-q", "origin", `beta-work:${BETA}`]);
    fx.checkout("master");
    original = fx.originTip(CANARY);
  }

  const promote = (): { status: number; out: string } => {
    const r = spawnSync("node", [SCRIPT, "canary", "beta", "--push"], { cwd: fx.clone, encoding: "utf8", env: process.env });
    return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
  };

  const choices: [string, Answer[], string][] = [
    ["keep", [repair("y"), whichFiles("r"), push("y")], "beta"],
    ["canary's version", [repair("y"), whichFiles("d", "r"), firstLine("r"), betaChanges("y"), push("y")], "canary"],
    ["an edit that changes nothing", [repair("y"), whichFiles("d", "d", "r"), edited("r"), push("y")], "beta"],
  ];
  const picks: [string, () => void, Record<string, string>][] = [
    ["an amended pick", amendedPick, { beta: "first\n", canary: "amended\n" }],
    ["a hand-resolved pick", resolvedPick, { beta: "resolved\n", canary: "first\n" }],
  ];

  it.each(picks.flatMap(([what, build, sides]) => choices.map(([choice, keys, side]) => ({ what, choice, build, keys, expected: sides[side] }))))(
    "goes through after $what is repaired with $choice",
    async ({ build, keys, expected }) => {
      build();
      const beta = fx.originTip(BETA);
      const stopped = promote();
      expect(stopped.status).toBe(4);
      expect(stopped.out).toContain("devenv-channel-promote canary beta --fix");

      const r = await run(keys);
      expect(r.status, r.out).toBe(0);
      expect(fx.originTip(BETA)).toBe(beta);
      expect(fx.git(["symbolic-ref", "--short", "HEAD"]).out.trim()).toBe("master");

      const after = promote();
      expect(after.status, after.out).toBe(0);
      expect(after.out).not.toContain("(reconcile)");
      expect(fx.originTip(BETA)).toBe(fx.originTip(CANARY));
      expect(fx.git(["show", `${BETA}:f.txt`], fx.origin).out).toBe(expected);
    },
  );

  it("points at --fix on a conflict, but not where --fix cannot help", () => {
    amendedPick();
    fx.git(["tag", "v-canary", original]);
    fx.git(["push", "-q", "origin", "v-canary"]);
    const tagged = promote();
    expect(tagged.out).toContain("would orphan these tags");
    expect(tagged.out).not.toContain("--fix");
    fx.git(["push", "-q", "origin", "--delete", "v-canary"]);
    fx.git(["tag", "-d", "v-canary"]);

    fx.checkout("beta-work");
    fx.commit("base", "hotfix\n", "fix: beta hotfix");
    fx.git(["push", "-q", "origin", `beta-work:${BETA}`]);
    fx.checkout("canary-work");
    fx.commit("base", "canary\n", "feat: canary edit");
    fx.git(["push", "-q", "origin", `canary-work:${CANARY}`]);
    fx.checkout("master");
    const conflict = promote();
    expect(conflict.out).toContain("conflicts at");
    expect(conflict.out).toContain("--fix");
  });
});

describe("--fix when only the check conflicts", () => {
  it("offers no version of canary's, and keeps what would ship", async () => {
    const ten = (second: string): string => `l1\n${second}\n${"l\n".repeat(8)}`;
    fx.checkout("work", "master");
    fx.commit("t.txt", ten("l2"), "feat: ten lines");
    fx.git(["push", "-q", "-f", "origin", "work:master", `work:${BETA}`, `work:${CANARY}`]);
    fx.checkout("beta-work", "work");
    fx.commit("t.txt", ten("hot"), "fix: hotfix");
    fx.git(["revert", "--no-edit", "HEAD"]);
    fx.git(["push", "-q", "origin", `beta-work:${BETA}`]);
    fx.checkout("canary-work", "work");
    fx.commit("t.txt", ten("TWO"), "feat: two");
    fx.git(["push", "-q", "origin", `canary-work:${CANARY}`]);
    fx.checkout("master");

    const r = await run([repair("y"), whichFiles("r"), betaChanges("y"), push("y")]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("only beta has onto canary conflicts at");
    expect(r.out).toContain("Not verified:");
    expect(r.out).toContain("What would ship, compared with now:");
    expect(r.out).not.toContain("canary's version");
    expect(fx.git(["show", `${CANARY}:t.txt`], fx.origin).out).toBe(ten("TWO"));
  });
});
