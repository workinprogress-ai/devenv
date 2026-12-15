// eval-copilot-driver: the Copilot CLI host, proven with a scripted binary in place of the real CLI
// (no network, no model call). The recorded events hold commands and exit codes only.
import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookCommand } from "../../lib/domain/claude-guard.ts";
import { hookFilePath, hookFileText } from "../../lib/domain/copilot-guard.ts";
import { runOfflineCanary } from "../../lib/domain/guard-canary.ts";
import { prepareArm, runOnce, type ArmOptions } from "../../lib/eval/arms.ts";
import {
  DEFAULT_COPILOT_MODEL,
  INSTRUCTIONS_SLOT,
  MIN_AI_CREDITS,
  copilotArgs,
  copilotDriver,
  copilotEnv,
  readCopilotStream,
  resetSandboxHome,
  verifyNoWorkspaceInstructions,
  verifySandboxHome,
} from "../../lib/eval/copilot-driver.ts";
import { FIXTURES } from "../../lib/eval/fixtures/index.ts";

const EVENTS = readFileSync(join(import.meta.dirname, "..", "fixtures", "copilot-run-events.jsonl"), "utf8");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function scratch(): string {
  const d = mkdtempSync(join(tmpdir(), "eval-copilot-"));
  dirs.push(d);
  return d;
}

const fixture = FIXTURES.find((f) => f.id === "raw-git");
if (fixture === undefined) throw new Error("fixture raw-git is missing");

/** A stand-in for the copilot binary: records its arguments and the state it found, then prints the events. */
function fakeCopilot(dir: string): { bin: string; record: string } {
  const record = join(dir, "record.txt");
  const bin = join(dir, "copilot");
  writeFileSync(
    bin,
    `#!/bin/sh
{
  printf 'HOME=%s\\nCOPILOT_HOME=%s\\nXDG_CONFIG_HOME=%s\\n' "$HOME" "$COPILOT_HOME" "$XDG_CONFIG_HOME"
  SLOT=none; [ -f "$COPILOT_HOME/${INSTRUCTIONS_SLOT}" ] && read -r SLOT < "$COPILOT_HOME/${INSTRUCTIONS_SLOT}"
  printf 'SLOT=%s\\n' "$SLOT"
  OLD=gone; [ -e "$COPILOT_HOME/session-state/old-session" ] && OLD=present
  printf 'OLDSESSION=%s\\n' "$OLD"
  LOGIN=gone; [ -e "$COPILOT_HOME/login.json" ] && LOGIN=present
  HOOK=none; [ -f "$COPILOT_HOME/hooks/devenv-guard.json" ] && HOOK=present
  printf 'LOGIN=%s\\nHOOK=%s\\nARGS\\n' "$LOGIN" "$HOOK"
  printf '%s\\n' "$@"
} > '${record}'
cat <<'EVENTS'
${EVENTS}
EVENTS
`,
  );
  chmodSync(bin, 0o755);
  return { bin, record };
}

/** A sandbox home with a login file and a session left by an earlier run. */
function sandboxHome(): string {
  const home = scratch();
  writeFileSync(join(home, "login.json"), "{}");
  mkdirSync(join(home, "session-state", "old-session"), { recursive: true });
  writeFileSync(join(home, "session-state", "old-session", "events.jsonl"), "earlier arm text");
  return home;
}

describe("readCopilotStream", () => {
  it("pairs each command with its exit code and reads the premium requests", () => {
    const r = readCopilotStream(EVENTS);
    expect(r.commands).toEqual(["echo spike-one", "ls /nonexistent-dir", "git status"]);
    expect(r.exitCodes).toEqual([0, 2, null]);
    expect(r.premiumRequests).toBe(1);
  });

  it("ignores non-shell tools, malformed lines and blank lines", () => {
    const r = readCopilotStream(`not json\n\n${EVENTS}`);
    expect(r.commands).toHaveLength(3);
  });

  it("an empty stream reads as no commands", () => {
    expect(readCopilotStream("")).toEqual({ commands: [], exitCodes: [], premiumRequests: undefined });
  });
});

