// The Copilot CLI lane install: the owned hook file's pure parts, the offline canary in the Copilot
// dialect, and the setup step run as a real process under an overridden HOME and COPILOT_HOME. The
// real home, the real enable flag and the real hooks directory are never read or written: every
// path below is a temp one.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookCommand, optOutPath } from "../../lib/domain/claude-guard.ts";
import { HOOK_FILE, TIMEOUT_SECONDS, copilotHome, hookFilePath, hookFileText, isConverged, ownershipOf } from "../../lib/domain/copilot-guard.ts";
import { runOfflineCanary } from "../../lib/domain/guard-canary.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const STEP = join(REPO, "tools", "ts", "setup-steps", "copilot-guard.ts");
const GENERATOR = join(REPO, "tools", "internal", "devenv-generate-descriptor-outputs.ts");
const ENGINE = join(REPO, "tools", "guard", "engine.ts");
const scratch = mkdtempSync(join(tmpdir(), "copilot-guard-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const CMD = "node /workspaces/ws/tools/guard/engine.ts || exit 2";

describe("copilot-guard: paths and the file", () => {
  it("the hooks directory is COPILOT_HOME when it is absolute, else ~/.copilot", () => {
    expect(copilotHome({ COPILOT_HOME: "/c" }, "/h")).toBe("/c");
    expect(copilotHome({}, "/h")).toBe("/h/.copilot");
    expect(copilotHome({ COPILOT_HOME: "rel" }, "/h")).toBe("/h/.copilot");
    expect(copilotHome({ COPILOT_HOME: "" }, "/h")).toBe("/h/.copilot");
    expect(hookFilePath("/c")).toBe(`/c/hooks/${HOOK_FILE}`);
  });

  it("shares the Claude lane's opt-out file, so one switch governs both lanes", () => {
    expect(optOutPath({ XDG_CONFIG_HOME: "/c" }, "/h")).toBe("/c/devenv/guard-disabled");
  });

  it("writes the shape the CLI documents: version 1, one preToolUse command hook, no matcher", () => {
    const file = JSON.parse(hookFileText(CMD));
    expect(file).toEqual({ version: 1, hooks: { preToolUse: [{ type: "command", bash: CMD, timeoutSec: TIMEOUT_SECONDS }] } });
    expect(file.hooks.preToolUse[0]).not.toHaveProperty("matcher");
    expect(hookFileText(CMD).endsWith("\n")).toBe(true);
  });
});

describe("copilot-guard: whose file it is", () => {
  it("absent is absent, the guard's own text is ours, and the command is read back", () => {
    expect(ownershipOf(null)).toEqual({ state: "absent" });
    expect(ownershipOf(hookFileText(CMD))).toEqual({ state: "ours", command: CMD });
  });

  it("anything else at the path is foreign and says why", () => {
    const foreign: Array<[string, string]> = [
      ["not JSON", "{ nope"],
      ["an array", "[]"],
      ["no hooks", "{}"],
      ["another command", JSON.stringify({ version: 1, hooks: { preToolUse: [{ type: "command", bash: "lint.sh" }] } })],
      ["two hooks", JSON.stringify({ version: 1, hooks: { preToolUse: [{ bash: CMD }, { bash: "x.sh" }] } })],
      ["another event beside ours", JSON.stringify({ version: 1, hooks: { preToolUse: [{ bash: CMD }], sessionStart: [{ bash: "x.sh" }] } })],
      ["a non-object hook", JSON.stringify({ version: 1, hooks: { preToolUse: [5] } })],
    ];
    for (const [label, text] of foreign) {
      const o = ownershipOf(text);
      expect(o.state, label).toBe("foreign");
      expect((o as { why: string }).why, label).not.toBe("");
    }
  });

  it("is converged only when the text is exactly what an install writes", () => {
    expect(isConverged(hookFileText(CMD), CMD)).toBe(true);
    expect(isConverged(hookFileText("node /other/tools/guard/engine.ts || exit 2"), CMD)).toBe(false);
    expect(isConverged(null, CMD)).toBe(false);
    expect(isConverged(`${hookFileText(CMD)} `, CMD)).toBe(false);
  });
});

describe("copilot-guard: the offline canary in the Copilot dialect", () => {
  it("passes the real engine", () => {
    expect(runOfflineCanary(ENGINE, "copilot")).toEqual({ ok: true, problems: [] });
  });

  it("fails a script that allows everything, one that crashes with exit 1, and one that is absent", () => {
    const dir = mkdtempSync(join(scratch, "fake-"));
    const allowAll = join(dir, "allow.ts");
    writeFileSync(allowAll, "process.exit(0);\n");
    const crash = join(dir, "crash.ts");
    writeFileSync(crash, "process.exit(1);\n");
    for (const script of [allowAll, crash, join(dir, "absent.ts")]) {
      const r = runOfflineCanary(script, "copilot");
      expect(r.ok, script).toBe(false);
      expect(r.problems.length, script).toBeGreaterThan(0);
    }
  });

  it("fails a script that refuses with exit 2 but answers in the wrong lane's form", () => {
    // Claude's nested form on a Copilot call: refused, but the Copilot CLI cannot read it.
    const dir = mkdtempSync(join(scratch, "wrongform-"));
    const script = join(dir, "nested.ts");
    writeFileSync(
      script,
      [
        'const input = require("node:fs").readFileSync(0, "utf8");',
        'if (!input.includes("guard-canary-prohibited")) process.exit(input.includes("not json") ? 2 : 0);',
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } }));',
        'process.stderr.write("guard-canary-prohibited refused");',
        "process.exit(2);",
        "",
      ].join("\n"),
    );
    expect(runOfflineCanary(script, "claude").problems.join()).not.toContain("form the claude lane reads");
    expect(runOfflineCanary(script, "copilot").problems.join()).toContain("form the copilot lane reads");
  });
});

