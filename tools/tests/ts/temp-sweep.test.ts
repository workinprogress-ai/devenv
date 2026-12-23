// The stale temp sweep: each rule as a pure decision, the facts read from real files, the process view read from a
// fixture /proc, and the command run against temporary directories. The real /tmp and /var/tmp are never swept here.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IDLE_MS, decide, examine, readUse, startTicks, sudoLinks, sweepDir, type EntryFacts, type SweepContext, type SweepMode } from "../../lib/domain/temp-sweep.ts";
import { rmrf, tmpDir } from "./harness/index.ts";

const STEP = join(import.meta.dirname, "..", "..", "ts", "setup-steps", "temp-sweep.ts");
const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const BOOT = NOW - 48 * HOUR;
const uid = process.getuid?.() ?? 0;

const facts = (over: Partial<EntryFacts> = {}): EntryFacts => ({ owned: true, newestMs: BOOT - HOUR, hasSocket: false, unreadable: false, bytes: 0, ...over });
const ctx = (mode: SweepMode, over: Partial<SweepContext> = {}): SweepContext => ({ mode, nowMs: NOW, bootMs: BOOT, holderRunning: () => false, inUse: () => false, ...over });
const removes = (mode: SweepMode, name: string, f: Partial<EntryFacts> = {}, c: Partial<SweepContext> = {}): boolean => decide(name, `/tmp/${name}`, facts(f), ctx(mode, c)).remove;

let base = "";
beforeEach(() => {
  base = tmpDir("temp-sweep");
});
afterEach(() => rmrf(base));

describe("the decision", () => {
  it("at container start removes what predates it, and nothing newer", () => {
    expect(removes("boot", "old")).toBe(true);
    expect(removes("boot", "new", { newestMs: BOOT + 1 })).toBe(false);
    expect(removes("boot", "at the start, within the clock's rounding", { newestMs: BOOT - 2_000 })).toBe(false);
  });

  it("hourly removes what was untouched for 6 hours, and nothing younger", () => {
    expect(removes("idle", "old", { newestMs: NOW - IDLE_MS })).toBe(true);
    expect(removes("idle", "young", { newestMs: NOW - IDLE_MS + 1 })).toBe(false);
  });

  it("hourly never removes a socket or pipe; at container start a leftover one is dead", () => {
    expect(removes("idle", "agent", { hasSocket: true })).toBe(false);
    expect(removes("boot", "agent", { hasSocket: true })).toBe(true);
  });

  it.each(["boot", "idle"] as const)("%s keeps what is in use, not ours, or cannot be examined", (mode) => {
    expect(removes(mode, "x", {}, { inUse: (p) => p === "/tmp/x" })).toBe(false);
    expect(removes(mode, "x", { owned: false })).toBe(false);
    expect(removes(mode, "x", { unreadable: true })).toBe(false);
  });

  it.each([".X11-unix", ".ICE-unix", ".X0-lock", "dbus-abc", "vscode-ipc-1.sock", "vscd-session-1.sock", "dockerd.log", "session-reaper.log", "runc-heal.log", "runc-heal.lock"])("always keeps %s", (name) => {
    expect(removes("boot", name)).toBe(false);
    expect(removes("idle", name)).toBe(false);
  });

  it("hourly leaves the entries of a running program to the next container start", () => {
    const running = { holderRunning: (name: string) => name === "claude-1000" };
    expect(removes("idle", "claude-1000", {}, running)).toBe(false);
    expect(removes("boot", "claude-1000", {}, running)).toBe(true);
  });
});

