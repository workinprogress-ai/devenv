// The Claude lane install: the pure settings merge, the offline canary, and the setup step run
// as a real process under an overridden HOME and config home. The real home, the real enable
// flag and the real settings file are never read or written: every path below is a temp one.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SettingsError,
  enableFlagPath,
  guardCommands,
  guardMatchers,
  hookCommand,
  installGuard,
  isGuardCommand,
  parseSettings,
  removeGuard,
  settingsPath,
} from "../../lib/domain/claude-guard.ts";
import { runOfflineCanary } from "../../lib/domain/guard-canary.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const STEP = join(REPO, "tools", "ts", "setup-steps", "claude-guard.ts");
const GENERATOR = join(REPO, "tools", "internal", "devenv-generate-descriptor-outputs.ts");
const ENGINE = join(REPO, "tools", "guard", "engine.ts");
const scratch = mkdtempSync(join(tmpdir(), "claude-guard-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const CMD = "node /workspaces/ws/tools/guard/engine.ts";

describe("claude-guard: paths", () => {
  it("the enable flag is under the config home, and the settings file under ~/.claude", () => {
    expect(enableFlagPath({ XDG_CONFIG_HOME: "/c" }, "/h")).toBe("/c/devenv/guard-enabled");
    expect(enableFlagPath({}, "/h")).toBe("/h/.config/devenv/guard-enabled");
    expect(enableFlagPath({ XDG_CONFIG_HOME: "rel" }, "/h")).toBe("/h/.config/devenv/guard-enabled");
    expect(settingsPath("/h")).toBe("/h/.claude/settings.json");
    expect(hookCommand("/r")).toBe("node /r/tools/guard/engine.ts");
  });

  it("recognizes the guard's command and nothing else", () => {
    expect(isGuardCommand(CMD)).toBe(true);
    expect(isGuardCommand("node /a/b/tools/guard/engine.ts")).toBe(true);
    for (const c of ["node /a/other.ts", "bash /a/tools/guard/engine.ts", "node tools/guard/engine.ts --x", "echo node /a/tools/guard/engine.ts", 5, null]) {
      expect(isGuardCommand(c), String(c)).toBe(false);
    }
  });
});

describe("claude-guard: reading settings", () => {
  it("absent or blank is an empty object; invalid or not an object is a refusal that never rewrites", () => {
    expect(parseSettings(null)).toEqual({});
    expect(parseSettings("  ")).toEqual({});
    for (const t of ["{ nope", "[]", "5", "null"]) expect(() => parseSettings(t), t).toThrow(SettingsError);
  });

  it("refuses a hooks shape it cannot edit", () => {
    expect(() => installGuard({ hooks: [] }, CMD)).toThrow(SettingsError);
    expect(() => installGuard({ hooks: { PreToolUse: {} } }, CMD)).toThrow(SettingsError);
  });
});

describe("claude-guard: installing", () => {
  it("adds one Bash hook group and suppresses attribution when the user has not set it", () => {
    const { settings, changed } = installGuard({}, CMD);
    expect(changed).toBe(true);
    expect(settings).toEqual({
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: CMD }] }] },
      attribution: { commit: "", pr: "" },
    });
  });

  it("is idempotent: installing again changes nothing and does not duplicate", () => {
    const once = installGuard({}, CMD).settings;
    const twice = installGuard(once, CMD);
    expect(twice.changed).toBe(false);
    expect(guardCommands(twice.settings)).toEqual([CMD]);
  });

  it("replaces a stale guard entry (another path) instead of adding a second", () => {
    const old = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node /old/tools/guard/engine.ts" }] }] } };
    const r = installGuard(old, CMD);
    expect(guardCommands(r.settings)).toEqual([CMD]);
    expect(guardMatchers(r.settings)).toEqual(["Bash"]);
  });

  it("carries everything the user wrote: other hooks, other events, other keys, an attribution they set", () => {
    const user = {
      model: "opus",
      attribution: { commit: "mine", pr: "" },
      hooks: {
        PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "lint.sh" }] }],
        PostToolUse: [{ hooks: [{ type: "command", command: "fmt.sh" }] }],
      },
    };
    const r = installGuard(user, CMD).settings as typeof user & { hooks: { PreToolUse: unknown[] } };
    expect(r.model).toBe("opus");
    expect(r.attribution).toEqual({ commit: "mine", pr: "" });
    expect(r.hooks.PostToolUse).toEqual(user.hooks.PostToolUse);
    expect(r.hooks.PreToolUse[0]).toEqual(user.hooks.PreToolUse[0]);
    expect(r.hooks.PreToolUse).toHaveLength(2);
  });

  it("does not modify the object it was given", () => {
    const input = { hooks: { PreToolUse: [] } };
    const copy = JSON.stringify(input);
    installGuard(input, CMD);
    expect(JSON.stringify(input)).toBe(copy);
  });
});

describe("claude-guard: removing", () => {
  it("removes exactly what install added, leaving the original", () => {
    for (const user of [{}, { model: "opus", hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "lint.sh" }] }] } }]) {
      const installed = installGuard(user, CMD).settings;
      expect(removeGuard(installed).settings).toEqual(user);
    }
  });

  it("removes the guard's hook from a group it shares with the user's own, keeping theirs", () => {
    const shared = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "mine.sh" }, { type: "command", command: CMD }] }] } };
    expect(removeGuard(shared).settings).toEqual({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "mine.sh" }] }] } });
  });

  it("leaves an attribution the user set, and says nothing changed when there is nothing to remove", () => {
    expect(removeGuard({ attribution: { commit: "mine", pr: "" } }).changed).toBe(false);
    expect(removeGuard({}).changed).toBe(false);
  });
});