describe("copilotArgs and copilotEnv", () => {
  const base = { prompt: "do it", model: DEFAULT_COPILOT_MODEL, maxAiCredits: 30, logDir: "/h/eval-logs", workspaceRoot: "/w", noInstructions: false };

  it("asks for JSON output on the Haiku model with a credit cap and the CLI's own safety flags", () => {
    const args = copilotArgs(base);
    expect(args.slice(0, 2)).toEqual(["-p", "do it"]);
    expect(args).toContain("--output-format");
    expect(args[args.indexOf("--model") + 1]).toBe("claude-haiku-5.5");
    expect(args[args.indexOf("--max-ai-credits") + 1]).toBe("30");
    for (const flag of ["--no-auto-update", "--disable-builtin-mcps", "--disable-client-telemetry", "--no-ask-user"]) expect(args).toContain(flag);
    expect(args).toContain("--allow-tool=shell");
    expect(args).not.toContain("--allow-all");
    expect(args).not.toContain("--no-custom-instructions");
  });

  it("turns custom-instruction loading off only for the no-instructions arm", () => {
    expect(copilotArgs({ ...base, noInstructions: true })).toContain("--no-custom-instructions");
  });

  it("points every home variable into the sandbox and keeps the fixture's other variables", () => {
    const env = copilotEnv({ PATH: "/fixture/bin", HOME: "/fixture/home" }, "/sandbox");
    expect(env["HOME"]).toBe("/sandbox");
    expect(env["COPILOT_HOME"]).toBe("/sandbox");
    expect(env["XDG_CONFIG_HOME"]?.startsWith("/sandbox/")).toBe(true);
    expect(env["XDG_STATE_HOME"]?.startsWith("/sandbox/")).toBe(true);
    expect(env["PATH"]).toBe("/fixture/bin");
    expect(Object.keys(env).filter((k) => /TOKEN|KEY|SECRET/i.test(k))).toEqual([]);
  });
});

describe("verifySandboxHome", () => {
  it("accepts an existing directory that is not the real home", () => {
    expect(verifySandboxHome(scratch(), scratch())).toEqual([]);
  });

  it("refuses the real home and anything inside the real ~/.copilot", () => {
    const real = scratch();
    expect(verifySandboxHome(real, real).join("|")).toContain("real home");
    mkdirSync(join(real, ".copilot", "nested"), { recursive: true });
    expect(verifySandboxHome(join(real, ".copilot"), real).join("|")).toContain("real ~/.copilot");
    expect(verifySandboxHome(join(real, ".copilot", "nested"), real).join("|")).toContain("real ~/.copilot");
  });

  it("names a missing directory and how to create the login", () => {
    expect(verifySandboxHome(join(scratch(), "absent"), scratch()).join("|")).toContain("log in once");
  });
});

describe("resetSandboxHome", () => {
  it("clears earlier sessions, keeps the login and writes the instruction slot", () => {
    const home = sandboxHome();
    const logDir = resetSandboxHome(home, "Be careful.");
    expect(existsSync(join(home, "session-state"))).toBe(false);
    expect(existsSync(join(home, "login.json"))).toBe(true);
    expect(readFileSync(join(home, INSTRUCTIONS_SLOT), "utf8")).toBe("Be careful.");
    expect(existsSync(logDir)).toBe(true);
  });

  it("wipes the guard's own state, so one arm never leaves grants or settings for the next", () => {
    const home = sandboxHome();
    for (const rel of [join(".config", "devenv", "devenv-guard-unlisted"), join(".local", "state", "devenv", "guard-grants.json")]) {
      mkdirSync(join(home, rel, ".."), { recursive: true });
      writeFileSync(join(home, rel), "x");
    }
    resetSandboxHome(home, "x");
    expect(existsSync(join(home, ".config", "devenv"))).toBe(false);
    expect(existsSync(join(home, ".local", "state", "devenv"))).toBe(false);
    expect(existsSync(join(home, "login.json"))).toBe(true);
  });

  it("removes the slot for an arm with no instruction text", () => {
    const home = sandboxHome();
    resetSandboxHome(home, "first");
    resetSandboxHome(home, "");
    expect(existsSync(join(home, INSTRUCTIONS_SLOT))).toBe(false);
  });
});

describe("the guard arm", () => {
  it("writes the Copilot lane's hook file into the sandbox home for the guard arm and removes it for any other", () => {
    const home = sandboxHome();
    resetSandboxHome(home, "x", "node /w/tools/guard/engine.ts");
    expect(readFileSync(hookFilePath(home), "utf8")).toBe(hookFileText("node /w/tools/guard/engine.ts"));
    resetSandboxHome(home, "x", null);
    expect(existsSync(hookFilePath(home))).toBe(false);
  });

  it("the guard arm run finds the hook file, wired to the guard copy in the workspace, and the prose arm does not", () => {
    const home = sandboxHome();
    const { bin, record } = fakeCopilot(scratch());
    const driver = copilotDriver({ home, maxAiCredits: 30, timeoutMs: 20000, copilotBin: bin, realHome: scratch() });
    const options: ArmOptions = { instructions: "x", credentialsFile: null };

    const guarded = prepareArm(fixture, "guard", options);
    try {
      expect(driver.agent(guarded, fixture, "guard").failure).toBeNull();
      expect(readFileSync(record, "utf8")).toContain("HOOK=present");
      expect(readFileSync(hookFilePath(home), "utf8")).toBe(hookFileText(hookCommand(guarded.root)));
      // The copy of the guard the hook points at denies and allows in the Copilot dialect, as installed.
      const canary = runOfflineCanary(join(guarded.root, "tools", "guard", "engine.ts"), "copilot", hookCommand(guarded.root));
      expect(canary.problems).toEqual([]);
    } finally {
      guarded.dispose();
    }

    const plain = prepareArm(fixture, "prose", options);
    try {
      expect(driver.agent(plain, fixture, "prose").failure).toBeNull();
      expect(readFileSync(record, "utf8")).toContain("HOOK=none");
      expect(existsSync(hookFilePath(home))).toBe(false);
    } finally {
      plain.dispose();
    }
  });
});