describe("the facts about an entry", () => {
  const old = new Date(NOW - 1000 * HOUR);

  it("take the newest file inside, not the directory's own date", () => {
    mkdirSync(join(base, "d", "deep"), { recursive: true });
    writeFileSync(join(base, "d", "deep", "f"), "x");
    utimesSync(join(base, "d", "deep", "f"), old, old);
    // The change time cannot be set back, which is the point: an unpacked old file still counts as new.
    expect(Date.now() - examine(join(base, "d"), uid).newestMs).toBeLessThan(60_000);
  });

  it("report a pipe or a socket anywhere inside", async () => {
    mkdirSync(join(base, "p"));
    expect(examine(join(base, "p"), uid).hasSocket).toBe(false);
    spawnSync("mkfifo", [join(base, "p", "pipe")]);
    expect(examine(join(base, "p"), uid).hasSocket).toBe(true);
    mkdirSync(join(base, "s"));
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(join(base, "s", "a.sock"), resolve));
    expect(examine(join(base, "s"), uid).hasSocket).toBe(true);
    server.close();
  });

  it("report another owner, and a directory that cannot be listed", () => {
    expect(examine(base, uid + 1).owned).toBe(false);
    mkdirSync(join(base, "closed", "in"), { recursive: true });
    chmodSync(join(base, "closed", "in"), 0o000);
    expect(examine(join(base, "closed"), uid).unreadable).toBe(true);
    chmodSync(join(base, "closed", "in"), 0o700);
  });

  it("do not follow a link", () => {
    mkdirSync(join(base, "target"));
    spawnSync("mkfifo", [join(base, "target", "pipe")]);
    symlinkSync(join(base, "target"), join(base, "link"));
    expect(examine(join(base, "link"), uid).hasSocket).toBe(false);
  });
});

describe("what running processes use", () => {
  /** A fixture /proc: process 1, this process (900) and process 7, whose files the test describes. */
  function proc(over: { fd?: string; cwd?: string; maps?: string; cmdline?: string; environ?: string; mountinfo?: string } = {}): string {
    const dir = join(base, "proc");
    const own = "1 0 0:5 / / rw - overlay o rw\n2 1 0:9 / /tmp rw - tmpfs t rw\n";
    mkdirSync(dir);
    writeFileSync(join(dir, "stat"), "cpu 1\nbtime 1000\n");
    for (const [pid, comm, ticks] of [["1", "init", 500], ["900", "node", 9000], ["7", "a) b (c", 2000]] as const) {
      mkdirSync(join(dir, pid, "fd"), { recursive: true });
      writeFileSync(join(dir, pid, "stat"), `${pid} (${comm}) S ${Array(18).fill("0").join(" ")} ${ticks} 0\n`);
      writeFileSync(join(dir, pid, "mountinfo"), own);
    }
    const p = join(dir, "7");
    if (over.fd) symlinkSync(over.fd, join(p, "fd", "3"));
    if (over.cwd) symlinkSync(over.cwd, join(p, "cwd"));
    for (const key of ["maps", "cmdline", "environ", "mountinfo"] as const) if (over[key] !== undefined) writeFileSync(join(p, key), over[key]);
    return dir;
  }
  const uses = (over: Parameters<typeof proc>[0], path = "/tmp/a"): boolean | undefined => readUse(proc(over), 900)?.inUse(path);

  it("dates the container start from process 1, not from the machine's boot", () => {
    expect(readUse(proc(), 900)?.bootMs).toBe(1000 * 1000 + 5000);
    expect(startTicks("7 (a) b (c) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 4242 0")).toBe(4242);
  });

  it("finds an open file", () => expect(uses({ fd: "/tmp/a/b/file" })).toBe(true));
  it("finds a deleted open file", () => expect(uses({ fd: "/tmp/a (deleted)" })).toBe(true));
  it("finds a working directory", () => expect(uses({ cwd: "/tmp/a" })).toBe(true));
  it("finds a mapped file", () => expect(uses({ maps: "7f00-7f01 r-xp 00000000 00:09 12     /tmp/a/lib.so\n" })).toBe(true));
  it("finds a path on a command line", () => expect(uses({ cmdline: "serve\0--root=/tmp/a\0" })).toBe(true));
  it("finds a path in an environment", () => expect(uses({ environ: "HOME=/h\0TMPDIR=/tmp/a\0" })).toBe(true));
  it("finds a directory mounted into another container", () => expect(uses({ mountinfo: "9 8 0:9 /a/data /data rw - tmpfs t rw\n" })).toBe(true));
  it("does not confuse a longer name, or the same path on another file system", () => {
    expect(uses({ fd: "/tmp/ab/file", cmdline: "x\0/tmp/a-b\0/tmp/a.b\0", mountinfo: "9 8 0:77 /a /data rw - ext4 t rw\n" })).toBe(false);
  });

  it("knows which programs that hold idle directories are running", () => {
    const use = readUse(proc({ cmdline: "/opt/native-binary/claude\0--resume\0" }), 900);
    expect(use?.holderRunning("claude-1000")).toBe(true);
    expect(use?.holderRunning("devcontainers-1")).toBe(false);
    expect(use?.holderRunning("other")).toBe(false);
  });

  it("counts what another user's processes have open, but not what the sweep itself has", () => {
    const dir = proc();
    const use = readUse(dir, 900, () => `${dir}/7/fd/3\t/tmp/a/log (deleted)\n${dir}/900/cwd\t/tmp/b\n`);
    expect(use?.inUse("/tmp/a")).toBe(true);
    expect(use?.inUse("/tmp/b")).toBe(false);
  });

  it.each([
    ["sudo refuses", { status: 1, signal: null, stdout: "" }, ""],
    ["sudo is missing", { error: Object.assign(new Error("x"), { code: "ENOENT" }), signal: null, stdout: null }, ""],
    ["the list is too long", { error: Object.assign(new Error("x"), { code: "ENOBUFS" }), signal: "SIGTERM", stdout: "/proc/1/cwd\t/" }, null],
    ["it takes too long", { error: Object.assign(new Error("x"), { code: "ETIMEDOUT" }), signal: "SIGTERM", stdout: "" }, null],
  ])("when %s, tells a short list from no list", (_name, result, expected) => {
    expect(sudoLinks((() => result) as never)).toBe(expected);
  });

  it("answers nothing when the other users' list was cut short", () => expect(readUse(proc(), 900, () => null)).toBeNull());

  it("answers nothing without a readable /proc", () => expect(readUse(join(base, "none"))).toBeNull());
});