describe("copilot-guard: the setup step as a process", () => {
  /** A temp home, COPILOT_HOME and descriptors root, with a snapshot the step will find fresh. */
  function world(): { env: NodeJS.ProcessEnv; home: string; copilot: string; optOut: string; hook: string; snapshot: string } {
    const dir = mkdtempSync(join(scratch, "w-"));
    const home = join(dir, "home");
    const copilot = join(dir, "copilot-home");
    const repos = join(dir, "devenv-root");
    mkdirSync(join(repos, "repos"), { recursive: true });
    mkdirSync(home, { recursive: true });
    const snapshot = join(dir, "tiers.json");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      COPILOT_HOME: copilot,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_STATE_HOME: join(dir, "state"),
      DEVENV_TOOLBOX_ROOT: REPO,
      DEVENV_ROOT: repos,
      DEVENV_TIER_SNAPSHOT: snapshot,
    };
    return { env, home, copilot, optOut: join(home, ".config", "devenv", "guard-disabled"), hook: join(copilot, "hooks", HOOK_FILE), snapshot };
  }
  const run = (env: NodeJS.ProcessEnv): { status: number | null; out: string } => {
    const r = spawnSync(process.execPath, [STEP], { encoding: "utf8", env });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const freshSnapshot = (env: NodeJS.ProcessEnv): void => {
    expect(spawnSync(process.execPath, [GENERATOR, "--write", "--only", "tier-snapshot"], { encoding: "utf8", env }).status).toBe(0);
  };
  const optOut = (w: { optOut: string }): void => {
    mkdirSync(join(w.optOut, ".."), { recursive: true });
    writeFileSync(w.optOut, "");
  };

  it("is on by default: with no flag or opt-out file at all, it installs the hook file", () => {
    const w = world();
    freshSnapshot(w.env);
    const r = run(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toContain("installed the guard hook");
    expect(readFileSync(w.hook, "utf8")).toBe(hookFileText(hookCommand(REPO)));
  });

  it("with the opt-out file present it is off: nothing is created", () => {
    const w = world();
    optOut(w);
    const r = run(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toContain("off (opt-out file");
    expect(existsSync(w.copilot)).toBe(false);
  });

  it("ignores the retired guard-enabled file in both directions", () => {
    const w = world();
    freshSnapshot(w.env);
    const legacy = join(w.optOut, "..", "guard-enabled");
    mkdirSync(join(legacy, ".."), { recursive: true });
    writeFileSync(legacy, "");
    expect(run(w.env).status).toBe(0);
    expect(existsSync(w.hook)).toBe(true);
    optOut(w);
    expect(run(w.env).out).toContain("removed");
    expect(existsSync(w.hook)).toBe(false);
  });

  it("installs by default, is idempotent, and removes its file when the opt-out file appears", () => {
    const w = world();
    freshSnapshot(w.env);
    const installed = run(w.env);
    expect(installed.status).toBe(0);
    expect(installed.out).toContain("restart a running Copilot CLI");
    expect(readFileSync(w.hook, "utf8")).toBe(hookFileText(hookCommand(REPO)));

    const before = readFileSync(w.hook, "utf8");
    expect(run(w.env).out).toContain("unchanged");
    expect(readFileSync(w.hook, "utf8")).toBe(before);

    optOut(w);
    const gone = run(w.env);
    expect(gone.status).toBe(0);
    expect(gone.out).toContain("removed");
    expect(existsSync(w.hook)).toBe(false);
  });

  it("repairs its own file when the workspace moved, and leaves a user's other hook files alone", () => {
    const w = world();
    freshSnapshot(w.env);
    mkdirSync(join(w.hook, ".."), { recursive: true });
    const other = join(w.copilot, "hooks", "mine.json");
    writeFileSync(other, '{"version":1,"hooks":{"sessionStart":[{"bash":"echo hi"}]}}');
    writeFileSync(w.hook, hookFileText("node /old/place/tools/guard/engine.ts || exit 2"));
    expect(run(w.env).status).toBe(0);
    expect(readFileSync(w.hook, "utf8")).toBe(hookFileText(hookCommand(REPO)));
    optOut(w);
    run(w.env);
    expect(readdirSync(join(w.copilot, "hooks"))).toEqual(["mine.json"]);
    expect(readFileSync(other, "utf8")).toContain("sessionStart");
  });

  it("refuses to install over a missing or stale snapshot, and writes nothing", () => {
    const w = world();
    const missing = run(w.env);
    expect(missing.status).toBe(1);
    expect(missing.out).toContain("missing or stale tier snapshot");
    writeFileSync(w.snapshot, "{}\n");
    expect(run(w.env).status).toBe(1);
    expect(existsSync(w.hook)).toBe(false);
  });

  it("a failed gate warns loudly, names the repair and the state it leaves, and fails devenv-guard-doctor", () => {
    const w = world();
    const r = run(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toContain("WARNING: the command guard is NOT being installed");
    expect(r.out).toContain("Agents run with NO command guard");
    expect(r.out).toContain("setup copilot-guard");
    expect(existsSync(w.hook)).toBe(false);
    const doctor = spawnSync(process.execPath, [join(REPO, "tools", "ts", "devenv-guard-doctor.ts")], { encoding: "utf8", env: w.env });
    expect(doctor.status).toBe(1);
    expect(`${doctor.stdout}${doctor.stderr}`).toContain("setup copilot-guard");
  });

  it("a canary failure installs nothing and warns loudly, and leaves an installed hook in place", () => {
    const w = world();
    freshSnapshot(w.env);
    const noNode = mkdtempSync(join(scratch, "nonode-"));
    const broken = run({ ...w.env, PATH: noNode });
    expect(broken.status).toBe(1);
    expect(broken.out).toContain("failed its canary");
    expect(broken.out).toContain("WARNING: the command guard is NOT being installed");
    expect(existsSync(w.hook)).toBe(false);
    expect(run(w.env).status).toBe(0);
    const installed = readFileSync(w.hook, "utf8");
    const again = run({ ...w.env, PATH: noNode });
    expect(again.status).toBe(1);
    expect(again.out).toContain("was left in place");
    expect(readFileSync(w.hook, "utf8")).toBe(installed);
  });

  it("leaves a working hook file in place when a later run finds the snapshot stale", () => {
    const w = world();
    freshSnapshot(w.env);
    expect(run(w.env).status).toBe(0);
    const installed = readFileSync(w.hook, "utf8");
    writeFileSync(w.snapshot, "{}\n");
    const stale = run(w.env);
    expect(stale.status).toBe(1);
    expect(stale.out).toContain("missing or stale tier snapshot");
    expect(readFileSync(w.hook, "utf8")).toBe(installed);
  });

  it("never overwrites or removes a file at its path that it did not write", () => {
    const w = world();
    freshSnapshot(w.env);
    mkdirSync(join(w.hook, ".."), { recursive: true });
    writeFileSync(w.hook, '{"version":1,"hooks":{"preToolUse":[{"bash":"lint.sh"}]}}');
    const r = run(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toContain("not the guard's file");
    optOut(w);
    // With the opt-out file present the guard is off, so a file that is not the guard's is simply left alone (devenv-guard-doctor agrees).
    expect(run(w.env).status).toBe(0);
    expect(readFileSync(w.hook, "utf8")).toBe('{"version":1,"hooks":{"preToolUse":[{"bash":"lint.sh"}]}}');
  });

  it("writes through a hooks directory that is a link (~/.copilot is one on this machine)", () => {
    const w = world();
    freshSnapshot(w.env);
    const real = join(w.home, "persistent", "copilot-state");
    mkdirSync(real, { recursive: true });
    symlinkSync(real, w.copilot);
    expect(lstatSync(w.copilot).isSymbolicLink()).toBe(true);
    expect(run(w.env).status).toBe(0);
    expect(readFileSync(join(real, "hooks", HOOK_FILE), "utf8")).toBe(hookFileText(hookCommand(REPO)));
  });

  it("follows COPILOT_HOME, and falls back to ~/.copilot under the temp home when it is unset", () => {
    const w = world();
    freshSnapshot(w.env);
    const env = { ...w.env };
    delete env["COPILOT_HOME"];
    expect(run(env).status).toBe(0);
    expect(existsSync(join(w.home, ".copilot", "hooks", HOOK_FILE))).toBe(true);
    expect(existsSync(w.hook)).toBe(false);
  });

  it("never touches the real home: every path it used is under the temp directory", () => {
    const w = world();
    freshSnapshot(w.env);
    run(w.env);
    for (const p of [w.hook, w.optOut, w.copilot]) expect(p.startsWith(scratch), p).toBe(true);
  });
});
