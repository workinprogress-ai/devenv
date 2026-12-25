// The toolbox lock against a real temporary tree: which entries lose their write bit, that unlock gives back only
// the owner bit, that writers take turns, nest and relock when their work fails, and how a stale lock is cleared.
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  HELD_ENV,
  LockBusyError,
  clearStaleLock,
  finalLock,
  forceLock,
  lockStatus,
  lockTrees,
  lockUnlessUserUnlocked,
  releaseWriterLock,
  stateDir,
  takeWriterLock,
  takeWriterLockSync,
  NOTICE_AFTER_MS,
  POLL_MS,
  targetsToolbox,
  treeStatus,
  writablePaths,
  unlockTrees,
  userLock,
  userUnlock,
  userUnlockTime,
  withUnlocked,
  withUnlockedSync,
  writeToolbox,
  writeToolboxSync,
  type LockIo,
} from "../../lib/domain/guard-lock.ts";

let root: string;
let outside: string;

const mode = (p: string): number => statSync(p).mode & 0o7777;
const writable = (p: string): boolean => (mode(p) & 0o222) !== 0;

function put(path: string, body = "x", m = 0o644): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, m);
}

/** A fake process: its own environment and pid, no real waiting. */
function io(pid: number, alive: number[] = [pid], env: Record<string, string | undefined> = {}, t = { now: 1000 }): LockIo {
  return {
    pid,
    env,
    now: () => t.now,
    sleep: () => new Promise((resolve) => setImmediate(resolve)),
    alive: (p) => alive.includes(p),
  };
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "guard-lock-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "guard-lock-out-")));
  put(join(root, "tools", "ts", "tool.ts"), "code", 0o755);
  put(join(root, "tools", "lib", "domain", "a.ts"));
  put(join(root, "tools", "cache", "c.json"));
  put(join(root, "tools", "custom", "mine.ts"));
  put(join(root, "tools", "stub"));
  put(join(root, "copilot", "skills", "s", "SKILL.md"));
  put(join(root, "copilot", "knowledge", "k.md"));
  put(join(root, "copilot", "knowledge", ".git", "HEAD"));
  put(join(root, "copilot", "knowledge", "sub", ".git", "x"));
  put(join(root, "copilot", "engineering", "e.md"));
  put(join(root, "copilot", "copilot-rules.md"));
  // Setup pre-creates the runtime directories; the lock tool never does, and a locked root could not.
  mkdirSync(join(root, ".runtime"), { recursive: true });
  put(join(outside, "target.txt"));
  symlinkSync(outside, join(root, "tools", "lib", "link"));
});