describe("sweeping a directory", () => {
  // Everything is older than this "now", so only the rules under test decide.
  const later = (over: Partial<SweepContext> = {}): SweepContext => ctx("idle", { nowMs: Date.now() + 7 * HOUR, ...over });

  it("judges each Claude session on its own", () => {
    for (const p of ["proj/live", "proj/dead", "s/1"]) mkdirSync(join(base, "claude-1000", p), { recursive: true });
    sweepDir(base, uid, later({ inUse: (p) => p.endsWith("/live") }), false);
    expect(existsSync(join(base, "claude-1000", "proj", "live"))).toBe(true);
    expect(existsSync(join(base, "claude-1000", "proj", "dead"))).toBe(false);
    expect(existsSync(join(base, "claude-1000", "s", "1"))).toBe(false);
  });

  it("removes read-only trees and links, and never what a link points at", () => {
    const outside = tmpDir("sweep-outside");
    writeFileSync(join(outside, "keep"), "x");
    mkdirSync(join(base, "ro", "in"), { recursive: true });
    writeFileSync(join(base, "ro", "in", "f"), "x");
    symlinkSync(outside, join(base, "ro", "in", "link"));
    symlinkSync(outside, join(base, "top-link"));
    mkdirSync(join(base, "claude-1000"));
    symlinkSync(outside, join(base, "claude-1000", "group-link"));
    mkdirSync(join(outside, "group", "session"), { recursive: true });
    symlinkSync(outside, join(base, "claude-1001"));
    chmodSync(join(base, "ro", "in"), 0o500);
    chmodSync(join(base, "ro"), 0o500);
    sweepDir(base, uid, later(), false);
    expect(existsSync(join(base, "ro"))).toBe(false);
    expect(existsSync(join(base, "top-link"))).toBe(false);
    expect(existsSync(join(outside, "keep"))).toBe(true);
    expect(existsSync(join(outside, "group", "session"))).toBe(true);
    rmrf(outside);
  });

  it("removes nothing in a dry run and gives the same verdicts", () => {
    mkdirSync(join(base, "a"));
    writeFileSync(join(base, "vscode-x"), "");
    const planned = sweepDir(base, uid, later(), true);
    expect(planned.map((e) => [e.path, e.remove])).toEqual([[join(base, "a"), true], [join(base, "vscode-x"), false]]);
    expect(existsSync(join(base, "a"))).toBe(true);
    expect(sweepDir(base, uid, later(), false).map((e) => e.remove)).toEqual([true, false]);
  });
});

