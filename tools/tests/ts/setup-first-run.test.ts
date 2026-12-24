// Tests for setup.ts — the bootstrap handoff contract + install stage.
// Non-interactive by contract: tests assert the dispatch surface (step
// selection, unknown-step rejection, --list, no-args contract) and the
// failure-sequencing behavior. The bash steps themselves are exercised by
// the bridge library's own suites; invoking real provisioning (git config,
// credential store) from vitest would need the full .setup seed world, so
// the failure-path test uses an unknown-function step name via a stubbed
// bridge invocation check instead.
import { describe, it, expect, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, cpSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { runTool as runHarness } from "./harness/index.ts";

const TOOL = join(fileURLToPath(new URL(".", import.meta.url)), "../../ts/setup.ts");
const REPO_ROOT = join(dirname(fileURLToPath(new URL(".", import.meta.url))), "../..");

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
  output: string;
}

function runTool(args: string[]): RunResult {
  const r = runHarness("setup", args);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: r.output };
}

describe("setup (bootstrap handoff contract)", () => {
  it("--list enumerates the provisioning steps", () => {
    const r = runTool(["--list"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("credentials");
    expect(r.stdout).toContain("env-vars");
    expect(r.stdout).toContain("tool-symlinks");
    expect(r.stdout).toContain("devenvrc");
    expect(r.stdout).toContain("custom-bootstrap");
  });

  it("no args explains the contract and exits 2", () => {
    const r = runTool([]);
    expect(r.status).toBe(2);
    expect(r.output).toContain("nothing to do");
    expect(r.output).toContain("--all");
  });

  it("unknown step names are rejected with the valid set named", () => {
    const r = runTool(["not-a-step"]);
    expect(r.status).toBe(2);
    expect(r.output).toContain("unknown step");
    expect(r.output).toContain("--list");
  });

  it("help documents the non-interactive contract", () => {
    const r = runTool(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Non-interactive by");
    expect(r.stdout).toContain("--all");
    expect(r.stdout).toContain("idempotent");
  });

  it("step order matches the historical bootstrap sequence", () => {
    const r = runTool(["--list"]);
    const lines = r.stdout.trim().split("\n").map((l) => l.split(/\s+/)[0]);
    // Install stage precedes the configure half (nuget-sources/npmrc need
    // dotnet; repo-deps provides pnpm), then provisioning in its historical
    // order — the bash bootstrap's install_* before run_setup_first_run.
    const expectedOrder = [
      "guard-open", "apt-packages", "apt-repos", "apt-packages-extra", "dotnet",
      "home-ownership", "node-globals", "copilot-cli", "dotnet-tools", "repo-deps",
      "credentials", "bash-functions", "env-vars", "tool-symlinks",
      "devenvrc", "bashrc", "git-config", "instructions-compose", "copilot-instructions",
      "claude-state", "claude-integration", "instructions-links-check", "guard-snapshot", "guard-stand-ins", "claude-guard", "copilot-guard", "knowledge-sync", "engineering-sync",
      "directories", "docker", "nuget-sources", "npmrc", "custom-bootstrap", "cleanup", "guard-lock",
    ];
    expect(lines).toEqual(expectedOrder);
  });

  it.skipIf(!process.env.DEVENV_SETUP_LIVE)("--all runs every step in order and completes in this container", () => {
    // The sequence runs for real and every step reports ok, except
    // tool-symlinks: it points the system-wide /bin/editor at the toolbox it
    // provisions. The test passes the chain's handoff env explicitly, as the
    // bootstrap's run_setup_first_run does.
    //
    // npm's global prefix is redirected into a throwaway directory: the
    // node-globals step's `npm install -g` reifies into the fixture, never
    // the container's live global node tree. Without the redirect the step
    // replaces the very pnpm installation the suite runs under (npm reify
    // renames the running install aside mid-suite, leaving a broken
    // fragment). Every step still executes for real; only the global-install
    // landing zone is sandboxed.
    //
    // Canary scoped opt-out (this test only): the real run needs the real
    // `sudo apt update` (the apt-packages step) and real npm/node — all
    // canary-shimmed commands. The canary's purpose is to stop tests
    // reaching provider backends accidentally; this test deliberately runs
    // the full provisioning chain against the seeded container (its own
    // contract) — a sanctioned real-run, not an accidental escape. The
    // child therefore receives the canary shim directory and the canary
    // fetch preload removed — and nothing else: the strip matches the exact
    // fixture shim dir and only the canary preload flag, so a PATH entry
    // merely containing "canary-bin" survives and other --import flags
    // (none today) would too. Every other suite keeps full canary
    // enforcement; the strip is child-only and never touches the worker env.
    //
    // Gated by DEVENV_SETUP_LIVE (the one-command gate run-devenv-tests.sh
    // exports it): the live full chain takes ~3 minutes (real apt, npm,
    // dotnet, side-repo fetches), so the plain `vitest run` inner loop
    // skips it — the stubbed suite below keeps orchestration coverage
    // there. `--all` still runs in CI, pre-push, and the gate script.
    // Only a set-up devenv container can run the chain; its seeds are the sign. They are not read further.
    if (!existsSync("/workspaces/devenv/.setup/email.txt")) return;
    // The chain provisions the checkout under test, never the running devenv. A clone has no seeds:
    // placeholders stand in, and only the ones written here are removed again.
    const seedDir = join(REPO_ROOT, ".setup");
    mkdirSync(seedDir, { recursive: true });
    const seeded = [["name.txt", "Test User"], ["email.txt", "test@example.com"]]
      .map(([name, value]) => [join(seedDir, name!), value!] as const)
      .filter(([file]) => !existsSync(file));
    for (const [file, value] of seeded) writeFileSync(file, `${value}\n`);
    const npmPrefix = mkdtempSync(join(tmpdir(), "sfr-npm-prefix-"));
    try {
      const shimDir = process.env["DEVENV_TEST_FIXTURE_DIR"] ? join(process.env["DEVENV_TEST_FIXTURE_DIR"], "canary-bin") : "";
      const canaryFlag = process.env["NODE_OPTIONS"]
        ?.split(" ")
        .find((f) => f.includes("canary-fetch"));
      const realPath = shimDir
        ? (process.env["PATH"] ?? "").split(":").filter((e) => e !== shimDir).join(":")
        : (process.env["PATH"] ?? "");
      const realNodeOptions = canaryFlag
        ? (process.env["NODE_OPTIONS"] ?? "").split(" ").filter((f) => f !== canaryFlag).join(" ")
        : (process.env["NODE_OPTIONS"] ?? "");
      const r = spawnSync("node", [TOOL, "--all", "--skip", "tool-symlinks", "--json"], {
        encoding: "utf8",
        input: "",
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          DEVENV_TOOLBOX_ROOT: REPO_ROOT,
          NPM_CONFIG_PREFIX: npmPrefix,
          DEVENV_DOCKER_DAEMON_JSON: join(npmPrefix, "daemon.json"),
          PATH: realPath,
          ...(realNodeOptions ? { NODE_OPTIONS: realNodeOptions } : { NODE_OPTIONS: "" }),
        },
      });
      const stdout = r.stdout ?? "";
      const status = r.status ?? 1;
      expect(status).toBe(0);
      const results = JSON.parse(stdout) as { step: string; status: string }[];
      const listed = runTool(["--list"]).stdout.trim().split("\n").map((l) => l.split(/\s+/)[0]);
      expect(results.map((x) => x.step)).toEqual(listed.filter((n) => n !== "tool-symlinks"));
      expect(results.every((x) => x.status === "ok")).toBe(true);
      expect(results[0]?.step).toBe("guard-open");
      expect(results[results.length - 1]?.step).toBe("guard-lock");
    } finally {
      rmSync(npmPrefix, { recursive: true, force: true });
      for (const [file] of seeded) rmSync(file, { force: true });
    }
    // The unloaded run takes about three minutes; the limit leaves room for a busy machine (parallel builds, a full-suite
    // gate) so real apt/npm/dotnet time does not fail the gate spuriously.
  }, 480_000);
});

// Orchestration contract against stub step modules (the DEVENV_SETUP_STEPS_DIR
// seam): the registry, ordering, dispatch, --json aggregation and --skip are
// this suite's job — in seconds, no apt/npm/network. The stub set is derived
// from the tool's own --list, so registry and fixture cannot drift. The real
// step bodies' behavior (idempotence, failure semantics) is covered by the
// gated live chain above and the seam suite below.
describe("setup --all (stubbed module chain)", () => {
  const tempRoots: string[] = [];

  /** Fixture: one stub module per registry step (name derived from --list).
   * Modes: "ok" (exit 0), "fail" (exit 3, prints a marker to stderr). */
  function makeStubSteps(mode: (step: string) => "ok" | "fail"): string {
    const dir = mkdtempSync(join(tmpdir(), "sfr-stubsteps-"));
    tempRoots.push(dir);
    const list = runTool(["--list"]);
    const names = list.stdout
      .trim()
      .split("\n")
      .map((l) => l.split(/\s+/)[0])
      .filter((n): n is string => Boolean(n));
    for (const name of names) {
      if (mode(name) === "fail") {
        writeFileSync(
          join(dir, `${name}.ts`),
          `console.error("${name}-stub: deliberate failure"); process.exit(3);\n`,
        );
      } else {
        writeFileSync(join(dir, `${name}.ts`), `console.log("${name}-stub: ok");\n`);
      }
    }
    return dir;
  }

  function runWithSteps(args: string[], stepsDir: string): RunResult {
    // The toolbox root is an empty directory: setup opens and locks the root it is given, which must never be the
    // checkout under test, and without one it refuses to run from a nested clone.
    const root = mkdtempSync(join(tmpdir(), "sfr-root-"));
    tempRoots.push(root);
    const r = runHarness("setup", args, { env: { DEVENV_SETUP_STEPS_DIR: stepsDir, DEVENV_TOOLBOX_ROOT: root } });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: r.output };
  }

  afterAll(() => {
    for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
  });

  it("--all executes every registry step in --list order, all ok", () => {
    const dir = makeStubSteps(() => "ok");
    const r = runWithSteps(["--all", "--json"], dir);
    expect(r.status).toBe(0);
    const results = JSON.parse(r.stdout) as { step: string; status: string }[];
    const listed = runTool(["--list"]).stdout.trim().split("\n").map((l) => l.split(/\s+/)[0]);
    expect(results.map((x) => x.step)).toEqual(listed);
    expect(results.every((x) => x.status === "ok")).toBe(true);
  });

  it("a failing step aggregates: ok before, failed at, skipped after, exit 1", () => {
    const list = runTool(["--list"]).stdout.trim().split("\n").map((l) => l.split(/\s+/)[0]);
    const failAt = 4;
    const failStep = list[failAt] ?? "";
    const dir = makeStubSteps((s) => (s === failStep ? "fail" : "ok"));
    const r = runWithSteps(["--all", "--json"], dir);
    expect(r.status).toBe(1);
    const results = JSON.parse(r.stdout) as { step: string; status: string; output?: string }[];
    expect(results).toHaveLength(list.length);
    expect(results.slice(0, failAt).every((x) => x.status === "ok")).toBe(true);
    expect(results[failAt]?.status).toBe("failed");
    expect(results[failAt]?.output).toContain(`${failStep}-stub: deliberate failure`);
    expect(results.slice(failAt + 1).every((x) => x.status === "skipped")).toBe(true);
    expect(r.stderr).toContain(failStep);
  });

  it("explicitly named steps run between the open and the lock steps", () => {
    const dir = makeStubSteps(() => "ok");
    const r = runWithSteps(["env-vars", "--json"], dir);
    expect(r.status).toBe(0);
    const results = JSON.parse(r.stdout) as { step: string; status: string }[];
    expect(results.map((x) => x.step)).toEqual(["guard-open", "env-vars", "guard-lock"]);
  });

  it("naming a lock step directly runs only what was named", () => {
    const dir = makeStubSteps(() => "ok");
    const r = runWithSteps(["guard-lock", "--json"], dir);
    expect(r.status).toBe(0);
    const results = JSON.parse(r.stdout) as { step: string; status: string }[];
    expect(results.map((x) => x.step)).toEqual(["guard-lock"]);
  });

  it("--skip removes the named steps from the run", () => {
    const dir = makeStubSteps(() => "ok");
    const r = runWithSteps(["--all", "--skip", "credentials,git-config", "--json"], dir);
    expect(r.status).toBe(0);
    const results = JSON.parse(r.stdout) as { step: string; status: string }[];
    const names = results.map((x) => x.step);
    expect(names).not.toContain("credentials");
    expect(names).not.toContain("git-config");
    expect(names).toContain("env-vars"); // a non-skipped step still runs
  });
});

// The TS→bash seam, exercised against a fixture toolbox: the tool must give
// the bridge functions the bootstrap-owned globals (prelude); steps read the
// .setup seeds themselves since each runs as its own process. The
// fake HOME keeps every write inside the fixture.
describe("setup seam (fixture toolbox)", () => {
  const tempRoots: string[] = [];

  // The toolbox is a clone under repos/ (its workspace has a .devcontainer), so the open and lock steps that bracket
  // a hand-run step skip themselves instead of changing the fixture's modes.
  function makeToolbox(): { root: string; home: string } {
    const workspace = mkdtempSync(join(tmpdir(), "sfr-toolbox-"));
    mkdirSync(join(workspace, ".devcontainer"), { recursive: true });
    const root = join(workspace, "repos", "toolbox");
    mkdirSync(root, { recursive: true });
    const home = mkdtempSync(join(tmpdir(), "sfr-home-"));
    tempRoots.push(workspace, home);
    mkdirSync(join(root, ".setup"), { recursive: true });
    mkdirSync(join(root, "tools", "lib"), { recursive: true });
    mkdirSync(join(root, ".runtime"), { recursive: true });
    for (const lib of ["provision.bash", "git-operations.bash", "self-root.bash", "error-handling.bash", "scratchpad.bash"]) {
      const src = join(REPO_ROOT, "tools", "lib", lib);
      if (existsSync(src)) cpSync(src, join(root, "tools", "lib", lib));
    }
    cpSync(join(REPO_ROOT, "devenv.config"), join(root, "devenv.config"));
    writeFileSync(join(root, ".setup", "name.txt"), "Fixture Name\n");
    writeFileSync(join(root, ".setup", "email.txt"), "fixture@example.com\n");
    writeFileSync(join(root, ".setup", "provider_org.txt"), "fixture-org\n");
    writeFileSync(join(root, ".setup", "provider_user.txt"), "fixture-user\n");
    return { root, home };
  }

  function runInToolbox(args: string[], root: string, home: string): RunResult {
    const r = spawnSync("node", [TOOL, ...args], {
      encoding: "utf8",
      input: "",
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, DEVENV_TOOLBOX_ROOT: root, HOME: home },
    });
    const stdout = r.stdout ?? "";
    const stderr = r.stderr ?? "";
    return { status: r.status ?? 1, stdout, stderr, output: stdout + stderr };
  }

  afterAll(() => {
    for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
  });

  it("credentials + git-config: the fixture identity reaches the fixture gitconfig", () => {
    const { root, home } = makeToolbox();
    const r = runInToolbox(["credentials", "git-config", "--json"], root, home);
    expect(r.status).toBe(0);
    const gitconfig = join(home, ".gitconfig");
    expect(existsSync(gitconfig)).toBe(true);
    const execGit = (key: string) =>
      execFileSync("git", ["config", "--file", gitconfig, "--get", key], { encoding: "utf8" }).trim();
    expect(execGit("user.name")).toBe("Fixture Name");
    expect(execGit("user.email")).toBe("fixture@example.com");
    expect(execGit("push.useForceIfIncludes")).toBe("true");
  }, 60_000);

  it("credentials + env-vars: the generated file carries the seed identity and token, not empty values", () => {
    const { root, home } = makeToolbox();
    writeFileSync(join(root, ".setup", "digitalocean_token.txt"), "do-fixture-token\n");
    const r = runInToolbox(["credentials", "env-vars", "--json"], root, home);
    expect(r.status).toBe(0);
    const sourced = (name: string) =>
      execFileSync("bash", ["-c", `source '${join(root, ".runtime", "env-vars.sh")}'; printf '%s' "$${name}"`], {
        encoding: "utf8",
        env: { PATH: process.env["PATH"] ?? "", HOME: home },
      });
    expect(sourced("USER_EMAIL")).toBe("fixture@example.com");
    expect(sourced("DIGITALOCEAN_API_TOKEN")).toBe("do-fixture-token");
  }, 60_000);

  it("--json keeps step noise off stdout: the full stdout parses as pure JSON", () => {
    const { root, home } = makeToolbox();
    const r = runInToolbox(["credentials", "--json"], root, home);
    expect(r.status).toBe(0);
    const parsed = JSON.parse(r.stdout) as unknown;
    expect(Array.isArray(parsed)).toBe(true);
    expect((parsed as { step: string }[]).map((x) => x.step)).toContain("credentials");
  }, 60_000);

  it("an unknown step name is a misuse failure naming the valid set", () => {
    const { root, home } = makeToolbox();
    const r = runInToolbox(["not-a-step"], root, home);
    expect(r.status).toBe(2);
    expect(r.output).toContain("unknown step");
    expect(r.output).toContain("--list");
  }, 60_000);
});

