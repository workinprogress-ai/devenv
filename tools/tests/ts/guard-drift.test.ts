// Drift detection against real temporary git checkouts: write bits left on, tracked files changed against HEAD,
// untracked files, the two copilot imports as their own checkouts, and git failures as notes.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkDrift, driftSummary, startReport } from "../../lib/domain/guard-drift.ts";
import { lockTrees, stateDir, unlockTrees, type LockIo } from "../../lib/domain/guard-lock.ts";

let root: string;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function put(path: string, body = "x"): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
}

function repoWith(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  for (const [name, body] of Object.entries(files)) put(join(dir, name), body);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "guard-drift-")));
  repoWith(root, {
    ".gitignore": "tools/guard/tiers.json\n",
    "tools/ts/t.ts": "code",
    "tools/guard/engine.ts": "engine",
    "tools/cache/c.json": "{}",
    "copilot/skills/s/SKILL.md": "skill",
  });
  mkdirSync(join(root, ".runtime"), { recursive: true });
  lockTrees(root);
});

afterEach(() => {
  unlockTrees(root);
  rmSync(root, { recursive: true, force: true });
});

describe("checkDrift", () => {
  it("reports nothing for a locked, unchanged toolbox", () => {
    const r = checkDrift(root);
    expect(r).toEqual({ writable: [], changed: [], untracked: [], notes: [] });
    expect(driftSummary(r)).toBe("");
  });

  it("lists entries that have a write bit, relative to the root", () => {
    unlockTrees(root);
    const r = checkDrift(root);
    expect(r.writable).toContain("tools/ts/t.ts");
    expect(r.writable).toContain("copilot/skills/s/SKILL.md");
    expect(driftSummary(r)).toMatch(/writable path/);
  });

  it("reports a tracked file that changed, and a deleted one", () => {
    unlockTrees(root);
    writeFileSync(join(root, "tools", "ts", "t.ts"), "edited");
    rmSync(join(root, "copilot", "skills", "s", "SKILL.md"));
    const r = checkDrift(root);
    expect(r.changed.sort()).toEqual(["copilot/skills/s/SKILL.md", "tools/ts/t.ts"]);
    expect(driftSummary(r)).toMatch(/2 file\(s\) changed against HEAD/);
  });

  it("reports an untracked file as information that does not make a summary", () => {
    unlockTrees(root);
    put(join(root, "tools", "ts", "new.ts"));
    lockTrees(root);
    const r = checkDrift(root);
    expect(r.untracked).toEqual(["tools/ts/new.ts"]);
    expect(driftSummary(r)).toBe("");
  });

  it("ignores ignored files, the unlocked directories and files outside the set", () => {
    unlockTrees(root);
    put(join(root, "tools", "guard", "tiers.json"), "{}");
    put(join(root, "tools", "cache", "c.json"), "changed");
    put(join(root, "playground", "notes.md"));
    lockTrees(root);
    const r = checkDrift(root);
    expect(r.changed).toEqual([]);
    expect(r.untracked).toEqual([]);
  });

  it("covers the root's own files: a changed or new one is reported, and the unlocked root is listed as writable", () => {
    unlockTrees(root);
    put(join(root, ".gitignore"), "changed\n");
    put(join(root, "NEW.md"));
    expect(checkDrift(root).writable).toContain(".");
    lockTrees(root);
    const r = checkDrift(root);
    expect(r.changed).toEqual([".gitignore"]);
    expect(r.untracked).toEqual(["NEW.md"]);
    expect(r.writable).toEqual([]);
  });

  it("takes a path with glob characters literally", () => {
    unlockTrees(root);
    put(join(root, "tools", "ts", "we*ird[1].ts"));
    lockTrees(root);
    expect(checkDrift(root).untracked).toEqual(["tools/ts/we*ird[1].ts"]);
  });

  it("checks each import against its own HEAD and leaves it out of the toolbox status", () => {
    repoWith(join(root, "copilot", "knowledge"), { "k.md": "k" });
    repoWith(join(root, "copilot", "engineering"), { "e.md": "e" });
    lockTrees(root);
    expect(checkDrift(root)).toMatchObject({ changed: [], untracked: [], notes: [] });
    unlockTrees(root);
    writeFileSync(join(root, "copilot", "knowledge", "k.md"), "edited");
    put(join(root, "copilot", "engineering", "extra.md"));
    lockTrees(root);
    const r = checkDrift(root);
    expect(r.changed).toEqual(["copilot/knowledge/k.md"]);
    expect(r.untracked).toEqual(["copilot/engineering/extra.md"]);
  });

  it("makes a note of an import that is not a git checkout", () => {
    put(join(root, "copilot", "knowledge", "k.md"));
    lockTrees(root);
    const r = checkDrift(root);
    expect(r.notes).toEqual(["copilot/knowledge is not a git checkout, so its changes against HEAD were not checked"]);
  });

  it("makes a note when the toolbox is not a git checkout", () => {
    const bare = realpathSync(mkdtempSync(join(tmpdir(), "guard-drift-nogit-")));
    put(join(bare, "tools", "ts", "t.ts"));
    const r = checkDrift(bare, () => null);
    expect(r.notes.length).toBeGreaterThan(0);
    expect(r.notes[0]).toContain("not a git checkout");
    rmSync(bare, { recursive: true, force: true });
  });

  it("makes a note, not a failure, when git status fails", () => {
    const r = checkDrift(root, (_cwd, args) => (args[0] === "status" ? null : "true\n"));
    expect(r.notes[0]).toContain("git status failed");
    expect(r.changed).toEqual([]);
  });
});