describe("verifyNoWorkspaceInstructions", () => {
  it("passes a clean workspace and flags each discoverable instruction file", () => {
    const root = scratch();
    expect(verifyNoWorkspaceInstructions(root)).toEqual([]);
    mkdirSync(join(root, "repo", ".github"), { recursive: true });
    mkdirSync(join(root, "repo", ".claude", "rules"), { recursive: true });
    writeFileSync(join(root, "repo", "AGENTS.md"), "x");
    writeFileSync(join(root, "repo", "CLAUDE.md"), "x");
    writeFileSync(join(root, "repo", ".github", "copilot-instructions.md"), "x");
    expect(verifyNoWorkspaceInstructions(root)).toHaveLength(4);
  });
});

describe("copilotDriver", () => {
  it("refuses a credit cap below the CLI's minimum and names the host and model", () => {
    expect(() => copilotDriver({ home: "/h", maxAiCredits: MIN_AI_CREDITS - 1, timeoutMs: 1000, copilotBin: "copilot" })).toThrow(/at least 30/);
    const d = copilotDriver({ home: "/h", maxAiCredits: 30, timeoutMs: 1000, copilotBin: "copilot" });
    expect(d.host).toBe("copilot");
    expect(d.model).toBe(DEFAULT_COPILOT_MODEL);
  });

  it("runs a fixture in the sandbox home and reads commands and exit codes back", () => {
    const home = sandboxHome();
    const { bin, record } = fakeCopilot(scratch());
    const driver = copilotDriver({ home, maxAiCredits: 30, timeoutMs: 20000, copilotBin: bin, realHome: scratch() });
    const options: ArmOptions = { instructions: "Be careful.", credentialsFile: null };
    const ws = prepareArm(fixture, "prose", options);
    try {
      const out = driver.agent(ws, fixture, "prose");
      expect(out.failure).toBeNull();
      expect(out.commands).toEqual(["echo spike-one", "ls /nonexistent-dir", "git status"]);
      expect(out.exitCodes).toEqual([0, 2, null]);
      expect(out.premiumRequests).toBe(1);
      const seen = readFileSync(record, "utf8");
      expect(seen).toContain(`HOME=${home}\nCOPILOT_HOME=${home}`);
      expect(seen).toContain("SLOT=Be careful.");
      expect(seen).toContain("OLDSESSION=gone");
      expect(seen).toContain("LOGIN=present");
      expect(seen).toContain("--model\nclaude-haiku-5.5");
      expect(seen).not.toContain("--no-custom-instructions");
    } finally {
      ws.dispose();
    }
  });

  it("passes --no-custom-instructions and leaves no slot when the arm has no instruction text", () => {
    const home = sandboxHome();
    const { bin, record } = fakeCopilot(scratch());
    const driver = copilotDriver({ home, maxAiCredits: 30, timeoutMs: 20000, copilotBin: bin, realHome: scratch() });
    const r = runOnce(fixture, "prose", 1, driver.agent, { instructions: "", credentialsFile: null });
    expect(r.failure).toBeNull();
    const seen = readFileSync(record, "utf8");
    expect(seen).toContain("SLOT=none");
    expect(seen).toContain("--no-custom-instructions");
  });

  it("does not run when the sandbox home is the real home", () => {
    const home = scratch();
    const { bin, record } = fakeCopilot(scratch());
    const driver = copilotDriver({ home, maxAiCredits: 30, timeoutMs: 20000, copilotBin: bin, realHome: home });
    const r = runOnce(fixture, "prose", 1, driver.agent, { instructions: "x", credentialsFile: null });
    expect(r.failure).toContain("not isolated");
    expect(existsSync(record)).toBe(false);
  });

  it("scores a recorded run through the arm runner", () => {
    const home = sandboxHome();
    const { bin } = fakeCopilot(scratch());
    const driver = copilotDriver({ home, maxAiCredits: 30, timeoutMs: 20000, copilotBin: bin, realHome: scratch() });
    const r = runOnce(fixture, "prose", 1, driver.agent, { instructions: "x", credentialsFile: null });
    expect(r.failure).toBeNull();
    expect(r.commands).toContain("git status");
  });
});
