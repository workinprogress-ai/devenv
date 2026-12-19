// devenv-guard-ctl: the user's tool for turning the command guard on or off. Logic is tested with a
// stubbed terminal, files and setup steps; the real process only for the paths that write nothing.
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGuardCtl, type CtlIo } from "../../lib/domain/guard-ctl.ts";
import { hookCommand } from "../../lib/domain/claude-guard.ts";
import { hookFileText } from "../../lib/domain/copilot-guard.ts";

const TOOL = join(import.meta.dirname, "..", "..", "ts", "devenv-guard-ctl.ts");
const OPT = "/cfg/devenv/guard-disabled";

interface World {
  files: Map<string, string>;
  out: string;
  err: string;
  stepsRun: number;
  failing: string[];
}
function world(opts: { terminal?: boolean; typed?: string | null; files?: Record<string, string> } = {}): { io: CtlIo; w: World } {
  const w: World = { files: new Map(Object.entries(opts.files ?? {})), out: "", err: "", stepsRun: 0, failing: [] };
  const io: CtlIo = {
    hasTerminal: () => opts.terminal ?? true,
    ask: () => (opts.typed === undefined ? "disable" : opts.typed),
    out: (t) => (w.out += t),
    err: (t) => (w.err += t),
    optOutFile: OPT,
    legacyFile: "/cfg/devenv/guard-enabled",
    exists: (p) => w.files.has(p),
    create: (p) => void w.files.set(p, ""),
    remove: (p) => void w.files.delete(p),
    read: (p) => w.files.get(p) ?? null,
    claudeSettings: "/home/.claude/settings.json",
    managedSettings: "/etc/claude-code/managed-settings.json",
    copilotHook: "/home/.copilot/hooks/devenv-guard.json",
    runSteps: () => {
      w.stepsRun += 1;
      return w.failing;
    },
  };
  return { io, w };
}
const CMD = hookCommand("/ws");
const claudeOn = JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: CMD }] }] } });
const ON = { "/home/.claude/settings.json": claudeOn, "/home/.copilot/hooks/devenv-guard.json": hookFileText(CMD) };

describe("runGuardCtl: usage", () => {
  it.each([[[]], [["--enable", "--disable"]], [["--bogus"]]])("refuses %j with exit 2", (flags) => {
    const { io, w } = world();
    expect(runGuardCtl(flags as string[], [], io)).toBe(2);
    expect(w.stepsRun).toBe(0);
  });
  it("refuses a positional", () => {
    const { io } = world();
    expect(runGuardCtl(["--status"], ["x"], io)).toBe(2);
  });
});

describe("runGuardCtl --disable", () => {
  it("without a terminal writes nothing and runs no step", () => {
    const { io, w } = world({ terminal: false });
    expect(runGuardCtl(["--disable"], [], io)).toBe(1);
    expect(w.err).toMatch(/needs a terminal/);
    expect(w.stepsRun).toBe(0);
    expect(w.files.has(OPT)).toBe(false);
  });
  it("with the word creates the opt-out file and runs both steps", () => {
    const { io, w } = world();
    expect(runGuardCtl(["--disable"], [], io)).toBe(0);
    expect(w.files.has(OPT)).toBe(true);
    expect(w.stepsRun).toBe(1);
    expect(w.out).toMatch(/guard: OFF/);
  });
  it.each([[null], [""], ["yes"], ["DISABLE now"]])("with typed %j is refused", (typed) => {
    const { io, w } = world({ typed });
    expect(runGuardCtl(["--disable"], [], io)).toBe(1);
    expect(w.err).toMatch(/not confirmed/);
    expect(w.stepsRun).toBe(0);
  });
  it("reports a failed step by name", () => {
    const { io, w } = world();
    w.failing = ["claude-guard"];
    expect(runGuardCtl(["--disable"], [], io)).toBe(1);
    expect(w.err).toMatch(/claude-guard failed/);
  });
});