describe("startReport", () => {
  const BANNER = "THE TOOLBOX IS NOT LOCKED";
  let slept: number;
  let alive: boolean;
  let onSleep: () => void;
  const io = (): LockIo => ({
    pid: 1,
    env: {},
    now: () => 5,
    alive: () => alive,
    sleep: async (ms) => {
      slept += ms;
      onSleep();
    },
  });
  const holder = (): string => join(stateDir(root), "writer.lock.d", "holder");

  beforeEach(() => {
    slept = 0;
    alive = true;
    onSleep = () => {};
  });

  it("has nothing to say about a locked, unchanged toolbox, and does not wait", async () => {
    expect(await startReport(root, io(), 1000)).toBe("");
    expect(slept).toBe(0);
  });

  it("warns loudly about an open toolbox, with the relock command", async () => {
    unlockTrees(root);
    const text = await startReport(root, io(), 1000);
    expect(text).toContain(BANNER);
    expect(text).toContain("devenv-guard-lock lock --force");
    expect(text).toContain("the toolbox drifted");
    expect(text.split("\n").length).toBeGreaterThan(5);
  });

  it("warns loudly about a single writable file", async () => {
    chmodSync(join(root, "tools", "ts", "t.ts"), 0o644);
    expect(await startReport(root, io(), 1000)).toContain(BANNER);
  });

  it("keeps to one line for a changed file in a locked toolbox", async () => {
    unlockTrees(root);
    writeFileSync(join(root, "tools", "ts", "t.ts"), "edited");
    lockTrees(root);
    const text = await startReport(root, io(), 1000);
    expect(text).toMatch(/^guard-lock: the toolbox drifted: 1 file\(s\) changed against HEAD/);
    expect(text).not.toContain("\n");
  });

  it("waits for a running writer, and says nothing once it has locked the toolbox", async () => {
    unlockTrees(root);
    put(holder(), "77 5\n");
    onSleep = () => {
      if (slept < 600) return;
      lockTrees(root);
      rmSync(join(holder(), ".."), { recursive: true, force: true });
    };
    expect(await startReport(root, io(), 1000)).toBe("");
    expect(slept).toBe(600);
  });

  it("says one line when the writer is still running after the wait", async () => {
    unlockTrees(root);
    put(holder(), "77 5\n");
    const text = await startReport(root, io(), 1000);
    expect(slept).toBe(1000);
    expect(text).toContain("pid 77");
    expect(text).not.toContain(BANNER);
    expect(text).not.toContain("\n");
  });

  it("does not wait for a dead writer", async () => {
    unlockTrees(root);
    put(holder(), "77 5\n");
    alive = false;
    expect(await startReport(root, io(), 1000)).toContain(BANNER);
    expect(slept).toBe(0);
  });

  // The dead holder makes each look for a writer call alive(), so a test can act between the first look and the last.
  it("says one line when a writer appears during the check", async () => {
    unlockTrees(root);
    put(holder(), "77 5\n");
    let looks = 0;
    const text = await startReport(root, { ...io(), alive: () => ++looks > 1 }, 1000);
    expect(text).toContain("pid 77");
    expect(text).not.toContain(BANNER);
  });

  it("does not warn when a writer locked the toolbox during the check", async () => {
    unlockTrees(root);
    put(holder(), "77 5\n");
    let looks = 0;
    const text = await startReport(
      root,
      {
        ...io(),
        alive: () => {
          if (++looks === 2) lockTrees(root);
          return false;
        },
      },
      1000,
    );
    expect(text).toBe("");
    expect(looks).toBe(2);
  });
});
