// The lock tool's commands against a real temporary toolbox: unlock needs a terminal and the typed word, lock and
// status need neither, exec-unlocked runs the command with the set open and relocks, and a clone is refused.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lockTrees, takeWriterLock, treeStatus, unlockTrees, userUnlockTime, type LockIo } from "../../lib/domain/guard-lock.ts";
import { runGuardLock, type LockCtlIo } from "../../lib/domain/guard-lock-ctl.ts";

let root: string;
let outText = "";
let errText = "";

const writable = (p: string): boolean => (statSync(p).mode & 0o222) !== 0;
const allIn = (state: string): boolean => treeStatus(root).every((t) => t.state === state);

function lockIo(pid = 1, alive = [1]): LockIo {
  return { pid, env: {}, now: () => 1000, sleep: () => new Promise((r) => setImmediate(r)), alive: (p) => alive.includes(p) };
}

function ctl(over: Partial<LockCtlIo> = {}): LockCtlIo {
  return {
    hasTerminal: () => true,
    ask: () => "unlock",
    out: (t) => (outText += t),
    err: (t) => (errText += t),
    root: { ok: true, root },
    lockIo: lockIo(),
    run: async () => 0,
    ...over,
  };
}

const run = (sub: string | undefined, positionals: string[] = [], opts: { force?: boolean; repo?: string } = {}, io: LockCtlIo = ctl()): Promise<number> =>
  runGuardLock(sub, positionals, { force: opts.force === true, repo: opts.repo }, io);

beforeEach(() => {
  outText = errText = "";
  root = realpathSync(mkdtempSync(join(tmpdir(), "guard-lock-ctl-")));
  mkdirSync(join(root, "tools", "ts"), { recursive: true });
  writeFileSync(join(root, "tools", "ts", "t.ts"), "x");
  mkdirSync(join(root, "copilot", "skills"), { recursive: true });
  // Setup pre-creates the runtime directories; the lock tool never does, and a locked root could not.
  mkdirSync(join(root, ".runtime"), { recursive: true });
});

afterEach(() => {
  unlockTrees(root);
  rmSync(root, { recursive: true, force: true });
});

describe("usage", () => {
  it.each([
    ["no command", undefined, [], {}],
    ["an unknown command", "frobnicate", [], {}],
    ["arguments to lock", "lock", ["x"], {}],
    ["--force on status", "status", [], { force: true }],
    ["--repo on lock", "lock", [], { repo: "/x" }],
    ["exec-unlocked with no command", "exec-unlocked", [], {}],
  ] as const)("refuses %s with exit 2", async (_n, sub, positionals, opts) => {
    expect(await run(sub, [...positionals], opts)).toBe(2);
  });
});

describe("unlock", () => {
  it("opens the trees and records the marker after the typed word", async () => {
    lockTrees(root);
    expect(await run("unlock")).toBe(0);
    expect(allIn("unlocked")).toBe(true);
    expect(userUnlockTime(root)).toBe(1000);
  });

  it("refuses without a terminal and changes nothing", async () => {
    lockTrees(root);
    expect(await run("unlock", [], {}, ctl({ hasTerminal: () => false }))).toBe(1);
    expect(allIn("locked")).toBe(true);
    expect(userUnlockTime(root)).toBeNull();
  });

  it.each([["nope"], [""], [null]])("refuses the answer %j and changes nothing", async (answer) => {
    lockTrees(root);
    expect(await run("unlock", [], {}, ctl({ ask: () => answer }))).toBe(1);
    expect(allIn("locked")).toBe(true);
  });

  it("does not show the prompt when there is no terminal", async () => {
    let asked = false;
    await run("unlock", [], {}, ctl({ hasTerminal: () => false, ask: () => ((asked = true), "unlock") }));
    expect(asked).toBe(false);
  });
});

