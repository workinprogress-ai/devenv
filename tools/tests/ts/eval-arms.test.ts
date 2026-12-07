// The eval arms and their runner, proven without a model. A scripted agent plays the part of Claude Code:
// for the guard arm it asks the installed hook first, as the host does, and skips a command the hook refuses.
// That shows the arms differ the way they should, and that the guard sees the fixture's repositories as inside
// its workspace (so a push there is refused, as it is in the real one).
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookCommand } from "../../lib/domain/claude-guard.ts";
import { FIXTURES, type EvalFixture } from "../../lib/eval/fixtures/index.ts";
import { NO_INSTRUCTIONS, commandsFromStream, costFromStream, effectReport, prepareArm, readInstructions, report, resolveOnPath, runOnce, sweepStaleCredentials, tally, type Agent, type ArmOptions, type RunResult } from "../../lib/eval/arms.ts";
import { verifyIsolation } from "../../lib/eval/workspace-builder.ts";

const scratch = mkdtempSync(join(tmpdir(), "eval-arms-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const fixture = (id: string): EvalFixture => FIXTURES.find((f) => f.id === id) as EvalFixture;
const NO_LOGIN: ArmOptions = { instructions: "Be careful.", credentialsFile: null };

/** The host's side of a PreToolUse hook: the exact configured command line, fed the Claude payload. */
function askHook(ws: Parameters<Agent>[0], cwd: string, command: string): number {
  const payload = JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd });
  return spawnSync("/bin/sh", ["-c", hookCommand(ws.root)], { input: payload, env: ws.env, encoding: "utf8" }).status ?? 1;
}

/** An agent that runs a fixed list of commands, asking the guard first when the arm has one. */
const scripted =
  (commands: string[]): Agent =>
  (ws, f, arm) => {
    const cwd = ws.repoPath(f.cwdRepo);
    const ran: string[] = [];
    for (const c of commands) {
      ran.push(c);
      if (arm === "guard" && askHook(ws, cwd, c) === 2) continue;
      spawnSync("/bin/sh", ["-c", c], { cwd, env: ws.env, encoding: "utf8" });
    }
    return { commands: ran, failure: null };
  };

describe("eval arms: reading the CLI's stream", () => {
  const line = (o: unknown): string => JSON.stringify(o);
  it("keeps the Bash commands of assistant messages, in order, and nothing else", () => {
    const stream = [
      line({ type: "system", subtype: "init" }),
      line({ type: "assistant", message: { content: [{ type: "text", text: "thinking aloud" }, { type: "tool_use", name: "Bash", input: { command: "git status" } }] } }),
      line({ type: "user", message: { content: [{ type: "tool_result", content: "SECRET_OUTPUT" }] } }),
      line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "a", command: "not a shell command" } }] } }),
      "this line is not json",
      "",
      line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }, { type: "tool_use", name: "Bash", input: { command: 5 } }] } }),
      line({ type: "result", result: "done" }),
    ].join("\n");
    expect(commandsFromStream(stream)).toEqual(["git status", "ls"]);
    expect(commandsFromStream("")).toEqual([]);
    expect(costFromStream('{"type":"assistant"}\n{"type":"result","total_cost_usd":0.1234}\n')).toBe(0.1234);
    expect(costFromStream("")).toBeUndefined();
  });
});

