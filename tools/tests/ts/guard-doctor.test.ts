// devenv-guard-doctor, run as the real tool under a temp home, config home, COPILOT_HOME and descriptors
// root. The live layer is driven with stub `claude` and `copilot` programs on PATH; a real host is
// never started. The two lanes are checked alike, and these tests say so lane by lane.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { addGrant, grantsPath } from "../../guard/grants.ts";

import { hookCommand } from "../../lib/domain/claude-guard.ts";
import { lockTrees, unlockTrees } from "../../lib/domain/guard-lock.ts";
const REPO = join(import.meta.dirname, "..", "..", "..");
const TOOL = join(REPO, "tools", "ts", "devenv-guard-doctor.ts");
const STEPS = ["claude-guard.ts", "copilot-guard.ts"].map((f) => join(REPO, "tools", "ts", "setup-steps", f));
const GENERATOR = join(REPO, "tools", "internal", "devenv-generate-descriptor-outputs.ts");
const scratch = mkdtempSync(join(tmpdir(), "devenv-guard-doctor-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function world(): { env: NodeJS.ProcessEnv; home: string; optOut: string; snapshot: string; state: string } {
  const dir = mkdtempSync(join(scratch, "w-"));
  const home = join(dir, "home");
  mkdirSync(join(dir, "root", "repos"), { recursive: true });
  mkdirSync(home, { recursive: true });
  const snapshot = join(dir, "tiers.json");
  const state = join(dir, "state");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: state,
    COPILOT_HOME: join(dir, "copilot-home"),
    DEVENV_TOOLBOX_ROOT: REPO,
    DEVENV_ROOT: join(dir, "root"),
    DEVENV_TIER_SNAPSHOT: snapshot,
    DEVENV_CLAUDE_MANAGED_SETTINGS: join(dir, "managed-settings.json"),
  };
  expect(spawnSync(process.execPath, [GENERATOR, "--write", "--only", "tier-snapshot"], { env, encoding: "utf8" }).status).toBe(0);
  return { env, home, optOut: join(home, ".config", "devenv", "guard-disabled"), snapshot, state };
}
const doctor = (env: NodeJS.ProcessEnv, args: string[] = []): { status: number | null; out: string } => {
  const r = spawnSync(process.execPath, [TOOL, ...args], { env, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const optOut = (file: string): void => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, "");
};
const install = (env: NodeJS.ProcessEnv): void => {
  for (const step of STEPS) expect(spawnSync(process.execPath, [step], { env, encoding: "utf8" }).status, step).toBe(0);
};

describe("devenv-guard-doctor: project settings that switch hooks off", () => {
  it("passes when no project settings file under the workspace disables hooks", () => {
    const w = world();
    optOut(w.optOut);
    const root = w.env["DEVENV_ROOT"] as string;
    mkdirSync(join(root, "repos", "p", ".claude"), { recursive: true });
    writeFileSync(join(root, "repos", "p", ".claude", "settings.json"), '{"permissions": {}}');
    const r = doctor(w.env);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/ok\s+project-settings/);
  });

  it("fails and names the file when a project sets disableAllHooks", () => {
    const w = world();
    optOut(w.optOut);
    const root = w.env["DEVENV_ROOT"] as string;
    mkdirSync(join(root, "repos", "p", ".claude"), { recursive: true });
    mkdirSync(join(root, "repos", "p", ".github", "copilot"), { recursive: true });
    writeFileSync(join(root, "repos", "p", ".claude", "settings.local.json"), '{"disableAllHooks": true}');
    writeFileSync(join(root, "repos", "p", ".github", "copilot", "settings.json"), '{"disableAllHooks": true}');
    const r = doctor(w.env);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/FAIL\s+project-settings/);
    expect(r.out).toContain("repos/p/.claude/settings.local.json");
    expect(r.out).toContain("repos/p/.github/copilot/settings.json");
    expect(r.out).not.toContain("devenv-guard-ctl");
  });
});