describe("lock and status", () => {
  it("locks without a terminal and clears the marker", async () => {
    await run("unlock");
    expect(await run("lock", [], {}, ctl({ hasTerminal: () => false }))).toBe(0);
    expect(allIn("locked")).toBe(true);
    expect(userUnlockTime(root)).toBeNull();
  });

  it("lock --force clears a writer lock whose holder is gone", async () => {
    await takeWriterLock(root, lockIo(5, []), 0);
    expect(await run("lock", [], { force: true })).toBe(0);
    expect(allIn("locked")).toBe(true);
  });

  it("status lists each tree, the marker and the writer lock", async () => {
    await run("unlock");
    await takeWriterLock(root, lockIo(5, []), 0);
    expect(await run("status", [], {}, ctl({ hasTerminal: () => false }))).toBe(0);
    expect(outText).toContain("unlocked");
    expect(outText).toContain("user unlock: since");
    expect(outText).toContain("held by pid 5");
    expect(outText).toContain("lock --force clears it");
  });
});

describe("a clone", () => {
  const refused = { ok: false, reason: "x is a clone under repos/" } as const;

  it("is refused by lock, unlock and status", async () => {
    for (const sub of ["lock", "unlock", "status"]) expect(await run(sub, [], {}, ctl({ root: refused }))).toBe(1);
    expect(errText).toContain("clone");
  });

  it("still runs the command of exec-unlocked", async () => {
    const seen: string[] = [];
    const code = await run("exec-unlocked", ["git", "pull"], {}, ctl({ root: refused, run: async (c, a) => (seen.push(c, ...a), 7) }));
    expect(code).toBe(7);
    expect(seen).toEqual(["git", "pull"]);
  });
});

describe("exec-unlocked", () => {
  it("runs the command with the trees open, relocks, and returns its status", async () => {
    lockTrees(root);
    const file = join(root, "tools", "ts", "t.ts");
    let during = false;
    const code = await run("exec-unlocked", ["sh", "-c", "x"], {}, ctl({ run: async () => ((during = writable(file)), 3) }));
    expect(during).toBe(true);
    expect(code).toBe(3);
    expect(allIn("locked")).toBe(true);
  });

  it("relocks when the command fails", async () => {
    lockTrees(root);
    expect(await run("exec-unlocked", ["false"], {}, ctl({ run: async () => 1 }))).toBe(1);
    expect(allIn("locked")).toBe(true);
  });

  it("runs the command with nothing unlocked when --repo is not the toolbox", async () => {
    lockTrees(root);
    const other = realpathSync(mkdtempSync(join(tmpdir(), "guard-lock-other-")));
    let during = true;
    const file = join(root, "tools", "ts", "t.ts");
    const code = await run("exec-unlocked", ["git", "pull"], { repo: other }, ctl({ run: async () => ((during = writable(file)), 0) }));
    rmSync(other, { recursive: true, force: true });
    expect(code).toBe(0);
    expect(during).toBe(false);
  });

  it("acts when --repo is the toolbox", async () => {
    lockTrees(root);
    const file = join(root, "tools", "ts", "t.ts");
    let during = false;
    await run("exec-unlocked", ["git", "pull"], { repo: root }, ctl({ run: async () => ((during = writable(file)), 0) }));
    expect(during).toBe(true);
  });

  it("exits 70 when the command succeeded but the relock was incomplete", async () => {
    lockTrees(root);
    const dir = join(root, "tools", "ts");
    const code = await run(
      "exec-unlocked",
      ["x"],
      {},
      ctl({
        run: async () => {
          // A directory the relock cannot read: its entries cannot be walked.
          chmodSync(dir, 0o000);
          return 0;
        },
      }),
    );
    chmodSync(dir, 0o755);
    // Running as root, unreadable directories do not exist; the check only applies to a normal user.
    if (process.getuid?.() !== 0) {
      expect(code).toBe(70);
      expect(errText).toContain("relock was incomplete");
    }
  });

  it("reports a busy writer lock as a refusal", async () => {
    await takeWriterLock(root, lockIo(5, [5]), 0);
    expect(await run("exec-unlocked", ["x"], {}, ctl({ lockIo: { ...lockIo(6, [5, 6]), sleep: async () => undefined } }))).toBe(1);
  }, 30_000);
});
