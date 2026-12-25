// The real lock tool and setup step, run as processes against a temporary toolbox: the step converges, clears and
// finally locks; two concurrent exec-unlocked runs take turns; a clone is skipped; a writer's relock survives a
// failing command.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stateDir, unlockTrees } from "../../lib/domain/guard-lock.ts";

const TOOLS = join(import.meta.dirname, "..", "..");
const TOOL = join(TOOLS, "ts", "devenv-guard-lock.ts");
const STEP = join(TOOLS, "ts", "setup-steps", "guard-lock.ts");

let root: string;
const writable = (p: string): boolean => (statSync(p).mode & 0o222) !== 0;
const env = (): NodeJS.ProcessEnv => ({ ...process.env, DEVENV_TOOLBOX_ROOT: root, DEVENV_GUARD_LOCK_HELD: "" });
const run = (script: string, args: string[]): ReturnType<typeof spawnSync> => spawnSync(process.execPath, [script, ...args], { env: env(), encoding: "utf8" });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "guard-lock-tool-")));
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

describe("setup step", () => {
  const file = (): string => join(root, "tools", "ts", "t.ts");

  it("locks the toolbox, and a second run changes nothing", () => {
    expect(run(STEP, []).status).toBe(0);
    expect(writable(file())).toBe(false);
    const again = run(STEP, []);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("locked");
  });

  it("leaves the set open while the user's unlock marker exists", () => {
    mkdirSync(stateDir(root), { recursive: true });
    writeFileSync(join(stateDir(root), "user-unlocked"), "5\n");
    const r = run(STEP, []);
    expect(r.status).toBe(0);
    expect(writable(file())).toBe(true);
    expect(r.stdout).toContain("user unlocked");
  });

  it("final drops the marker and locks", () => {
    mkdirSync(stateDir(root), { recursive: true });
    writeFileSync(join(stateDir(root), "user-unlocked"), "5\n");
    expect(run(STEP, ["final"]).status).toBe(0);
    expect(writable(file())).toBe(false);
  });

  it("final recovers from a writer that died with the set open, also when runtime directories are missing", () => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    mkdirSync(join(stateDir(root), "writer.lock.d"), { recursive: true });
    writeFileSync(join(stateDir(root), "writer.lock.d", "holder"), `${dead} 5\n`);
    const r = run(STEP, ["final"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("toolbox trees locked");
    expect(writable(file())).toBe(false);
    expect(existsSync(join(root, "repos"))).toBe(true);
    expect(existsSync(join(stateDir(root), "writer.lock.d"))).toBe(false);
  });

  it("clear removes a stale writer lock and leaves the set as it is", () => {
    mkdirSync(join(stateDir(root), "writer.lock.d"), { recursive: true });
    expect(run(STEP, ["clear"]).status).toBe(0);
    expect(() => statSync(join(stateDir(root), "writer.lock.d"))).toThrow();
    expect(writable(file())).toBe(true);
  });

  it("a rebuild ends locked even when the user had unlocked the toolbox: clear drops the marker", () => {
    mkdirSync(stateDir(root), { recursive: true });
    writeFileSync(join(stateDir(root), "user-unlocked"), "5\n");
    expect(run(STEP, ["clear"]).status).toBe(0);
    expect(run(STEP, []).status).toBe(0);
    expect(writable(file())).toBe(false);
  });

  it("report warns loudly about an open set, is silent about a locked one, and never fails", () => {
    const open = run(STEP, ["report"]);
    expect(open.status).toBe(0);
    expect(open.stderr).toContain("the toolbox drifted");
    expect(open.stderr).toContain("THE TOOLBOX IS NOT LOCKED");
    run(STEP, []);
    const closed = run(STEP, ["report"]);
    expect(closed.status).toBe(0);
    expect(closed.stderr).toBe("");
  });

  it("rejects an unknown mode", () => {
    expect(run(STEP, ["bogus"]).status).toBe(2);
  });

  it("skips itself for a clone under repos/", () => {
    const outer = realpathSync(mkdtempSync(join(tmpdir(), "guard-lock-outer-")));
    mkdirSync(join(outer, ".devcontainer"), { recursive: true });
    const clone = join(outer, "repos", "devenv");
    mkdirSync(join(clone, "tools", "ts"), { recursive: true });
    writeFileSync(join(clone, "tools", "ts", "t.ts"), "x");
    const r = spawnSync(process.execPath, [STEP], { env: { ...process.env, DEVENV_TOOLBOX_ROOT: clone }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("skipped");
    expect(writable(join(clone, "tools", "ts", "t.ts"))).toBe(true);
    rmSync(outer, { recursive: true, force: true });
  });
});

describe("tool", () => {
  it("status runs against the toolbox", () => {
    const r = run(TOOL, ["status"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(root);
    expect(r.stdout).toContain("writer lock: none");
  });

  it("exec-unlocked opens the set for the command and relocks afterwards, also when the command fails", () => {
    run(STEP, []);
    const file = join(root, "tools", "ts", "t.ts");
    const ok = run(TOOL, ["exec-unlocked", "--", "sh", "-c", `echo y >> '${file}'`]);
    expect(ok.status).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("xy\n");
    expect(writable(file)).toBe(false);
    const bad = run(TOOL, ["exec-unlocked", "--", "sh", "-c", "exit 9"]);
    expect(bad.status).toBe(9);
    expect(writable(file)).toBe(false);
  });

  it.each([
    ["SIGHUP", 129],
    ["SIGQUIT", 131],
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const)("relocks and frees the writer lock when %s ends exec-unlocked", async (signal, status) => {
    run(STEP, []);
    const file = join(root, "tools", "ts", "t.ts");
    const c = spawn(process.execPath, [TOOL, "exec-unlocked", "--", "sh", "-c", "echo ready; exec sleep 30"], { env: env(), stdio: ["ignore", "pipe", "ignore"] });
    await new Promise((resolve) => c.stdout.once("data", resolve));
    expect(writable(file)).toBe(true);
    const ended = new Promise((resolve) => c.on("exit", (code, killedBy) => resolve({ code, killedBy })));
    c.kill(signal);
    expect(await ended).toEqual({ code: status, killedBy: null });
    expect(writable(file)).toBe(false);
    expect(existsSync(join(stateDir(root), "writer.lock.d"))).toBe(false);
  });

  it.each([
    ["SIGHUP", 129],
    ["SIGQUIT", 131],
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const)("%s ends the wait for another writer, and the command never runs", async (signal, status) => {
    run(STEP, []);
    const holder = join(stateDir(root), "writer.lock.d", "holder");
    mkdirSync(join(holder, ".."), { recursive: true });
    writeFileSync(holder, `${process.pid} 5\n`);
    const c = spawn(process.execPath, [TOOL, "exec-unlocked", "--", "sh", "-c", "echo ran"], { env: env(), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    const ended = new Promise((resolve) => c.on("exit", (code, killedBy) => resolve({ code, killedBy })));
    // The tool says that it waits.
    await new Promise((resolve) => c.stderr.once("data", resolve));
    c.kill(signal);
    // If the signal is ignored, the lock is freed after a while so that the tool ends and the test can fail.
    const free = setTimeout(() => rmSync(join(holder, ".."), { recursive: true }), 2_000);
    expect(await ended).toEqual({ code: status, killedBy: null });
    clearTimeout(free);
    expect(out).toBe("");
    expect(readFileSync(holder, "utf8")).toBe(`${process.pid} 5\n`);
    expect(writable(join(root, "tools", "ts", "t.ts"))).toBe(false);
  });

  it("unlock needs a terminal", () => {
    run(STEP, []);
    const r = run(TOOL, ["unlock"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("terminal");
    expect(writable(join(root, "tools", "ts", "t.ts"))).toBe(false);
  });

  it("runs the command plainly when the state directory cannot be used", () => {
    // .runtime exists as a file, so the lock's directory cannot be created.
    rmSync(join(root, ".runtime"), { recursive: true });
    writeFileSync(join(root, ".runtime"), "");
    const r = run(TOOL, ["exec-unlocked", "--", "sh", "-c", "echo ran"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("ran");
    expect(r.stderr).toContain("without the lock");
  });

  it("makes two concurrent runs take turns", async () => {
    run(STEP, []);
    const log = join(root, "order.log");
    const script = `echo start >> '${log}'; sleep 0.6; echo end >> '${log}'`;
    const once = (): Promise<number | null> =>
      new Promise((resolve) => {
        const c = spawn(process.execPath, [TOOL, "exec-unlocked", "--", "sh", "-c", script], { env: env(), stdio: "ignore" });
        c.on("exit", resolve);
      });
    // The log sits in the toolbox root, outside the locked trees, so it is always writable.
    chmodSync(root, 0o755);
    const codes = await Promise.all([once(), once()]);
    expect(codes).toEqual([0, 0]);
    expect(readFileSync(log, "utf8")).toBe("start\nend\nstart\nend\n");
    expect(writable(join(root, "tools", "ts", "t.ts"))).toBe(false);
  }, 30_000);
});
