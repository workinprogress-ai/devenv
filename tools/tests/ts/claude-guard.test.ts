// The Claude lane install: the pure settings merge, the offline canary, and the setup step run
// as a real process under an overridden HOME and config home. The real home, the real enable
// flag and the real settings file are never read or written: every path below is a temp one.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SettingsError,
  optOutPath,
  guardCommands,
  guardMatchers,
  hookCommand,
  installGuard,
  isGuardCommand,
  parseSettings,
  removeGuard,
  settingsPath,
  managedSettingsPath,
} from "../../lib/domain/claude-guard.ts";
import { runOfflineCanary } from "../../lib/domain/guard-canary.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const STEP = join(REPO, "tools", "ts", "setup-steps", "claude-guard.ts");
const GENERATOR = join(REPO, "tools", "internal", "devenv-generate-descriptor-outputs.ts");
const ENGINE = join(REPO, "tools", "guard", "engine.ts");
const scratch = mkdtempSync(join(tmpdir(), "claude-guard-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const CMD = "node /workspaces/ws/tools/guard/engine.ts || exit 2";

describe("claude-guard: paths", () => {
  it("the opt-out file is under the config home, and the settings file under ~/.claude", () => {
    expect(optOutPath({ XDG_CONFIG_HOME: "/c" }, "/h")).toBe("/c/devenv/guard-disabled");
    expect(optOutPath({}, "/h")).toBe("/h/.config/devenv/guard-disabled");
    expect(optOutPath({ XDG_CONFIG_HOME: "rel" }, "/h")).toBe("/h/.config/devenv/guard-disabled");
    expect(settingsPath("/h")).toBe("/h/.claude/settings.json");
    expect(hookCommand("/r")).toBe("node /r/tools/guard/engine.ts || exit 2");
  });

  it("recognizes the guard's command and nothing else", () => {
    expect(isGuardCommand(CMD)).toBe(true);
    expect(isGuardCommand("node /a/b/tools/guard/engine.ts || exit 2")).toBe(true);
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
    const old = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node /old/tools/guard/engine.ts || exit 2" }] }] } };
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

  it("is not decided by the user's unlisted-command setting, deny or corrupt", () => {
    const saved = process.env["XDG_CONFIG_HOME"];
    try {
      for (const word of ["deny\n", "garbage\n"]) {
        const config = mkdtempSync(join(scratch, "config-"));
        mkdirSync(join(config, "devenv"), { recursive: true });
        writeFileSync(join(config, "devenv", "devenv-guard-unlisted"), word);
        process.env["XDG_CONFIG_HOME"] = config;
        expect(runOfflineCanary(ENGINE), word).toEqual({ ok: true, problems: [] });
      }
    } finally {
      if (saved === undefined) delete process.env["XDG_CONFIG_HOME"];
      else process.env["XDG_CONFIG_HOME"] = saved;
    }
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

describe("claude-guard: the hook command line as a host runs it", () => {
  const payload = (command: string): string => JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: REPO });
  const sh = (command: string, input: string, env: NodeJS.ProcessEnv = process.env) => spawnSync("/bin/bash", ["-c", command], { input, encoding: "utf8", env });

  it("quotes the path and is still recognized as the guard's, for a root with a space or a quote", () => {
    for (const root of ["/a b/ws", "/it's/ws", "/plain/ws"]) {
      const c = hookCommand(root);
      expect(isGuardCommand(c), c).toBe(true);
      expect(c.endsWith(" || exit 2"), c).toBe(true);
    }
    expect(hookCommand("/a b/ws")).toBe("node '/a b/ws/tools/guard/engine.ts' || exit 2");
    expect(isGuardCommand("node /a b/tools/guard/engine.ts || exit 2")).toBe(false);
    expect(isGuardCommand("node /a/tools/guard/engine.ts")).toBe(false);
  });

  it("runs the engine from a root whose path has a space, denying and allowing as the engine does", () => {
    const root = mkdtempSync(join(scratch, "spaced root-"));
    mkdirSync(join(root, "tools"), { recursive: true });
    symlinkSync(join(REPO, "tools", "guard"), join(root, "tools", "guard"));
    const command = hookCommand(root);
    expect(sh(command, payload("git push")).status).toBe(2);
    expect(sh(command, payload("ls")).status).toBe(0);
  });

  it("is a deny when node is missing from PATH, where a bare engine call would be exit 127", () => {
    const empty = mkdtempSync(join(scratch, "nopath-"));
    const r = sh(hookCommand(REPO), payload("ls"), { ...process.env, PATH: empty });
    expect(r.status).toBe(2);
  });

  it("is a deny when the engine file is gone", () => {
    expect(sh(hookCommand(join(scratch, "no-such-root")), payload("ls")).status).toBe(2);
  });

  it("the canary runs the installed command line: a command whose node cannot start fails it", () => {
    expect(runOfflineCanary(ENGINE, "claude", hookCommand(REPO))).toEqual({ ok: true, problems: [] });
    const r = runOfflineCanary(ENGINE, "claude", "node /no/such/engine.ts");
    expect(r.ok).toBe(false);
  });
});

describe("claude-guard: the setup step as a process", () => {
  /** A temp home, config home and descriptors root, with a snapshot the step will find fresh. */
  function world(): { env: NodeJS.ProcessEnv; home: string; optOut: string; settings: string; snapshot: string } {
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
      DEVENV_CLAUDE_MANAGED_SETTINGS: join(dir, "managed", "managed-settings.json"),
    };
    return { env, home, optOut: join(home, ".config", "devenv", "guard-disabled"), settings: join(home, ".claude", "settings.json"), snapshot };
  }
  const managedOf = (env: NodeJS.ProcessEnv): string => env["DEVENV_CLAUDE_MANAGED_SETTINGS"] as string;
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

  it("is on by default: with no flag or opt-out file at all, it installs the hook", () => {
    const w = world();
    freshSnapshot(w.env);
    const r = run(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toContain("installed the guard hook");
    expect(guardCommands(JSON.parse(readFileSync(w.settings, "utf8")))).toEqual([hookCommand(REPO)]);
  });

  it("with the opt-out file present it is off: no settings file is created", () => {
    const w = world();
    optOut(w);
    const r = run(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toContain("off (opt-out file");
    expect(existsSync(w.settings)).toBe(false);
  });

  it("ignores the retired guard-enabled file in both directions", () => {
    const w = world();
    freshSnapshot(w.env);
    const legacy = join(w.optOut, "..", "guard-enabled");
    mkdirSync(join(legacy, ".."), { recursive: true });
    writeFileSync(legacy, "");
    expect(run(w.env).status).toBe(0);
    expect(guardCommands(JSON.parse(readFileSync(w.settings, "utf8")))).toHaveLength(1);
    optOut(w);
    expect(run(w.env).out).toContain("removed the guard's entries");
    expect(JSON.parse(readFileSync(w.settings, "utf8"))).toEqual({});
  });

  it("installs by default, is idempotent, and uninstalls when the opt-out file appears", () => {
    const w = world();
    freshSnapshot(w.env);
    expect(run(w.env).status).toBe(0);
    const installed = JSON.parse(readFileSync(w.settings, "utf8"));
    expect(guardCommands(installed)).toEqual([hookCommand(REPO)]);
    expect(installed.attribution).toEqual({ commit: "", pr: "" });

    const before = readFileSync(w.settings, "utf8");
    expect(run(w.env).out).toContain("unchanged");
    expect(readFileSync(w.settings, "utf8")).toBe(before);

    optOut(w);
    const gone = run(w.env);
    expect(gone.status).toBe(0);
    expect(gone.out).toContain("removed the guard's entries");
    expect(JSON.parse(readFileSync(w.settings, "utf8"))).toEqual({});
  });

  it("keeps the settings file's permission bits through an install and an uninstall, through a link too", () => {
    const w = world();
    freshSnapshot(w.env);
    mkdirSync(join(w.settings, ".."), { recursive: true });
    writeFileSync(w.settings, "{}\n");
    chmodSync(w.settings, 0o600);
    expect(run(w.env).status).toBe(0);
    expect(statSync(w.settings).mode & 0o777).toBe(0o600);
    optOut(w);
    expect(run(w.env).status).toBe(0);
    expect(statSync(w.settings).mode & 0o777).toBe(0o600);

    const target = join(w.home, "dotfiles", "settings.json");
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, "{}\n");
    chmodSync(target, 0o640);
    rmSync(w.settings);
    symlinkSync(target, w.settings);
    expect(run(w.env).status).toBe(0);
    expect(statSync(target).mode & 0o777).toBe(0o640);
    expect(lstatSync(w.settings).isSymbolicLink()).toBe(true);
  });

  it("keeps what the user wrote, in both directions", () => {
    const w = world();
    freshSnapshot(w.env);
    mkdirSync(join(w.settings, ".."), { recursive: true });
    const user = { model: "opus", hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "lint.sh" }] }] } };
    writeFileSync(w.settings, JSON.stringify(user));
    run(w.env);
    optOut(w);
    run(w.env);
    expect(JSON.parse(readFileSync(w.settings, "utf8"))).toEqual(user);
  });

  it("refuses to install over a missing or stale snapshot, and writes nothing", () => {
    const w = world();
    const missing = run(w.env);
    expect(missing.status).toBe(1);
    expect(missing.out).toContain("missing or stale tier snapshot");
    expect(missing.out).toContain("--write");
    writeFileSync(w.snapshot, "{}\n");
    expect(run(w.env).status).toBe(1);
    expect(existsSync(w.settings)).toBe(false);
  });

  it("leaves a working hook in place when a later run finds the snapshot stale", () => {
    const w = world();
    freshSnapshot(w.env);
    expect(run(w.env).status).toBe(0);
    const installed = readFileSync(w.settings, "utf8");
    writeFileSync(w.snapshot, "{}\n");
    const stale = run(w.env);
    expect(stale.status).toBe(1);
    expect(stale.out).toContain("missing or stale tier snapshot");
    expect(readFileSync(w.settings, "utf8")).toBe(installed);
  });

  it("a failed gate warns loudly, names the repair and the state it leaves, and fails devenv-guard-doctor", () => {
    const w = world();
    const r = run(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toContain("WARNING: the command guard is NOT being installed");
    expect(r.out).toContain("Agents run with NO command guard");
    expect(r.out).toContain("setup claude-guard");
    expect(existsSync(w.settings)).toBe(false);
    const doctor = spawnSync(process.execPath, [join(REPO, "tools", "ts", "devenv-guard-doctor.ts")], { encoding: "utf8", env: w.env });
    expect(doctor.status).toBe(1);
    expect(`${doctor.stdout}${doctor.stderr}`).toContain("setup claude-guard");
  });

  it("a canary failure installs nothing and warns loudly, and leaves an installed hook in place", () => {
    const w = world();
    freshSnapshot(w.env);
    const noNode = mkdtempSync(join(scratch, "nonode-"));
    const broken = run({ ...w.env, PATH: noNode });
    expect(broken.status).toBe(1);
    expect(broken.out).toContain("failed its canary");
    expect(broken.out).toContain("WARNING: the command guard is NOT being installed");
    expect(existsSync(w.settings)).toBe(false);
    expect(run(w.env).status).toBe(0);
    const installed = readFileSync(w.settings, "utf8");
    const again = run({ ...w.env, PATH: noNode });
    expect(again.status).toBe(1);
    expect(again.out).toContain("was left in place");
    expect(readFileSync(w.settings, "utf8")).toBe(installed);
  });

  it("refuses a settings file it cannot edit, and leaves it byte for byte", () => {
    const w = world();
    freshSnapshot(w.env);
    mkdirSync(join(w.settings, ".."), { recursive: true });
    writeFileSync(w.settings, "{ not json");
    const r = run(w.env);
    expect(r.status).toBe(1);
    expect(readFileSync(w.settings, "utf8")).toBe("{ not json");
    optOut(w);
    expect(run(w.env).status).toBe(1);
    expect(readFileSync(w.settings, "utf8")).toBe("{ not json");
  });

  it("writes through a settings file that is a link, never replacing it", () => {
    const w = world();
    freshSnapshot(w.env);
    const real = join(w.home, "dotfiles", "settings.json");
    mkdirSync(join(real, ".."), { recursive: true });
    writeFileSync(real, "{}");
    mkdirSync(join(w.settings, ".."), { recursive: true });
    symlinkSync(real, w.settings);
    expect(run(w.env).status).toBe(0);
    expect(guardCommands(JSON.parse(readFileSync(real, "utf8")))).toHaveLength(1);
  });

  it("also puts the hook in the managed settings, keeps what is there, adds no attribution, and removes only its own entry on opt-out", () => {
    const w = world();
    freshSnapshot(w.env);
    const managed = managedOf(w.env);
    mkdirSync(join(managed, ".."), { recursive: true });
    writeFileSync(managed, JSON.stringify({ permissions: { deny: ["x"] } }));
    expect(run(w.env).status).toBe(0);
    const on = JSON.parse(readFileSync(managed, "utf8")) as Record<string, unknown>;
    expect(on["permissions"]).toEqual({ deny: ["x"] });
    expect(on["attribution"]).toBeUndefined();
    expect(guardCommands(on)).toEqual([hookCommand(REPO)]);
    const again = run(w.env);
    expect(again.status).toBe(0);
    expect(again.out).toMatch(/managed settings hold the hook, unchanged/);
    mkdirSync(join(w.optOut, ".."), { recursive: true });
    writeFileSync(w.optOut, "");
    expect(run(w.env).status).toBe(0);
    const off = JSON.parse(readFileSync(managed, "utf8")) as Record<string, unknown>;
    expect(guardCommands(off)).toEqual([]);
    expect(off["permissions"]).toEqual({ deny: ["x"] });
  });

  it("refuses to rewrite a managed settings file that is not a JSON object, and says which file", () => {
    const w = world();
    freshSnapshot(w.env);
    const managed = managedOf(w.env);
    mkdirSync(join(managed, ".."), { recursive: true });
    writeFileSync(managed, "{ nope");
    const r = run(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toContain(managed);
    expect(readFileSync(managed, "utf8")).toBe("{ nope");
  });

  it("never touches the real home: every path it used is under the temp home", () => {
    const w = world();
    freshSnapshot(w.env);
    run(w.env);
    expect(w.settings.startsWith(scratch)).toBe(true);
    expect(w.optOut.startsWith(scratch)).toBe(true);
  });
});

describe("the test harness", () => {
  it("keeps every test's managed settings inside the fixture, never in /etc", () => {
    expect(managedSettingsPath(process.env)).toBe(join(process.env["DEVENV_TEST_FIXTURE_DIR"] as string, "managed-settings.json"));
  });
});