afterEach(() => {
  for (const dir of [root, outside]) {
    // The tree is locked in most tests; open it so the cleanup can remove it.
    try {
      unlockTrees(dir);
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

describe("lock and unlock", () => {
  it("removes every write bit in the set and keeps execute bits", () => {
    const tally = lockTrees(root);
    expect(tally.failed).toEqual([]);
    expect(mode(join(root, "tools", "ts", "tool.ts"))).toBe(0o555);
    expect(writable(join(root, "tools", "ts"))).toBe(false);
    expect(writable(join(root, "copilot", "skills", "s", "SKILL.md"))).toBe(false);
    expect(writable(join(root, "copilot", "engineering", "e.md"))).toBe(false);
  });

  it("leaves the unlocked directories, top-level stubs and rules files writable", () => {
    lockTrees(root);
    expect(writable(join(root, "tools", "cache", "c.json"))).toBe(true);
    expect(writable(join(root, "tools", "custom", "mine.ts"))).toBe(true);
    expect(writable(join(root, "tools", "stub"))).toBe(true);
    expect(writable(join(root, "copilot", "copilot-rules.md"))).toBe(true);
  });

  it("skips .git directly under an import root and locks a .git anywhere else", () => {
    lockTrees(root);
    expect(writable(join(root, "copilot", "knowledge", ".git", "HEAD"))).toBe(true);
    expect(writable(join(root, "copilot", "knowledge", "sub", ".git", "x"))).toBe(false);
  });

  it("never follows a symbolic link", () => {
    lockTrees(root);
    expect(writable(join(outside, "target.txt"))).toBe(true);
    expect(writable(outside)).toBe(true);
  });

  it("is idempotent", () => {
    lockTrees(root);
    expect(lockTrees(root).changed).toBe(0);
    unlockTrees(root);
    expect(unlockTrees(root).changed).toBe(0);
  });

  it("restores the owner write bit only", () => {
    const file = join(root, "tools", "ts", "tool.ts");
    chmodSync(file, 0o775);
    lockTrees(root);
    unlockTrees(root);
    expect(mode(file)).toBe(0o755);
  });

  it("keeps the sticky and setgid bits", () => {
    const dir = join(root, "tools", "ts");
    chmodSync(dir, 0o2755);
    lockTrees(root);
    expect(mode(dir) & 0o7000).toBe(0o2000);
  });

  it("follows a hardlink: both names share one mode", () => {
    const linked = join(root, "linked.md");
    linkSync(join(root, "copilot", "skills", "s", "SKILL.md"), linked);
    lockTrees(root);
    expect(writable(linked)).toBe(false);
  });

  it("does nothing for a tree root that is a symbolic link", () => {
    const real = join(outside, "skills-real");
    put(join(real, "s", "SKILL.md"));
    const other = realpathSync(mkdtempSync(join(tmpdir(), "guard-lock-link-")));
    mkdirSync(join(other, "copilot"), { recursive: true });
    symlinkSync(real, join(other, "copilot", "skills"));
    lockTrees(other);
    expect(writable(join(real, "s", "SKILL.md"))).toBe(true);
    unlockTrees(other);
    rmSync(other, { recursive: true, force: true });
  });
});

describe("status", () => {
  it("reports locked, unlocked and mixed per tree", () => {
    const state = (tree: string): string | undefined => treeStatus(root).find((t) => t.tree.endsWith(tree))?.state;
    expect(state("tools/ts")).toBe("unlocked");
    lockTrees(root);
    expect(state("tools/ts")).toBe("locked");
    chmodSync(join(root, "tools", "ts", "tool.ts"), 0o755);
    expect(state("tools/ts")).toBe("mixed");
  });

  it("shows the marker and a lock directory with its holder", async () => {
    const me = io(11);
    await takeWriterLock(root, me, 0);
    userUnlock(root, io(11, [11], {}, { now: 5 }));
    const s = lockStatus(root, io(99, [11]));
    expect(s.marker).toBe(5);
    expect(s.lock).toEqual({ present: true, holder: { pid: 11, started: 1000 }, alive: true });
    expect(lockStatus(root, io(99, [])).lock.alive).toBe(false);
  });
});

describe("withUnlocked", () => {
  it("opens the set for the work and relocks it afterwards, releasing the lock", async () => {
    lockTrees(root);
    const file = join(root, "tools", "ts", "tool.ts");
    const run = await withUnlocked(root, () => writable(file), { io: io(1), signals: false });
    expect(run.value).toBe(true);
    expect(run.joined).toBe(false);
    expect(writable(file)).toBe(false);
    expect(lockStatus(root, io(1)).lock.present).toBe(false);
  });

  it("relocks and releases when the work throws", async () => {
    lockTrees(root);
    await expect(
      withUnlocked(
        root,
        () => {
          throw new Error("boom");
        },
        { io: io(1), signals: false },
      ),
    ).rejects.toThrow("boom");
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
    expect(lockStatus(root, io(1)).lock.present).toBe(false);
  });

  it("restores the nesting token afterwards", async () => {
    const env: Record<string, string | undefined> = {};
    await withUnlocked(root, () => expect(env[HELD_ENV]).toBe("1:1000"), { io: io(1, [1], env), signals: false });
    expect(env[HELD_ENV]).toBeUndefined();
  });

  it("joins a nested writer whose token matches the live holder, with no relock of its own", async () => {
    lockTrees(root);
    const env: Record<string, string | undefined> = {};
    await withUnlocked(
      root,
      async () => {
        const inner = await withUnlocked(root, () => treeStatus(root).every((t) => t.state === "unlocked"), { io: io(2, [1, 2], env), signals: false });
        expect(inner.joined).toBe(true);
        expect(inner.value).toBe(true);
        // The inner writer left the set open: the outer one still owns the relock.
        expect(treeStatus(root).every((t) => t.state === "unlocked")).toBe(true);
      },
      { io: io(1, [1, 2], env), signals: false },
    );
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });

  it("does not join on a token whose holder is gone", async () => {
    const stale: Record<string, string | undefined> = { [HELD_ENV]: "7:900" };
    const run = await withUnlocked(root, () => 1, { io: io(2, [2], stale), signals: false });
    expect(run.joined).toBe(false);
  });

  it("leaves the set open while the user's unlock marker exists", async () => {
    lockTrees(root);
    userUnlock(root, io(1));
    await withUnlocked(root, () => undefined, { io: io(1), signals: false });
    expect(treeStatus(root).every((t) => t.state === "unlocked")).toBe(true);
    expect(userUnlockTime(root)).toBe(1000);
  });

  it("makes two writers take turns", async () => {
    lockTrees(root);
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = withUnlocked(
      root,
      async () => {
        order.push("a:start");
        await gate;
        order.push("a:end");
      },
      { io: io(1, [1, 2]), signals: false },
    );
    await new Promise((resolve) => setImmediate(resolve));
    const second = withUnlocked(root, () => order.push("b"), { io: io(2, [1, 2]), signals: false });
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual(["a:start"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["a:start", "a:end", "b"]);
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });

  it("gives up at the bound, naming a holder that is gone and the command that clears it", async () => {
    await takeWriterLock(root, io(5), 0);
    await expect(withUnlocked(root, () => 1, { io: io(6, [6]), boundMs: 400, signals: false })).rejects.toThrow(/pid 5 \(not running\).*lock --force/);
  });

  it("names a live holder and offers no clearing command", async () => {
    await takeWriterLock(root, io(5), 0);
    const err = await withUnlocked(root, () => 1, { io: io(6, [5, 6]), boundMs: 400, signals: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LockBusyError);
    expect((err as Error).message).toContain("held by pid 5");
    expect((err as Error).message).not.toContain("--force");
  });

  it("reports a lock directory with no holder", async () => {
    mkdirSync(join(stateDir(root), "writer.lock.d"), { recursive: true });
    await expect(withUnlocked(root, () => 1, { io: io(6), boundMs: 200, signals: false })).rejects.toThrow(/no holder is recorded/);
  });
});

describe("start-up and the user's commands", () => {
  it("clears a stale lock directory", async () => {
    await takeWriterLock(root, io(5), 0);
    clearStaleLock(root);
    expect(lockStatus(root, io(1)).lock.present).toBe(false);
  });

  it("final lock removes the user's marker first, then locks", async () => {
    userUnlock(root, io(1));
    const r = await finalLock(root, io(1), 0);
    expect(r.locked).toBe(true);
    expect(userUnlockTime(root)).toBeNull();
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });

  it("final lock leaves the closing to a running writer and names it", async () => {
    await takeWriterLock(root, io(5, [5]), 0);
    userUnlock(root, io(1));
    const r = await finalLock(root, io(1, [5]), 200);
    expect(r.locked).toBe(false);
    expect(r.message).toContain("pid 5");
    expect(userUnlockTime(root)).toBeNull();
  });

  it("final lock clears a writer that is no longer running, then locks", async () => {
    await takeWriterLock(root, io(5, []), 0);
    unlockTrees(root);
    const r = await finalLock(root, io(1), 0);
    expect(r.locked).toBe(true);
    expect(lockStatus(root, io(1)).lock.present).toBe(false);
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });

  it("final lock takes over from a writer that dies while it waits", async () => {
    await takeWriterLock(root, io(5, [5]), 0);
    unlockTrees(root);
    let polls = 0;
    const dying: LockIo = { ...io(1), alive: (p) => p === 1 || polls < 3, sleep: async () => void polls++ };
    const r = await finalLock(root, dying, 60_000);
    expect(r.locked).toBe(true);
    expect(polls).toBe(3);
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });

  it("an ordinary writer never takes over from one that is no longer running", async () => {
    await takeWriterLock(root, io(5, []), 0);
    expect((await takeWriterLock(root, io(6), 400)).kind).toBe("busy");
    expect(lockStatus(root, io(1)).lock.holder?.pid).toBe(5);
  });

  it("lock --force clears a stuck lock and the marker, then locks", async () => {
    await takeWriterLock(root, io(5, []), 0);
    userUnlock(root, io(1));
    await forceLock(root, io(1));
    expect(lockStatus(root, io(1)).lock.present).toBe(false);
    expect(userUnlockTime(root)).toBeNull();
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });

  it("plain lock removes the marker and waits for a live writer rather than closing under it", async () => {
    userUnlock(root, io(1));
    await userLock(root, io(1));
    expect(userUnlockTime(root)).toBeNull();
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });

  it("user unlock opens the set without taking the writer lock", async () => {
    lockTrees(root);
    await takeWriterLock(root, io(5, [5]), 0);
    userUnlock(root, io(1));
    expect(treeStatus(root).every((t) => t.state === "unlocked")).toBe(true);
    releaseWriterLock(root);
  });
});

describe("announcing a wait", () => {
  const held = async (holderAlive: boolean, sync: boolean): Promise<string[]> => {
    await takeWriterLock(root, io(5), 0);
    const said: string[] = [];
    const waiter = { ...io(6, holderAlive ? [5, 6] : [6]), notice: (m: string) => said.push(m) };
    if (sync) takeWriterLockSync(root, waiter, NOTICE_AFTER_MS + 2 * POLL_MS);
    else await takeWriterLock(root, waiter, NOTICE_AFTER_MS * 3);
    return said;
  };

  it.each([false, true])("says once who holds the lock (sync: %s)", async (sync) => {
    expect(await held(true, sync)).toEqual([expect.stringMatching(/^waiting for the toolbox lock \(held by pid 5\), up to \d+ s$/)]);
  });

  it("names the repair when the holder is gone", async () => {
    const said = await held(false, false);
    expect(said).toEqual([expect.stringContaining("(held by pid 5 (not running))")]);
    expect(said[0]).toContain("devenv-guard-lock lock --force");
  });

  it("stays silent for a short wait", async () => {
    await takeWriterLock(root, io(5), 0);
    const said: string[] = [];
    await takeWriterLock(root, { ...io(6, [5, 6]), notice: (m: string) => said.push(m) }, NOTICE_AFTER_MS);
    expect(said).toEqual([]);
  });
});

describe("lock ownership", () => {
  it("release with a token leaves a lock that another writer now holds", async () => {
    const first = await takeWriterLock(root, io(1), 50);
    expect(first.kind).toBe("took");
    // The first writer's lock is cleared (the user's --force, or a restart) and a second writer takes a fresh one.
    clearStaleLock(root);
    const second = await takeWriterLock(root, io(2, [2]), 50);
    expect(second.kind).toBe("took");
    releaseWriterLock(root, (first as { token: string }).token);
    expect(lockStatus(root, io(2, [2])).lock.present).toBe(true);
    releaseWriterLock(root, (second as { token: string }).token);
    expect(lockStatus(root, io(2, [2])).lock.present).toBe(false);
  });

  it("a release with a token is a no-op when the holder file is gone", async () => {
    const took = await takeWriterLock(root, io(1), 50);
    rmSync(join(stateDir(root), "writer.lock.d", "holder"));
    releaseWriterLock(root, (took as { token: string }).token);
    expect(lockStatus(root, io(1)).lock.present).toBe(true);
    clearStaleLock(root);
    expect(lockStatus(root, io(1)).lock.present).toBe(false);
  });

  it("a writer whose lock was cleared and retaken leaves the relock to the new holder", () => {
    lockTrees(root);
    withUnlockedSync(
      root,
      () => {
        clearStaleLock(root);
        expect(takeWriterLockSync(root, io(2, [1, 2]), 50).kind).toBe("took");
      },
      { io: io(1, [1, 2]) },
    );
    // The first writer did not close the set under the second, and did not delete the second's lock.
    expect(treeStatus(root).every((t) => t.state === "unlocked")).toBe(true);
    expect(lockStatus(root, io(2, [2])).lock.present).toBe(true);
  });

  it("status counts a group-writable file as not locked, as the drift check does", () => {
    lockTrees(root);
    chmodSync(join(root, "tools", "ts", "tool.ts"), 0o464);
    expect(treeStatus(root).some((t) => t.state !== "locked")).toBe(true);
  });

  it("removes a lock directory that has had no holder file for longer than a take needs", async () => {
    const dir = join(stateDir(root), "writer.lock.d");
    mkdirSync(dir, { recursive: true });
    const old = new Date(Date.now() - 60_000);
    utimesSync(dir, old, old);
    const took = await takeWriterLock(root, io(1), 50);
    expect(took.kind).toBe("took");
    releaseWriterLock(root, (took as { token: string }).token);
  });

  it("a writer joined inside another's section does not relock the set", async () => {
    const env: Record<string, string | undefined> = {};
    lockTrees(root);
    await withUnlocked(
      root,
      async () => {
        const run = await lockUnlessUserUnlocked(root, io(2, [1, 2], env));
        expect(run.tally.changed).toBe(0);
        expect(treeStatus(root).every((t) => t.state === "unlocked")).toBe(true);
      },
      { io: io(1, [1, 2], env), signals: false },
    );
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });
});

describe("withUnlockedSync", () => {
  it("relocks when the process exits through process.exit, and removes its exit listener otherwise", () => {
    lockTrees(root);
    const before = process.listenerCount("exit");
    withUnlockedSync(root, () => expect(process.listenerCount("exit")).toBe(before + 1), { io: io(1) });
    expect(process.listenerCount("exit")).toBe(before);
  });

  it("registers no signal handlers unless asked, since a blocked thread could never run them", () => {
    lockTrees(root);
    const before = process.listenerCount("SIGINT");
    withUnlockedSync(root, () => expect(process.listenerCount("SIGINT")).toBe(before), { io: io(1) });
    withUnlockedSync(root, () => expect(process.listenerCount("SIGINT")).toBe(before + 1), { io: io(1), signals: true });
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  it("opens the set for the work, relocks it and releases the lock", () => {
    lockTrees(root);
    const file = join(root, "tools", "ts", "tool.ts");
    const run = withUnlockedSync(root, () => writable(file), { io: io(1), signals: false });
    expect(run.value).toBe(true);
    expect(writable(file)).toBe(false);
    expect(lockStatus(root, io(1)).lock.present).toBe(false);
  });

  it("relocks when the work throws", () => {
    lockTrees(root);
    expect(() =>
      withUnlockedSync(
        root,
        () => {
          throw new Error("boom");
        },
        { io: io(1), signals: false },
      ),
    ).toThrow("boom");
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });

  it("joins a nested writer", () => {
    lockTrees(root);
    const env: Record<string, string | undefined> = {};
    withUnlockedSync(
      root,
      () => {
        const inner = withUnlockedSync(root, () => 1, { io: io(2, [1, 2], env), signals: false });
        expect(inner.joined).toBe(true);
        expect(treeStatus(root).every((t) => t.state === "unlocked")).toBe(true);
      },
      { io: io(1, [1, 2], env), signals: false },
    );
    expect(treeStatus(root).every((t) => t.state === "locked")).toBe(true);
  });

  it("waits for a lock held until the bound, then refuses", () => {
    void takeWriterLock(root, io(5, [5]), 0);
    expect(() => withUnlockedSync(root, () => 1, { io: io(6, [5, 6]), boundMs: 400, signals: false })).toThrow(LockBusyError);
  });
});

describe("writeToolbox", () => {
  const accepted = (): { ok: true; root: string } => ({ ok: true, root });
  const refused = { ok: false, reason: "clone" } as const;

  it("opens the set around the work", async () => {
    lockTrees(root);
    const file = join(root, "tools", "ts", "tool.ts");
    expect(await writeToolbox(accepted(), undefined, () => writable(file))).toBe(true);
    expect(writable(file)).toBe(false);
    expect(writeToolboxSync(accepted(), undefined, () => writable(file))).toBe(true);
    expect(writable(file)).toBe(false);
  });

  it("just runs the work for a refused root, another repository, or a toolbox with no locked trees", async () => {
    lockTrees(root);
    const file = join(root, "tools", "ts", "tool.ts");
    expect(await writeToolbox(refused, undefined, () => writable(file))).toBe(false);
    expect(writeToolboxSync(accepted(), outside, () => writable(file))).toBe(false);
    const empty = realpathSync(mkdtempSync(join(tmpdir(), "guard-lock-empty-")));
    expect(writeToolboxSync({ ok: true, root: empty }, undefined, () => "ran")).toBe("ran");
    expect(() => statSync(stateDir(empty))).toThrow();
    rmSync(empty, { recursive: true, force: true });
  });

  it("warns and carries on without the lock when its state directory cannot be created", async () => {
    rmSync(join(root, ".runtime"), { recursive: true });
    writeFileSync(join(root, ".runtime"), "");
    const warnings: string[] = [];
    expect(await writeToolbox(accepted(), undefined, () => "ran", (m) => warnings.push(m))).toBe("ran");
    expect(writeToolboxSync(accepted(), undefined, () => "ran", (m) => warnings.push(m))).toBe("ran");
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("continuing without the lock");
  });
});

describe("targetsToolbox", () => {
  it("matches the root and a symlink to it, and nothing else", () => {
    const link = join(outside, "alias");
    symlinkSync(root, link);
    expect(targetsToolbox(root, root)).toBe(true);
    expect(targetsToolbox(root, link)).toBe(true);
    expect(targetsToolbox(root, outside)).toBe(false);
  });
});

describe("the root and the extended folders", () => {
  beforeEach(() => {
    for (const rel of [".devcontainer/devcontainer.json", ".devcontainer/devcontainer-lock.json", ".husky/pre-commit", ".husky/_/husky.sh", ".host/h.txt", ".github/w.yml", ".vscode/s.json", "docs/d.md", "README.md", "package.json"]) {
      put(join(root, ...rel.split("/")));
    }
    for (const rel of ["repos/clone/f.txt", ".runtime/state/x", "tmp/t.txt", "playground/p.txt", "node_modules/m/i.js"]) put(join(root, ...rel.split("/")));
  });

  it("locks the six folders whole, except the excepted path", () => {
    lockTrees(root);
    for (const rel of [".devcontainer/devcontainer.json", ".devcontainer", ".husky/pre-commit", ".husky", ".host/h.txt", ".github/w.yml", ".vscode/s.json", "docs/d.md", "docs"]) {
      expect(writable(join(root, ...rel.split("/"))), rel).toBe(false);
    }
    expect(writable(join(root, ".husky", "_", "husky.sh"))).toBe(true);
    expect(writable(join(root, ".husky", "_"))).toBe(true);
    // The host's Dev Containers tooling rewrites this file in place; the folder around it stays locked.
    expect(writable(join(root, ".devcontainer", "devcontainer-lock.json"))).toBe(true);
    expect(writable(join(root, ".devcontainer"))).toBe(false);
  });

  it("locks the root directory and its files without touching the writable children", () => {
    lockTrees(root);
    for (const rel of [".", "README.md", "package.json"]) expect(writable(join(root, ...rel.split("/"))), rel).toBe(false);
    for (const rel of ["repos", "repos/clone/f.txt", ".runtime", ".runtime/state/x", "tmp", "tmp/t.txt", "playground/p.txt", "node_modules/m/i.js"]) {
      expect(writable(join(root, ...rel.split("/"))), rel).toBe(true);
    }
  });

  // Root bypasses the mode bits, so the refusals below cannot be observed as uid 0.
  it.skipIf(process.getuid?.() === 0)("refuses to add, rename or delete a root entry, yet leaves a writable child usable", () => {
    lockTrees(root);
    expect(() => writeFileSync(join(root, "NEW.md"), "x")).toThrow(/EACCES/);
    expect(() => mkdirSync(join(root, "newdir"))).toThrow(/EACCES/);
    expect(() => rmSync(join(root, "README.md"))).toThrow(/EACCES/);
    expect(() => writeFileSync(join(root, "README.md"), "y")).toThrow(/EACCES/);
    writeFileSync(join(root, "tmp", "t.txt"), "ok");
    mkdirSync(join(root, "tmp", "sub"));
  });

  it("restores only the owner write bit on the root and its files, and is idempotent", () => {
    chmodSync(root, 0o775);
    chmodSync(join(root, "README.md"), 0o664);
    lockTrees(root);
    expect(lockTrees(root).changed).toBe(0);
    unlockTrees(root);
    expect(unlockTrees(root).changed).toBe(0);
    expect(mode(root)).toBe(0o755);
    expect(mode(join(root, "README.md"))).toBe(0o644);
  });

  it("reports the root as one more group in the status, locked and unlocked", () => {
    lockTrees(root);
    const locked = treeStatus(root);
    expect(locked.find((t) => t.tree === root)?.state).toBe("locked");
    expect(locked.find((t) => t.tree.endsWith("docs"))?.state).toBe("locked");
    expect(locked.find((t) => t.tree.endsWith(".husky"))?.state).toBe("locked");
    expect(writablePaths(root)).toEqual([]);
    unlockTrees(root);
    expect(treeStatus(root).every((t) => t.state === "unlocked")).toBe(true);
    expect(writablePaths(root)).toContain(root);
  });

  it("writes through the writer wrapper with the root open, then locks it again", () => {
    lockTrees(root);
    const out = writeToolboxSync({ ok: true, root }, undefined, () => {
      writeFileSync(join(root, "NEW.md"), "made while open");
      return "done";
    });
    expect(out).toBe("done");
    expect(readFileSync(join(root, "NEW.md"), "utf8")).toBe("made while open");
    expect(writable(root)).toBe(false);
    expect(writable(join(root, "NEW.md"))).toBe(false);
  });
});