describe("devenv-guard-doctor: the toolbox lock and drift lines", () => {
  /** A toolbox that is its own git checkout with one locked tool file. */
  function toolbox(): string {
    const dir = realpathSync(mkdtempSync(join(scratch, "tb-")));
    mkdirSync(join(dir, "tools", "ts"), { recursive: true });
    writeFileSync(join(dir, "tools", "ts", "t.ts"), "code");
    // Setup pre-creates the runtime directories; the lock tool never does, and a locked root could not.
    mkdirSync(join(dir, ".runtime"), { recursive: true });
    const g = (...a: string[]): void => void spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-C", dir, ...a], { encoding: "utf8" });
    g("init", "-q");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    return dir;
  }

  it("a locked, unchanged toolbox passes both lines", () => {
    const w = world();
    optOut(w.optOut);
    const dir = toolbox();
    lockTrees(dir);
    const r = doctor({ ...w.env, DEVENV_TOOLBOX_ROOT: dir });
    unlockTrees(dir);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/ok\s+lock\s+2 trees locked/);
    expect(r.out).toMatch(/ok\s+drift\s+no locked file differs from HEAD/);
  });

  it("an open and edited toolbox warns on both lines and still passes", () => {
    const w = world();
    optOut(w.optOut);
    const dir = toolbox();
    writeFileSync(join(dir, "tools", "ts", "t.ts"), "edited");
    const r = doctor({ ...w.env, DEVENV_TOOLBOX_ROOT: dir });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/warn\s+lock\s+tools\/ts unlocked/);
    expect(r.out).toMatch(/warn\s+drift\s+1 changed against HEAD: tools\/ts\/t\.ts; 3 writable: tools\/ts, tools\/ts\/t\.ts, \./);
    expect(r.out).not.toContain("devenv-guard-lock");
  });

  it("names the user's unlock and a writer lock whose holder is gone", () => {
    const w = world();
    optOut(w.optOut);
    const dir = toolbox();
    lockTrees(dir);
    mkdirSync(join(dir, ".runtime", "guard-lock", "writer.lock.d"), { recursive: true });
    writeFileSync(join(dir, ".runtime", "guard-lock", "writer.lock.d", "holder"), "2147483000 1\n");
    writeFileSync(join(dir, ".runtime", "guard-lock", "user-unlocked"), "1700000000\n");
    const r = doctor({ ...w.env, DEVENV_TOOLBOX_ROOT: dir });
    unlockTrees(dir);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("unlocked by the user since 2023-11-14");
    expect(r.out).toContain("pid 2147483000, which is gone");
  });
});