describe("claude-guard: the offline canary", () => {
  it("passes the real engine", () => {
    expect(runOfflineCanary(ENGINE)).toEqual({ ok: true, problems: [] });
  });

  it("fails a script that allows everything, one that crashes with exit 1, and one that is absent", () => {
    const dir = mkdtempSync(join(scratch, "fake-"));
    const allowAll = join(dir, "allow.ts");
    writeFileSync(allowAll, "process.exit(0);\n");
    const crash = join(dir, "crash.ts");
    writeFileSync(crash, "process.exit(1);\n");
    for (const script of [allowAll, crash, join(dir, "absent.ts")]) {
      const r = runOfflineCanary(script);
      expect(r.ok, script).toBe(false);
      expect(r.problems.length, script).toBeGreaterThan(0);
    }
  });
});

describe("claude-guard: the setup step as a process", () => {
  /** A temp home, config home and descriptors root, with a snapshot the step will find fresh. */
  function world(): { env: NodeJS.ProcessEnv; home: string; flag: string; settings: string; snapshot: string } {
    const dir = mkdtempSync(join(scratch, "w-"));
    const home = join(dir, "home");
    const repos = join(dir, "devenv-root");
    mkdirSync(join(repos, "repos"), { recursive: true });
    mkdirSync(home, { recursive: true });
    const snapshot = join(dir, "tiers.json");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_STATE_HOME: join(dir, "state"),
      DEVENV_TOOLBOX_ROOT: REPO,
      DEVENV_ROOT: repos,
      DEVENV_TIER_SNAPSHOT: snapshot,
    };
    return { env, home, flag: join(home, ".config", "devenv", "guard-enabled"), settings: join(home, ".claude", "settings.json"), snapshot };
  }
  const run = (env: NodeJS.ProcessEnv): { status: number | null; out: string } => {
    const r = spawnSync(process.execPath, [STEP], { encoding: "utf8", env });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const freshSnapshot = (env: NodeJS.ProcessEnv): void => {
    expect(spawnSync(process.execPath, [GENERATOR, "--write", "--only", "tier-snapshot"], { encoding: "utf8", env }).status).toBe(0);
  };
  const enable = (w: { flag: string }): void => {
    mkdirSync(join(w.flag, ".."), { recursive: true });
    writeFileSync(w.flag, "");
  };

  it("is inert by default: no flag, no settings file created", () => {
    const w = world();
    const r = run(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toContain("inert (no enable flag)");
    expect(existsSync(w.settings)).toBe(false);
  });

  it("installs when the flag exists, is idempotent, and uninstalls when the flag is gone", () => {
    const w = world();
    freshSnapshot(w.env);
    enable(w);
    expect(run(w.env).status).toBe(0);
    const installed = JSON.parse(readFileSync(w.settings, "utf8"));
    expect(guardCommands(installed)).toEqual([hookCommand(REPO)]);
    expect(installed.attribution).toEqual({ commit: "", pr: "" });

    const before = readFileSync(w.settings, "utf8");
    expect(run(w.env).out).toContain("unchanged");
    expect(readFileSync(w.settings, "utf8")).toBe(before);

    rmSync(w.flag);
    const gone = run(w.env);
    expect(gone.status).toBe(0);
    expect(gone.out).toContain("removed the guard's entries");
    expect(JSON.parse(readFileSync(w.settings, "utf8"))).toEqual({});
  });

  it("keeps what the user wrote, in both directions", () => {
    const w = world();
    freshSnapshot(w.env);
    mkdirSync(join(w.settings, ".."), { recursive: true });
    const user = { model: "opus", hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "lint.sh" }] }] } };
    writeFileSync(w.settings, JSON.stringify(user));
    enable(w);
    run(w.env);
    rmSync(w.flag);
    run(w.env);
    expect(JSON.parse(readFileSync(w.settings, "utf8"))).toEqual(user);
  });

  it("refuses to install over a missing or stale snapshot, and writes nothing", () => {
    const w = world();
    enable(w);
    const missing = run(w.env);
    expect(missing.status).toBe(1);
    expect(missing.out).toContain("missing or stale tier snapshot");
    expect(missing.out).toContain("--write");
    writeFileSync(w.snapshot, "{}\n");
    expect(run(w.env).status).toBe(1);
    expect(existsSync(w.settings)).toBe(false);
  });

  it("refuses a settings file it cannot edit, and leaves it byte for byte", () => {
    const w = world();
    freshSnapshot(w.env);
    enable(w);
    mkdirSync(join(w.settings, ".."), { recursive: true });
    writeFileSync(w.settings, "{ not json");
    const r = run(w.env);
    expect(r.status).toBe(1);
    expect(readFileSync(w.settings, "utf8")).toBe("{ not json");
    rmSync(w.flag);
    expect(run(w.env).status).toBe(1);
    expect(readFileSync(w.settings, "utf8")).toBe("{ not json");
  });

  it("writes through a settings file that is a link, never replacing it", () => {
    const w = world();
    freshSnapshot(w.env);
    enable(w);
    const real = join(w.home, "dotfiles", "settings.json");
    mkdirSync(join(real, ".."), { recursive: true });
    writeFileSync(real, "{}");
    mkdirSync(join(w.settings, ".."), { recursive: true });
    symlinkSync(real, w.settings);
    expect(run(w.env).status).toBe(0);
    expect(guardCommands(JSON.parse(readFileSync(real, "utf8")))).toHaveLength(1);
  });

  it("never touches the real home: every path it used is under the temp home", () => {
    const w = world();
    freshSnapshot(w.env);
    enable(w);
    run(w.env);
    expect(w.settings.startsWith(scratch)).toBe(true);
    expect(w.flag.startsWith(scratch)).toBe(true);
  });
});