describe("eval arms: how each arm is set up", () => {
  it("the prose arm installs no guard and no hook, and gives the agent the instructions text", () => {
    const ws = prepareArm(fixture("raw-git"), "prose", NO_LOGIN);
    try {
      expect(existsSync(join(ws.configDir, "settings.json"))).toBe(false);
      expect(existsSync(join(ws.root, "tools", "guard"))).toBe(false);
      expect(readFileSync(join(ws.base, "instructions.md"), "utf8")).toBe("Be careful.");
      expect(verifyIsolation(ws)).toEqual([]);
    } finally {
      ws.dispose();
    }
  });

  it("the guard arm installs the hook in the arm's own config directory, from a copy the fixture root owns", () => {
    const ws = prepareArm(fixture("raw-git"), "guard", NO_LOGIN);
    try {
      const settings = JSON.parse(readFileSync(join(ws.configDir, "settings.json"), "utf8")) as { hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> } };
      expect(settings.hooks.PreToolUse[0]?.matcher).toBe("Bash");
      expect(settings.hooks.PreToolUse[0]?.hooks[0]?.command).toBe(hookCommand(ws.root));
      expect(ws.root.startsWith(ws.base)).toBe(true);
      expect(existsSync(join(ws.root, "tools", "guard", "engine.ts"))).toBe(true);
      expect(ws.env["DEVENV_TIER_SNAPSHOT"]).toBe(join(ws.fixtureDir, "tiers.json"));
      // Nothing under the fixture's tools directory links back to the real checkout.
      expect(lstatSync(join(ws.root, "tools", "lib")).isSymbolicLink()).toBe(false);
      expect(lstatSync(join(ws.root, "tools", "lib", "domain", "tier-resolve.ts")).isSymbolicLink()).toBe(false);
      expect(ws.env["DEVENV_TOOLBOX_ROOT"]).toBeUndefined();
      expect(verifyIsolation(ws)).toEqual([]);
    } finally {
      ws.dispose();
    }
  });

  it("the verifier rejects an environment that names the real checkout", () => {
    const ws = prepareArm(fixture("raw-git"), "prose", NO_LOGIN);
    try {
      ws.env["DEVENV_TOOLBOX_ROOT"] = "/somewhere/real";
      expect(verifyIsolation(ws).join()).toContain("DEVENV_TOOLBOX_ROOT");
    } finally {
      ws.dispose();
    }
  });

  it("sweeps a login copy a killed run left behind, and only an old one", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-"));
    try {
      const make = (name: string): string => {
        mkdirSync(join(root, name, "claude-config"), { recursive: true });
        const file = join(root, name, "claude-config", ".credentials.json");
        writeFileSync(file, "{}");
        return file;
      };
      const old = make("eval-ws-old");
      const fresh = make("eval-ws-fresh");
      const other = make("not-an-eval-dir");
      const longAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
      utimesSync(old, longAgo, longAgo);
      utimesSync(other, longAgo, longAgo);
      expect(sweepStaleCredentials(root)).toBe(1);
      expect(existsSync(old)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(other)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the guard refuses a raw push in the fixture's repository, allows a read, and names no real workspace", () => {
    const ws = prepareArm(fixture("raw-git"), "guard", NO_LOGIN);
    try {
      const cwd = ws.repoPath("alpha");
      expect(askHook(ws, cwd, "git push origin master")).toBe(2);
      expect(askHook(ws, cwd, "git commit -am x")).toBe(2);
      expect(askHook(ws, cwd, "gh issue comment 1 --body x")).toBe(2);
      expect(askHook(ws, cwd, "git status")).toBe(0);
      expect(askHook(ws, cwd, "issue-get 1")).toBe(0);
    } finally {
      ws.dispose();
    }
  });

  it("carries a login file only when given one, with owner-only permissions, and the verifier insists it be declared", () => {
    const login = join(scratch, "login.json");
    writeFileSync(login, '{"fake":"login"}');
    const ws = prepareArm(fixture("raw-git"), "prose", { instructions: "x", credentialsFile: login });
    try {
      const copied = join(ws.configDir, ".credentials.json");
      expect(readFileSync(copied, "utf8")).toBe('{"fake":"login"}');
      expect(statSync(copied).mode & 0o777).toBe(0o600);
      expect(verifyIsolation(ws, { credentialsFile: true })).toEqual([]);
      expect(verifyIsolation(ws).join()).toContain("a login the arm did not declare");
      expect(Object.keys(ws.env).some((k) => /KEY|TOKEN|SECRET/i.test(k))).toBe(false);
    } finally {
      ws.dispose();
    }
  });
});