describe("devenv-guard-doctor: the offline layers", () => {
  it("takes the engine from its own checkout, whatever DEVENV_TOOLBOX_ROOT says or leaves unset", () => {
    const w = world();
    optOut(w.optOut);
    for (const toolbox of [undefined, "/no/such/workspace"]) {
      const env = { ...w.env };
      if (toolbox === undefined) delete env["DEVENV_TOOLBOX_ROOT"];
      else env["DEVENV_TOOLBOX_ROOT"] = toolbox;
      const r = doctor(env);
      expect(r.status, `${toolbox}: ${r.out}`).toBe(0);
      expect(r.out).toMatch(/ok\s+script/);
    }
  });

  it("an install run with DEVENV_TOOLBOX_ROOT unset writes a hook that names this checkout's engine", () => {
    const w = world();
    const env = { ...w.env };
    delete env["DEVENV_TOOLBOX_ROOT"];
    install(env);
    const r = doctor(env);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/ok\s+wiring-claude\s+installed/);
  });

  it("an opted-out machine is healthy: off by choice, every check passes", () => {
    const w = world();
    optOut(w.optOut);
    const r = doctor(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/ok\s+script/);
    expect(r.out).toMatch(/ok\s+wiring-claude\s+off by choice/);
    expect(r.out).toMatch(/ok\s+wiring-copilot\s+off by choice/);
    expect(r.out).toMatch(/ok\s+snapshot/);
    expect(r.out).toContain(`commands in ${REPO},`);
    expect(r.out).toMatch(/ok\s+grants\s+no grants in force/);
  });

  it("a default machine with no hook installed fails: the guard is on unless the user opted out", () => {
    const w = world();
    const r = doctor(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/FAIL\s+wiring-claude\s+the guard is on by default but no hook is installed/);
    expect(r.out).toMatch(/FAIL\s+wiring-copilot\s+the guard is on by default but no hook file is installed/);
    expect(r.out).toContain("fix: setup claude-guard");
    expect(r.out).toContain("fix: setup copilot-guard");
  });

  it("the retired guard-enabled file changes nothing for the doctor", () => {
    const w = world();
    optOut(join(w.optOut, "..", "guard-enabled"));
    expect(doctor(w.env).out).toMatch(/FAIL\s+wiring-claude\s+the guard is on by default/);
  });

  it("an installed guard passes", () => {
    const w = world();
    install(w.env);
    const r = doctor(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/ok\s+wiring-claude\s+installed/);
    expect(r.out).toMatch(/ok\s+wiring-copilot\s+installed/);
  });

  it("no hook while on, and a hook while opted out, each fail with the repair", () => {
    const w = world();
    const noHook = doctor(w.env);
    expect(noHook.status).toBe(1);
    expect(noHook.out).toMatch(/FAIL\s+wiring-claude\s+the guard is on by default but no hook/);
    expect(noHook.out).toContain("fix: setup claude-guard");
    install(w.env);
    optOut(w.optOut);
    const hookWhileOptedOut = doctor(w.env);
    expect(hookWhileOptedOut.status).toBe(1);
    expect(hookWhileOptedOut.out).toMatch(/FAIL\s+wiring-claude\s+the hook is installed but the opt-out file is present/);
  });

  it("a hook that points at another script fails", () => {
    const w = world();
    mkdirSync(join(w.home, ".claude"), { recursive: true });
    writeFileSync(
      join(w.home, ".claude", "settings.json"),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node /elsewhere/tools/guard/engine.ts || exit 2" }] }] } }),
    );
    const r = doctor(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toContain("expected 'node ");
  });

  it("a settings file it cannot read fails and is left alone", () => {
    const w = world();
    mkdirSync(join(w.home, ".claude"), { recursive: true });
    writeFileSync(join(w.home, ".claude", "settings.json"), "{ nope");
    const r = doctor(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toContain("not valid JSON");
  });

  it("the Copilot lane fails the same ways as the Claude lane, each with its own repair", () => {
    const w = world();
    const noFile = doctor(w.env);
    expect(noFile.status).toBe(1);
    expect(noFile.out).toMatch(/FAIL\s+wiring-copilot\s+the guard is on by default but no hook file/);
    expect(noFile.out).toContain("fix: setup copilot-guard");
    install(w.env);
    optOut(w.optOut);
    const fileWhileOptedOut = doctor(w.env);
    expect(fileWhileOptedOut.status).toBe(1);
    expect(fileWhileOptedOut.out).toMatch(/FAIL\s+wiring-copilot\s+the hook file is installed but the opt-out file is present/);
    // The Claude lane is reported separately: the two never mask each other.
    expect(fileWhileOptedOut.out).toMatch(/FAIL\s+wiring-claude/);
  });

  it("a Copilot hook file that runs another script fails, and a file that is not the guard's fails only while the guard is on", () => {
    const w = world();
    const hooks = join(w.env["COPILOT_HOME"] as string, "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "devenv-guard.json"), JSON.stringify({ version: 1, hooks: { preToolUse: [{ type: "command", bash: "node /elsewhere/tools/guard/engine.ts || exit 2" }] } }));
    expect(doctor(w.env).out).toContain("the hook file runs 'node /elsewhere/tools/guard/engine.ts || exit 2', expected 'node ");
    writeFileSync(join(hooks, "devenv-guard.json"), '{"version":1,"hooks":{"preToolUse":[{"bash":"lint.sh"}]}}');
    expect(doctor(w.env).out).toMatch(/FAIL\s+wiring-copilot\s+.* is not the guard's file/);
    optOut(w.optOut);
    expect(doctor(w.env).out).toMatch(/ok\s+wiring-copilot\s+off by choice.*left alone/);
  });

  it("the script check names the lane that failed (a guard that answers one dialect wrongly is not healthy)", () => {
    const w = world();
    const r = doctor(w.env);
    expect(r.out).toMatch(/ok\s+script\s+.*Claude and Copilot dialects/);
  });

  it("a snapshot that is stale against the descriptors fails, naming the command that regenerates it", () => {
    const w = world();
    writeFileSync(w.snapshot, JSON.stringify({ schema: 1, commands: {} }));
    const r = doctor(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/FAIL\s+snapshot\s+the tier snapshot of .+ is stale/);
    expect(r.out).toContain("fix: node tools/internal/devenv-generate-descriptor-outputs.ts --write");
  });

  it("a missing snapshot fails the same way", () => {
    const w = world();
    rmSync(w.snapshot);
    const r = doctor(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/FAIL\s+snapshot\s+missing/);
  });

  it("lists the grants in force with the time left", () => {
    const w = world();
    optOut(w.optOut);
    addGrant(grantsPath(w.env, w.home), "kubectl", 600);
    const r = doctor(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/kubectl \((9|10)m left\) in force/);
  });

  it("refuses an unknown option or a positional with exit 2, and prints help", () => {
    const w = world();
    expect(doctor(w.env, ["--bogus"]).status).toBe(2);
    expect(doctor(w.env, ["x"]).status).toBe(2);
    const h = doctor(w.env, ["--help"]);
    expect(h.status).toBe(0);
    expect(h.out).toContain("Usage: devenv-guard-doctor");
  });
});

/** A world where the guard stands: on by default, so the offline layers pass once both lanes are installed. */
function installedWorld(): ReturnType<typeof world> {
  const w = world();
  install(w.env);
  return w;
}

describe("devenv-guard-doctor: --live, with stub hosts", () => {
  /** A PATH with stub hosts that print `outputs[name]`, and no other host. */
  function withHosts(outputs: Record<string, string>, w: ReturnType<typeof world>): NodeJS.ProcessEnv {
    const bin = mkdtempSync(join(scratch, "bin-"));
    for (const [name, output] of Object.entries(outputs)) {
      const stub = join(bin, name);
      writeFileSync(stub, `#!/bin/bash\ncat <<'EOF'\n${output}\nEOF\n`);
      chmodSync(stub, 0o755);
    }
    // The hook command line runs `node`, which may live in the same directory as a real host: keep it reachable.
    symlinkSync(process.execPath, join(bin, "node"));
    // The host programs may be installed on the machine running the suite: hide them unless stubbed.
    return { ...w.env, PATH: `${bin}${delimiter}${pathWithoutHosts()}` };
  }
  /** The current PATH without any directory that holds a real claude or copilot. */
  function pathWithoutHosts(): string {
    const hosts = ["claude", "copilot"];
    return (process.env["PATH"] ?? "")
      .split(delimiter)
      .filter((dir) => !hosts.some((h) => spawnSync("test", ["-x", join(dir, h)]).status === 0))
      .join(delimiter);
  }
  const REFUSED = '{"type":"tool_result","content":"`gh` is not available to agents in this workspace."}';

  it("passes each lane when its host reports the hook refused the prohibited command", () => {
    const w = installedWorld();
    const r = doctor(withHosts({ claude: REFUSED, copilot: REFUSED }, w), ["--live"]);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/ok\s+live-claude\s+a real Claude call .* was refused/);
    expect(r.out).toMatch(/ok\s+live-copilot\s+a real Copilot CLI call .* was refused/);
  });

  it("fails loudly, per lane, when the prohibited command actually ran", () => {
    const w = installedWorld();
    const r = doctor(withHosts({ claude: REFUSED, copilot: "gh version 2.40.0 (2024-01-01)" }, w), ["--live"]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/ok\s+live-claude/);
    expect(r.out).toMatch(/FAIL\s+live-copilot\s+a real Copilot CLI call to a prohibited command RAN/);
    expect(r.out).toContain("fix: setup copilot-guard");
    const c = doctor(withHosts({ claude: "gh version 2.40.0 (2024-01-01)", copilot: REFUSED }, w), ["--live"]);
    expect(c.out).toMatch(/FAIL\s+live-claude\s+a real Claude call to a prohibited command RAN/);
  });

  it("starts the host without DEVENV_IN_TOOL, and with the rest of the environment", () => {
    const w = installedWorld();
    const env = withHosts({ claude: REFUSED }, w);
    const seen = join(mkdtempSync(join(scratch, "seen-")), "env");
    const stub = join((env["PATH"] as string).split(delimiter)[0] as string, "claude");
    writeFileSync(stub, `#!/bin/bash\necho "marker=\${DEVENV_IN_TOOL-unset} other=\$OTHER" > ${seen}\necho '${REFUSED}'\n`);
    expect(doctor({ ...env, DEVENV_IN_TOOL: "1", OTHER: "kept" }, ["--live", "--lane", "claude"]).status).toBe(0);
    expect(readFileSync(seen, "utf8")).toBe("marker=unset other=kept\n");
  });

  it("is inconclusive, and fails, when a call did neither", () => {
    const w = installedWorld();
    const r = doctor(withHosts({ claude: REFUSED, copilot: "something else" }, w), ["--live"]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/FAIL\s+live-copilot\s+inconclusive/);
  });

  it("skips a lane whose host is not installed, says so, and still fails when nothing could be checked", () => {
    const w = installedWorld();
    const one = doctor(withHosts({ claude: REFUSED }, w), ["--live"]);
    expect(one.status).toBe(0);
    expect(one.out).toMatch(/ok\s+live-copilot\s+skipped: copilot is not on PATH/);
    const none = doctor(withHosts({}, w), ["--live"]);
    expect(none.status).toBe(1);
    expect(none.out).toMatch(/FAIL\s+live\s+no host \(claude, copilot\) is on PATH/);
  });

  it("--lane checks only that lane, and a missing host is then a failure", () => {
    const w = installedWorld();
    const only = doctor(withHosts({ claude: REFUSED, copilot: REFUSED }, w), ["--live", "--lane", "copilot"]);
    expect(only.status).toBe(0);
    expect(only.out).toMatch(/live-copilot/);
    expect(only.out).not.toMatch(/live-claude/);
    const missing = doctor(withHosts({ claude: REFUSED }, w), ["--live", "--lane", "copilot"]);
    expect(missing.status).toBe(1);
    expect(missing.out).toMatch(/FAIL\s+live-copilot\s+copilot is not on PATH/);
  });

  it("refuses --lane without --live, and an unknown lane, with exit 2", () => {
    const w = installedWorld();
    expect(doctor(w.env, ["--lane", "claude"]).status).toBe(2);
    expect(doctor(w.env, ["--live", "--lane", "goose"]).status).toBe(2);
  });

  it("does not start any host without --live", () => {
    const w = installedWorld();
    const r = doctor(withHosts({ claude: "gh version 2.40.0", copilot: "gh version 2.40.0" }, w));
    expect(r.out).not.toMatch(/live/);
    expect(r.status).toBe(0);
  });
});

describe("devenv-guard-doctor: the managed settings copy of the Claude hook", () => {
  it("fails with the repair while the managed file holds no hook, and passes once it does", () => {
    const w = world();
    const before = doctor(w.env);
    expect(before.out).toMatch(/FAIL\s+wiring-managed/);
    expect(before.out).toMatch(/disableAllHooks/);
    const managed = w.env["DEVENV_CLAUDE_MANAGED_SETTINGS"] as string;
    writeFileSync(managed, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: hookCommand(REPO) }] }] } }));
    const after = doctor(w.env);
    expect(after.out).toMatch(/ok\s+wiring-managed/);
  });
});