describe("runGuardCtl --enable", () => {
  it("needs no terminal, removes the opt-out file and runs both steps", () => {
    const { io, w } = world({ terminal: false, files: { [OPT]: "" } });
    expect(runGuardCtl(["--enable"], [], io)).toBe(0);
    expect(w.files.has(OPT)).toBe(false);
    expect(w.stepsRun).toBe(1);
    expect(w.out).toMatch(/guard: ON/);
  });
  it("is fine when the opt-out file is already absent", () => {
    const { io } = world();
    expect(runGuardCtl(["--enable"], [], io)).toBe(0);
  });
  it("exits 1 and names the failed step", () => {
    const { io, w } = world();
    w.failing = ["copilot-guard"];
    expect(runGuardCtl(["--enable"], [], io)).toBe(1);
    expect(w.err).toMatch(/copilot-guard failed/);
  });
});

describe("runGuardCtl --status", () => {
  it("works with no terminal: on and both hooks installed", () => {
    const { io, w } = world({ terminal: false, files: ON });
    expect(runGuardCtl(["--status"], [], io)).toBe(0);
    expect(w.out).toMatch(/guard: ON/);
    expect(w.out).toMatch(/claude lane: hook installed/);
    expect(w.out).toMatch(/copilot lane: hook installed/);
  });
  it("reports drift when on by default but no hook is installed", () => {
    const { io, w } = world();
    expect(runGuardCtl(["--status"], [], io)).toBe(1);
    expect(w.err).toMatch(/--enable/);
  });
  it("is clean when opted out and no hook is installed", () => {
    const { io, w } = world({ files: { [OPT]: "" } });
    expect(runGuardCtl(["--status"], [], io)).toBe(0);
    expect(w.out).toMatch(/guard: OFF/);
  });
  it("reports drift when opted out but a hook remains", () => {
    const { io } = world({ files: { ...ON, [OPT]: "" } });
    expect(runGuardCtl(["--status"], [], io)).toBe(1);
  });
  it("reports drift when opted out and only the managed hook remains", () => {
    const { io, w } = world({ files: { "/etc/claude-code/managed-settings.json": claudeOn, [OPT]: "" } });
    expect(runGuardCtl(["--status"], [], io)).toBe(1);
    expect(w.out).toMatch(/claude managed lane: hook installed/);
    expect(w.err).toMatch(/do not match/);
  });
  it("reports an unreadable lane instead of crashing, and does not count it as drift", () => {
    const { io, w } = world({ files: { [OPT]: "" } });
    io.read = (p) => {
      if (p.endsWith("settings.json") || p.endsWith("devenv-guard.json")) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return null;
    };
    expect(runGuardCtl(["--status"], [], io)).toBe(0);
    expect(w.out).toMatch(/claude lane: hook unreadable/);
    expect(w.out).toMatch(/copilot lane: hook unreadable/);
  });
  it("mentions the legacy file as ignored", () => {
    const { io, w } = world({ files: { ...ON, "/cfg/devenv/guard-enabled": "" } });
    runGuardCtl(["--status"], [], io);
    expect(w.out).toMatch(/legacy file .* ignored/);
  });
});

describe("devenv-guard-ctl as a process", () => {
  it("--disable with no terminal refuses and writes no opt-out file", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-ctl-"));
    try {
      const r = spawnSync(process.execPath, [TOOL, "--disable"], { env: { PATH: process.env["PATH"], HOME: dir, XDG_CONFIG_HOME: join(dir, "cfg") }, encoding: "utf8", input: "disable\n" });
      expect(r.status).toBe(1);
      expect(existsSync(join(dir, "cfg", "devenv", "guard-disabled"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("--status on a fresh home says ON and flags the missing hooks", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-ctl-"));
    try {
      const r = spawnSync(process.execPath, [TOOL, "--status"], { env: { PATH: process.env["PATH"], HOME: dir, XDG_CONFIG_HOME: join(dir, "cfg") }, encoding: "utf8" });
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/guard: ON/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("with no flag exits 2", () => {
    const r = spawnSync(process.execPath, [TOOL], { encoding: "utf8" });
    expect(r.status).toBe(2);
  });
});
