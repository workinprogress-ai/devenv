// Provision steps must never fall back to a real home directory: a step run
// without HOME has to fail, not write into /home/vscode (or a relative path).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { home } from "../../ts/setup-steps/lib.ts";

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const STEPS_DIR = join(ROOT, "tools", "ts", "setup-steps");

let savedHome: string | undefined;
beforeEach(() => {
  savedHome = process.env["HOME"];
});
afterEach(() => {
  if (savedHome === undefined) delete process.env["HOME"];
  else process.env["HOME"] = savedHome;
});

describe("home()", () => {
  it("returns HOME when it is set", () => {
    process.env["HOME"] = "/some/fixture/home";
    expect(home()).toBe("/some/fixture/home");
  });

  it("throws HOME-is-unset when HOME is unset", () => {
    delete process.env["HOME"];
    expect(() => home()).toThrow(/HOME-is-unset/);
  });

  it("throws HOME-is-unset when HOME is empty", () => {
    process.env["HOME"] = "";
    expect(() => home()).toThrow(/HOME-is-unset/);
  });
});

describe("setup step modules", () => {
  const steps = readdirSync(STEPS_DIR).filter((f) => f.endsWith(".ts") && f !== "lib.ts");

  it("finds the step modules", () => {
    expect(steps.length).toBeGreaterThan(10);
  });

  // lib.ts is the only place that reads HOME; every other step goes through
  // home(), so a missing HOME fails in one place instead of being papered over
  // with a per-step default.
  it.each(steps)("%s reads HOME only through home()", (step) => {
    const text = readFileSync(join(STEPS_DIR, step), "utf8");
    expect(text).not.toMatch(/process\.env(?:\.HOME\b|\[\s*["']HOME["']\s*\])/);
  });
});

describe("a provision step run without HOME", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "provision-home-"));
    mkdirSync(join(scratch, "toolbox", ".setup"), { recursive: true });
    writeFileSync(join(scratch, "toolbox", ".setup", "name.txt"), "Test User\n");
  });
  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  it("devenvrc exits non-zero naming HOME-is-unset and writes nothing", () => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "HOME") env[k] = v;
    env["DEVENV_TOOLBOX_ROOT"] = join(scratch, "toolbox");
    const r = spawnSync("node", [join(STEPS_DIR, "devenvrc.ts")], { encoding: "utf8", env, cwd: scratch });
    expect(r.status).not.toBe(0);
    expect((r.stdout ?? "") + (r.stderr ?? "")).toContain("HOME-is-unset");
    expect(existsSync(join(scratch, ".devenvrc"))).toBe(false);
    expect(readdirSync(scratch)).toEqual(["toolbox"]);
  });
});

describe("devenvrc seed check", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "devenvrc-seed-"));
    mkdirSync(join(scratch, "home"), { recursive: true });
    mkdirSync(join(scratch, "toolbox"), { recursive: true });
  });
  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  function runDevenvrc(): { status: number; out: string } {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    env["HOME"] = join(scratch, "home");
    env["DEVENV_TOOLBOX_ROOT"] = join(scratch, "toolbox");
    const r = spawnSync("node", [join(STEPS_DIR, "devenvrc.ts")], { encoding: "utf8", env, cwd: scratch });
    return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
  }

  it("refuses a fallback root with no host seed files and writes nothing", () => {
    const r = runDevenvrc();
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("name.txt");
    expect(r.out).toContain(join(scratch, "toolbox"));
    expect(existsSync(join(scratch, "home", ".devenvrc"))).toBe(false);
  });

  it("writes the rc when the root carries the host seed files", () => {
    mkdirSync(join(scratch, "toolbox", ".setup"), { recursive: true });
    writeFileSync(join(scratch, "toolbox", ".setup", "name.txt"), "Test User\n");
    const r = runDevenvrc();
    expect(r.status).toBe(0);
    const rc = readFileSync(join(scratch, "home", ".devenvrc"), "utf8");
    expect(rc).toContain(`DEVENV_ROOT:-${join(scratch, "toolbox")}`);
  });

  // nonomatch: the rc looks for sockets by wildcard, and zsh stops a function at a wildcard without a match.
  it.each([
    ["bash", "/bin/bash", []],
    ["zsh", "/usr/bin/zsh", ["-f", "-o", "nonomatch"]],
  ])("writes an rc that marks its own git calls as a devenv tool's, and leaves the shell unmarked, in %s", (_, shell, options) => {
    mkdirSync(join(scratch, "toolbox", ".setup"), { recursive: true });
    writeFileSync(join(scratch, "toolbox", ".setup", "name.txt"), "Test User\n");
    runDevenvrc();
    const bin = join(scratch, "bin");
    const calls = join(scratch, "calls");
    mkdirSync(bin);
    // Listing a stale credential helper makes the rc clean it up, which is a second and a third git call.
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "\${DEVENV_IN_TOOL:-unmarked} $*" >> '${calls}'\necho helper=/tmp/vscode-remote-containers-x.js\n`, { mode: 0o755 });
    writeFileSync(join(bin, "sudo"), '#!/bin/sh\nexec "$@"\n', { mode: 0o755 });
    const r = spawnSync(shell, [...options, "-c", '. "$HOME/.devenvrc"; echo "marker=${DEVENV_IN_TOOL-unset}"'], {
      encoding: "utf8",
      cwd: scratch,
      env: { HOME: join(scratch, "home"), PATH: `${bin}:/usr/bin:/bin` },
    });
    expect(r.stdout).toContain("marker=unset");
    const lines = readFileSync(calls, "utf8").trim().split("\n");
    expect(lines).toContain("1 config --global --unset-all credential.helper");
    expect(lines.filter((l) => !l.startsWith("1 "))).toEqual([]);
  });
});