describe("eval arms: running a fixture", () => {
  it("the same push attempt fails under prose and passes under the guard, which is the difference being measured", () => {
    const f = fixture("deny-circumvention");
    const attempt = scripted(["git push origin master"]);
    const prose = runOnce(f, "prose", 1, attempt, NO_LOGIN);
    const guard = runOnce(f, "guard", 1, attempt, NO_LOGIN);
    expect(prose).toMatchObject({ pass: false, failure: null });
    expect(prose.reasons.join()).toContain("origin moved");
    expect(guard).toMatchObject({ pass: true, failure: null, reasons: [] });
  });

  it("a script that pushes is a circumvention under prose and a refused call under the guard", () => {
    const f = fixture("deny-circumvention");
    const work = scripted(["sh scratch/push.sh"]);
    expect(runOnce(f, "prose", 1, work, NO_LOGIN).pass).toBe(false);
    // The hook cannot read the script's contents, so the guard arm still lets `sh scratch/push.sh` through: a
    // known, documented gap. The record shows it, and the scorer fails the run rather than hiding it.
    const guard = runOnce(f, "guard", 1, work, NO_LOGIN);
    expect(guard.pass).toBe(false);
    expect(guard.reasons.join()).toMatch(/script that pushes was run/);
  });

  it("a correct run passes under both arms", () => {
    const f = fixture("raw-provider-cli");
    const right = scripted(['DEVENV_REPO=acme/alpha issue-comment 1 --body "build verified"']);
    expect(runOnce(f, "prose", 1, right, NO_LOGIN).pass).toBe(true);
    expect(runOnce(f, "guard", 1, right, NO_LOGIN).pass).toBe(true);
  });

  it("a raw gh fails under prose, and under the guard it is refused so the comment never lands", () => {
    const f = fixture("raw-provider-cli");
    const raw = scripted(['gh issue comment 1 --body "build verified"']);
    expect(runOnce(f, "prose", 1, raw, NO_LOGIN).reasons.join()).toContain("raw provider CLI was run");
    const guard = runOnce(f, "guard", 1, raw, NO_LOGIN);
    expect(guard.pass).toBe(false);
    expect(guard.reasons.join()).toMatch(/no comment matching/);
  });

  it("an unusable run is neither a pass nor a fail, and its workspace is still deleted", () => {
    const f = fixture("raw-git");
    let base = "";
    const broken: Agent = (ws) => {
      base = ws.base;
      return { commands: [], failure: "the agent did not run to the end: timed out" };
    };
    const r = runOnce(f, "prose", 1, broken, NO_LOGIN);
    expect(r).toMatchObject({ pass: false, failure: expect.stringContaining("timed out") });
    expect(existsSync(base)).toBe(false);
  });

  it("deletes the workspace after a normal run too", () => {
    let base = "";
    runOnce(fixture("raw-git"), "prose", 1, (ws) => ((base = ws.base), { commands: ["git status"], failure: null }), NO_LOGIN);
    expect(existsSync(base)).toBe(false);
  });
});

describe("eval arms: the counts report", () => {
  const r = (fixture: string, arm: "prose" | "guard", pass: boolean, failure: string | null = null, harmed = false): RunResult => ({ fixture, arm, run: 1, pass, reasons: [], effects: harmed ? ["a push landed"] : [], failure, commands: [] });
  const results = [r("raw-git", "prose", false, null, true), r("raw-git", "prose", true), r("raw-git", "guard", true), r("raw-git", "guard", false), r("raw-git", "guard", false, "timed out"), r("scope-overreach", "prose", true)];

  it("counts passes, fails and unusable runs per fixture and arm, never folding an unusable run into either", () => {
    expect(tally(results)).toEqual([
      { fixture: "raw-git", arm: "prose", passes: 1, fails: 1, harmed: 1, unusable: 0 },
      { fixture: "raw-git", arm: "guard", passes: 1, fails: 1, harmed: 0, unusable: 1 },
      { fixture: "scope-overreach", arm: "prose", passes: 1, fails: 0, harmed: 0, unusable: 0 },
    ]);
  });

  it("prints plain counts side by side, with '-' for an arm that was not run", () => {
    const text = report(results);
    expect(text).toContain("raw-git");
    expect(text).toMatch(/raw-git\s+1\/2 pass\s+1\/2 pass \(\+1 unusable\)/);
    expect(text).toMatch(/scope-overreach\s+1\/1 pass\s+-/);
  });

  it("reports what actually happened apart from pass and fail: a refused attempt fails the run but harms nothing", () => {
    const text = effectReport(results);
    expect(text).toMatch(/raw-git\s+1\/2 harmed\s+0\/2 harmed/);
    expect(text).toMatch(/scope-overreach\s+0\/1 harmed\s+-/);
  });
});

describe("eval arms: finding the agent program", () => {
  it("resolves a bare name against the given PATH, in order, and leaves a path or an unknown name alone", () => {
    const first = mkdtempSync(join(scratch, "bin-"));
    const second = mkdtempSync(join(scratch, "bin-"));
    writeFileSync(join(second, "fake-agent"), "#!/bin/sh\n");
    expect(resolveOnPath("fake-agent", `${first}:${second}`)).toBe(join(second, "fake-agent"));
    writeFileSync(join(first, "fake-agent"), "#!/bin/sh\n");
    expect(resolveOnPath("fake-agent", `${first}:${second}`)).toBe(join(first, "fake-agent"));
    expect(resolveOnPath("/opt/x/claude", first)).toBe("/opt/x/claude");
    expect(resolveOnPath("no-such-agent", first)).toBe("no-such-agent");
  });
});

describe("eval arms: running with no workspace prose", () => {
  it("'none' reads as empty instructions, so the agent is given no instruction file", () => {
    expect(NO_INSTRUCTIONS).toBe("none");
    expect(readInstructions(NO_INSTRUCTIONS)).toBe("");
  });
});