// The guard steps through the orchestrator: on by default, back after a rebuild or a lost home, off with the
// opt-out file, and a failing gate stops setup like any other failing step. The real step bodies run against a
// throwaway home with a freshly generated tier snapshot; nothing touches the real home.
describe("setup claude-guard copilot-guard (default-on)", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  });

  function world(): { env: NodeJS.ProcessEnv; home: string; snapshot: string } {
    const dir = mkdtempSync(join(tmpdir(), "sfr-guard-"));
    roots.push(dir);
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    mkdirSync(join(dir, "devenv-root", "repos", "clone"), { recursive: true });
    mkdirSync(join(dir, "devenv-root", ".devcontainer"), { recursive: true });
    const snapshot = join(dir, "tiers.json");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_STATE_HOME: join(dir, "state"),
      COPILOT_HOME: join(home, ".copilot"),
      // A clone layout: the open and lock steps that bracket the named steps skip themselves.
      DEVENV_TOOLBOX_ROOT: join(dir, "devenv-root", "repos", "clone"),
      DEVENV_ROOT: join(dir, "devenv-root"),
      DEVENV_TIER_SNAPSHOT: snapshot,
      DEVENV_CLAUDE_MANAGED_SETTINGS: join(dir, "managed-settings.json"),
    };
    const gen = spawnSync(process.execPath, [join(REPO_ROOT, "tools", "internal", "devenv-generate-descriptor-outputs.ts"), "--write", "--only", "tier-snapshot"], { encoding: "utf8", env });
    expect(gen.status).toBe(0);
    return { env, home, snapshot };
  }
  const setup = (env: NodeJS.ProcessEnv): { status: number | null; results: { step: string; status: string }[]; output: string } => {
    const r = spawnSync(process.execPath, [TOOL, "claude-guard", "copilot-guard", "--json"], { encoding: "utf8", env });
    let results: { step: string; status: string }[] = [];
    try {
      results = JSON.parse(r.stdout) as { step: string; status: string }[];
    } catch {
      // a run that printed no JSON leaves the results empty; the assertions on status and output say why
    }
    return { status: r.status, results, output: `${r.stdout}${r.stderr}` };
  };
  const claudeSettings = (home: string): string => join(home, ".claude", "settings.json");
  const copilotHook = (home: string): string => join(home, ".copilot", "hooks", "devenv-guard.json");
  const installed = (home: string): boolean => existsSync(claudeSettings(home)) && readFileSync(claudeSettings(home), "utf8").includes("tools/guard/engine.ts") && existsSync(copilotHook(home));

  it("installs both lanes on a fresh home with no flag or opt-out file", () => {
    const w = world();
    const r = setup(w.env);
    expect(r.status, r.output).toBe(0);
    expect(r.results.map((x) => x.step)).toEqual(["guard-open", "claude-guard", "copilot-guard", "guard-lock"]);
    expect(r.results.map((x) => x.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(installed(w.home)).toBe(true);
  });

  it("brings the guard back by itself after a rebuild or a lost home, and removes it again for an opt-out", () => {
    const w = world();
    expect(setup(w.env).status).toBe(0);
    // A lost home: everything under it is gone, the opt-out file included.
    rmSync(w.home, { recursive: true, force: true });
    mkdirSync(w.home, { recursive: true });
    expect(installed(w.home)).toBe(false);
    expect(setup(w.env).status).toBe(0);
    expect(installed(w.home)).toBe(true);
    // The opt-out file survives in a persisted home and wins on the next run.
    mkdirSync(join(w.home, ".config", "devenv"), { recursive: true });
    writeFileSync(join(w.home, ".config", "devenv", "guard-disabled"), "");
    expect(setup(w.env).status).toBe(0);
    expect(existsSync(copilotHook(w.home))).toBe(false);
    expect(readFileSync(claudeSettings(w.home), "utf8")).not.toContain("tools/guard/engine.ts");
  });

  it("a failing gate stops setup at that step, names it, and skips the steps after it", () => {
    const w = world();
    writeFileSync(w.snapshot, "{}\n");
    const r = setup(w.env);
    expect(r.status).toBe(1);
    expect(r.results.map((x) => x.status)).toEqual(["ok", "failed", "skipped", "skipped"]);
    expect(r.output).toContain("WARNING: the command guard is NOT being installed");
    expect(installed(w.home)).toBe(false);
  });
});