describe("an entry that changes while the sweep runs", () => {
  const later = (): SweepContext => ctx("idle", { nowMs: Date.now() + 7 * HOUR });
  const use = (inUse: boolean) => () => ({ bootMs: BOOT, holderRunning: () => false, inUse: () => inUse });

  it.each([
    ["came into use", use(true), "in use by a running process"],
    ["can no longer be checked", () => null, "the running processes cannot be read"],
  ])("is kept when it %s", (_name, refresh, reason) => {
    mkdirSync(join(base, "a"));
    expect(sweepDir(base, uid, later(), false, refresh)).toMatchObject([{ remove: false, reason }]);
    expect(existsSync(join(base, "a"))).toBe(true);
  });

  it("is removed when the second look agrees", () => {
    mkdirSync(join(base, "a"));
    sweepDir(base, uid, later(), false, use(false));
    expect(existsSync(join(base, "a"))).toBe(false);
  });
});

describe("the command", () => {
  // A sudo that refuses, as it does where a password is needed; the tests never run the real one.
  let bin = "";
  beforeEach(() => {
    bin = tmpDir("sweep-bin");
    writeFileSync(join(bin, "sudo"), "#!/bin/bash\nexit 1\n", { mode: 0o755 });
  });
  afterEach(() => rmrf(bin));
  const run = (...args: string[]): { status: number | null; stdout: string } => spawnSync(process.execPath, [STEP, ...args], { env: { ...process.env, DEVENV_TEMP_SWEEP_DIRS: base, PATH: `${bin}:${process.env["PATH"] ?? ""}` }, encoding: "utf8" });

  it("lists every entry with its verdict in a dry run, and keeps fresh ones for real", () => {
    writeFileSync(join(base, "fresh"), "x");
    expect(run("idle", "--dry-run").stdout).toContain(`keep        0.0 MB  ${join(base, "fresh")}  (touched recently)`);
    expect(run("idle").status).toBe(0);
    expect(run("boot").status).toBe(0);
    expect(existsSync(join(base, "fresh"))).toBe(true);
  });

  it("refuses an unknown mode", () => {
    expect(run("now").status).toBe(2);
    expect(run().status).toBe(2);
    expect(run("idle", "extra").status).toBe(2);
  });

  it("sees a real process holding a file open", async () => {
    mkdirSync(join(base, "held"));
    writeFileSync(join(base, "held", "log"), "");
    const child = spawn("bash", ["-c", 'exec 3>>"$1/log"; cd /; echo ready; read -r _', "x", join(base, "held")], { stdio: ["pipe", "pipe", "ignore"] });
    await new Promise((resolve) => child.stdout.once("data", resolve));
    const use = readUse("/proc", process.pid, () => "");
    expect(use?.inUse(join(base, "held"))).toBe(true);
    expect(use?.inUse(join(base, "other"))).toBe(false);
    child.kill();
  });
});
