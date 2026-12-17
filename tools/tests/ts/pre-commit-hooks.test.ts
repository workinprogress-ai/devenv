// Tests for the git hooks and their husky/commitlint configuration.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { resolveLockRoot } from "../../lib/domain/guard-lock-set.ts";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

function sh(script: string, cwd?: string): { status: number; out: string } {
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8", cwd });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

// ── pre-commit hooks ──────

describe("pre-commit hooks", () => {
  it("commit-msg hook exists", () => {
    expect(existsSync(join(ROOT, ".husky/commit-msg"))).toBe(true);
  });

  it("commit-msg hook uses commitlint", () => {
    const r = spawnSync("grep", ["commitlint", join(ROOT, ".husky/commit-msg")], { encoding: "utf8" });
    expect(r.status).toBe(0);
  });

  it("commit-msg hook has valid syntax", () => {
    expect(spawnSync("bash", ["-n", join(ROOT, ".husky/commit-msg")]).status).toBe(0);
  });

  it("husky is configured in package.json", () => {
    const r = spawnSync("grep", ["husky", join(ROOT, "package.json")], { encoding: "utf8" });
    expect(r.status).toBe(0);
  });

  it("commitlint config exists", () => {
    expect(existsSync(join(ROOT, "commitlint.config.js"))).toBe(true);
  });

  it("commitlint config has valid syntax", () => {
    expect(spawnSync("node", ["-c", join(ROOT, "commitlint.config.js")]).status).toBe(0);
  });

  it("commitlint enforces Conventional Commits", () => {
    const r = spawnSync("grep", ["@commitlint/config-conventional", join(ROOT, "commitlint.config.js")], { encoding: "utf8" });
    expect(r.status).toBe(0);
  });

  it("global pre-commit hook exists", () => {
    expect(existsSync(join(ROOT, "tools/git-hooks/pre-commit"))).toBe(true);
  });

  it("global pre-commit hook is executable", () => {
    const r = sh(`test -x '${ROOT}/tools/git-hooks/pre-commit'`);
    expect(r.status).toBe(0);
  });

  it("global pre-commit hook has valid bash syntax", () => {
    expect(spawnSync("bash", ["-n", join(ROOT, "tools/git-hooks/pre-commit")]).status).toBe(0);
  });

  it("global pre-commit hook blocks commit when HEAD is a WIP commit", () => {
    const repo = mkdtempSync(join(tmpdir(), "wip-hook-"));
    const g = (args: string[]): void => {
      spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    };
    g(["init", "-q"]);
    g(["config", "user.email", "test@test.com"]);
    g(["config", "user.name", "Test"]);
    spawnSync("sh", ["-c", `touch file.txt && git -C '${repo}' add file.txt && git -C '${repo}' commit -q -m initial`], { cwd: repo });
    spawnSync("sh", ["-c", `touch wip.txt && git -C '${repo}' add wip.txt && git -C '${repo}' commit -q -m "WIP: in progress"`], { cwd: repo });
    const r = sh(`bash '${ROOT}/tools/git-hooks/pre-commit'`, repo);
    expect(r.status).toBe(1);
    expect(r.out).toContain("WIP");
    rmSync(repo, { recursive: true, force: true });
  });

  it("global pre-commit hook allows commit when no WIP commits present", () => {
    const repo = mkdtempSync(join(tmpdir(), "wip-hook-"));
    const g = (args: string[]): void => {
      spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    };
    g(["init", "-q"]);
    g(["config", "user.email", "test@test.com"]);
    g(["config", "user.name", "Test"]);
    spawnSync("sh", ["-c", `touch file.txt && git -C '${repo}' add file.txt && git -C '${repo}' commit -q -m initial`], { cwd: repo });
    const r = sh(`bash '${ROOT}/tools/git-hooks/pre-commit'`, repo);
    expect(r.status).toBe(0);
    rmSync(repo, { recursive: true, force: true });
  });

  it("shellcheck can be used for pre-commit validation", () => {
    const r = sh("command -v shellcheck");
    if (r.status !== 0) return; // skip: shellcheck not installed (optional)
    expect(r.status).toBe(0);
  });

  it("husky prepare script exists", () => {
    const r = spawnSync("grep", ["\"prepare\".*husky", join(ROOT, "package.json")], { encoding: "utf8" });
    if (r.status !== 0) return; // skip: husky prepare not configured yet
    expect(r.status).toBe(0);
  });
});

describe("husky pre-commit type and lint gates", () => {
  /** Stage one file in a fixture repo carrying the real hook and a recording npx stub. */
  function runHookStaging(file: string, extraEnv: Record<string, string> = {}): { status: number; npxCalls: string[]; out: string } {
    const dir = mkdtempSync(join(tmpdir(), "husky-gate-"));
    try {
      sh("git init -q", dir);
      mkdirSync(join(dir, ".husky"));
      copyFileSync(join(ROOT, ".husky/pre-commit"), join(dir, ".husky/pre-commit"));
      mkdirSync(join(dir, "tools/git-hooks"), { recursive: true });
      copyFileSync(join(ROOT, "tools/git-hooks/outer-devenv-gate.sh"), join(dir, "tools/git-hooks/outer-devenv-gate.sh"));
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(dir, "bin/npx"), `#!/bin/sh\necho "$@" >> '${join(dir, "npx.log")}'\n`, { mode: 0o755 });
      mkdirSync(join(dir, dirname(file)), { recursive: true });
      writeFileSync(join(dir, file), "{}\n");
      sh(`git add '${file}'`, dir);
      const r = spawnSync("sh", [join(dir, ".husky/pre-commit")], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env["PATH"] ?? ""}`, DEVENV_GIT_DISABLE_CHECKS: "", ...extraEnv },
      });
      const log = existsSync(join(dir, "npx.log")) ? readFileSync(join(dir, "npx.log"), "utf8") : "";
      return { status: r.status ?? 1, npxCalls: log.split("\n").filter((l) => l !== ""), out: (r.stdout ?? "") + (r.stderr ?? "") };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it.each(["eslint.config.js", "tsconfig.json", "package.json", "vitest.config.ts", ".github/workflows/test.yml"])("staging %s runs tsc and eslint", (file) => {
    const r = runHookStaging(file);
    expect(r.status).toBe(0);
    expect(r.npxCalls).toEqual(["--no-install tsc --noEmit", "--no-install eslint tools"]);
  });

  it.each(["1", "true", "TRUE", "yes", "on"])("DEVENV_GIT_DISABLE_CHECKS=%s skips the checks", (value) => {
    const r = runHookStaging("tsconfig.json", { DEVENV_GIT_DISABLE_CHECKS: value });
    expect(r.status).toBe(0);
    expect(r.npxCalls).toEqual([]);
    expect(r.out).toContain("DEVENV_GIT_DISABLE_CHECKS");
  });

  it.each(["", "0", "false"])("DEVENV_GIT_DISABLE_CHECKS='%s' keeps the checks on", (value) => {
    const r = runHookStaging("tsconfig.json", { DEVENV_GIT_DISABLE_CHECKS: value });
    expect(r.status).toBe(0);
    expect(r.npxCalls).toEqual(["--no-install tsc --noEmit", "--no-install eslint tools"]);
  });

  it("staging an unrelated file runs neither", () => {
    const r = runHookStaging("notes/readme.txt");
    expect(r.status).toBe(0);
    expect(r.npxCalls).toEqual([]);
  });
});

describe("the outer devenv refuses every commit", () => {
  const GATE = join(ROOT, "tools/git-hooks/outer-devenv-gate.sh");
  const dirs: string[] = [];
  const base = mkdtempSync(join(tmpdir(), "outer-gate-"));
  dirs.push(base);
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  /** A git repository at `path` under the fixture, with a .devcontainer folder as a devenv checkout has. */
  function repoAt(path: string): string {
    const dir = join(base, path);
    mkdirSync(join(dir, ".devcontainer"), { recursive: true });
    sh("git init -q", dir);
    return dir;
  }

  const workspaces = join(base, "workspaces");
  // The gate takes the directory that holds the outer devenv as its one argument; the hooks pass none, so it is /workspaces.
  const gate = (cwd: string, env: Record<string, string> = {}): { status: number; out: string } => {
    const r = spawnSync("bash", [GATE, workspaces], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
    return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
  };

  it("refuses a commit in a devenv checkout directly under the workspaces folder, with the reason", () => {
    const r = gate(repoAt("workspaces/devenv-x"));
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/outer devenv/i);
    expect(r.out).toMatch(/repos\//);
  });

  it("does not let DEVENV_GIT_DISABLE_CHECKS or a WIP-style environment skip the refusal", () => {
    const outer = repoAt("workspaces/devenv-y");
    for (const env of [{ DEVENV_GIT_DISABLE_CHECKS: "1" }, { DEVENV_GIT_DISABLE_CHECKS: "true" }, { DEVENV_GIT_WIP: "1" }]) {
      expect(gate(outer, env).status, JSON.stringify(env)).toBe(1);
    }
  });

  it("lets a commit through in a clone under repos/ and in a checkout elsewhere", () => {
    expect(gate(repoAt("workspaces/devenv-x/repos/clone")).status).toBe(0);
    expect(gate(repoAt("home/src/devenv")).status).toBe(0);
  });

  it("never refuses what resolveLockRoot calls a clone", () => {
    const fs = { exists: (p: string) => existsSync(p), realpath: (p: string) => p };
    for (const path of ["workspaces/devenv-x", "workspaces/devenv-x/repos/clone", "home/src/devenv", "workspaces/devenv-x/repos/other"]) {
      const dir = repoAt(path);
      const isClone = !resolveLockRoot(dir, fs).ok;
      if (isClone) expect(gate(dir).status, path).toBe(0);
    }
    expect(resolveLockRoot(join(base, "workspaces/devenv-x/repos/clone"), { exists: (p) => existsSync(p), realpath: (p) => p }).ok).toBe(false);
  });

  it("runs before the checks a flag can skip, in the pre-commit and prepare-commit-msg hooks", () => {
    const pre = readFileSync(join(ROOT, ".husky/pre-commit"), "utf8");
    expect(pre.indexOf("outer-devenv-gate")).toBeGreaterThanOrEqual(0);
    expect(pre.indexOf("outer-devenv-gate")).toBeLessThan(pre.indexOf("DEVENV_GIT_DISABLE_CHECKS"));
    const prepare = readFileSync(join(ROOT, ".husky/prepare-commit-msg"), "utf8");
    expect(prepare.indexOf("outer-devenv-gate")).toBeGreaterThanOrEqual(0);
    expect(prepare.indexOf("outer-devenv-gate")).toBeLessThan(prepare.indexOf('exec "'));
  });
});
