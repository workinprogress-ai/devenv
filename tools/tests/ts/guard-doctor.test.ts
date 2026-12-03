// guard-doctor, run as the real tool under a temp home, config home and descriptors root. The
// live layer is driven with a stub `claude` on PATH; the real host is never started.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { addGrant, grantsPath } from "../../guard/grants.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const TOOL = join(REPO, "tools", "ts", "guard-doctor.ts");
const STEP = join(REPO, "tools", "ts", "setup-steps", "claude-guard.ts");
const GENERATOR = join(REPO, "tools", "internal", "devenv-generate-descriptor-outputs.ts");
const scratch = mkdtempSync(join(tmpdir(), "guard-doctor-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function world(): { env: NodeJS.ProcessEnv; home: string; flag: string; snapshot: string; state: string } {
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
    DEVENV_TOOLBOX_ROOT: REPO,
    DEVENV_ROOT: join(dir, "root"),
    DEVENV_TIER_SNAPSHOT: snapshot,
  };
  expect(spawnSync(process.execPath, [GENERATOR, "--write", "--only", "tier-snapshot"], { env, encoding: "utf8" }).status).toBe(0);
  return { env, home, flag: join(home, ".config", "devenv", "guard-enabled"), snapshot, state };
}
const doctor = (env: NodeJS.ProcessEnv, args: string[] = []): { status: number | null; out: string } => {
  const r = spawnSync(process.execPath, [TOOL, ...args], { env, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const enable = (flag: string): void => {
  mkdirSync(join(flag, ".."), { recursive: true });
  writeFileSync(flag, "");
};
const install = (env: NodeJS.ProcessEnv): void => {
  expect(spawnSync(process.execPath, [STEP], { env, encoding: "utf8" }).status).toBe(0);
};

describe("guard-doctor: the offline layers", () => {
  it("a default machine is inert and healthy: every check passes", () => {
    const w = world();
    const r = doctor(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/ok\s+script/);
    expect(r.out).toMatch(/ok\s+wiring\s+inert/);
    expect(r.out).toMatch(/ok\s+snapshot/);
    expect(r.out).toMatch(/ok\s+grants\s+no grants in force/);
  });

  it("an installed, enabled guard passes", () => {
    const w = world();
    enable(w.flag);
    install(w.env);
    const r = doctor(w.env);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/ok\s+wiring\s+installed/);
  });

  it("the flag without the hook, and the hook without the flag, each fail with the repair", () => {
    const w = world();
    enable(w.flag);
    const noHook = doctor(w.env);
    expect(noHook.status).toBe(1);
    expect(noHook.out).toMatch(/FAIL\s+wiring\s+the enable flag exists but no hook/);
    expect(noHook.out).toContain("fix: setup claude-guard");
    install(w.env);
    rmSync(w.flag);
    const noFlag = doctor(w.env);
    expect(noFlag.status).toBe(1);
    expect(noFlag.out).toMatch(/FAIL\s+wiring\s+the hook is installed but the enable flag is absent/);
  });

  it("a hook that points at another script fails", () => {
    const w = world();
    enable(w.flag);
    mkdirSync(join(w.home, ".claude"), { recursive: true });
    writeFileSync(
      join(w.home, ".claude", "settings.json"),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node /elsewhere/tools/guard/engine.ts" }] }] } }),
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

  it("a snapshot that is stale against the descriptors fails, naming the command that regenerates it", () => {
    const w = world();
    writeFileSync(w.snapshot, JSON.stringify({ schema: 1, commands: {} }));
    const r = doctor(w.env);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/FAIL\s+snapshot\s+the tier snapshot is stale/);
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
    expect(h.out).toContain("Usage: guard-doctor");
  });
});

describe("guard-doctor: --live, with a stub claude", () => {
  function withClaude(output: string, w: ReturnType<typeof world>): NodeJS.ProcessEnv {
    const bin = mkdtempSync(join(scratch, "bin-"));
    const stub = join(bin, "claude");
    writeFileSync(stub, `#!/bin/bash\ncat <<'EOF'\n${output}\nEOF\n`);
    chmodSync(stub, 0o755);
    return { ...w.env, PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}` };
  }

  it("passes when the host reports the hook refused the prohibited command", () => {
    const w = world();
    const r = doctor(withClaude('{"type":"tool_result","content":"`gh` is not available to agents in this workspace."}', w), ["--live"]);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/ok\s+live\s+a real Claude call .* was refused/);
  });

  it("fails loudly when the prohibited command actually ran", () => {
    const w = world();
    const r = doctor(withClaude("gh version 2.40.0 (2024-01-01)", w), ["--live"]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/FAIL\s+live\s+a real Claude call to a prohibited command RAN/);
  });

  it("is inconclusive, and fails, when the call did neither", () => {
    const w = world();
    const r = doctor(withClaude("something else", w), ["--live"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("inconclusive");
  });

  it("does not start Claude without --live", () => {
    const w = world();
    const r = doctor(withClaude("gh version 2.40.0", w));
    expect(r.out).not.toMatch(/live/);
    expect(r.status).toBe(0);
  });
});
