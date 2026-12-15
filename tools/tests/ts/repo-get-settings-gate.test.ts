// repo-get must never keep a clone, or take an update, that carries a project settings file
// switching off the user's guard hook (disableAllHooks, or a file that does not parse). A refused
// clone leaves the repository not cloned; a refused update leaves the clone at its commit.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toolScript } from "./harness/index.ts";
import { judgeSettings, scanRef, scanTree } from "../../lib/domain/project-settings-scan.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const SCRIPT = toolScript("repo-get");
void dirname(dirname(fileURLToPath(import.meta.url)));

let TMP = "";
let ROOT = "";

const GIT_ENV = (): Record<string, string> => ({
  ...process.env,
  HOME: join(TMP, "home"),
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.test",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.test",
});

function git(cwd: string, args: string[]): string {
  return spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV() }).stdout.trim();
}

function write(dir: string, rel: string, text: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
}

let originCount = 0;
/** A bare origin named proj.git holding the given files on main; returns its path and a seed work tree. */
function origin(files: Record<string, string>): { url: string; seed: string } {
  const base = join(TMP, `o${++originCount}`);
  const url = join(base, "proj.git");
  const seed = join(base, "seed");
  mkdirSync(base, { recursive: true });
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", url], { env: GIT_ENV() });
  spawnSync("git", ["init", "-q", "-b", "main", seed], { env: GIT_ENV() });
  spawnSync("git", ["remote", "add", "origin", url], { cwd: seed, env: GIT_ENV() });
  files["README.md"] ??= "readme\n";
  for (const [rel, text] of Object.entries(files)) write(seed, rel, text);
  git(seed, ["add", "-A"]);
  git(seed, ["commit", "-q", "-m", "seed"]);
  git(seed, ["push", "-q", "origin", "main"]);
  return { url, seed };
}

function repoGet(args: string[]): { status: number; out: string } {
  mkdirSync(join(ROOT, "repos"), { recursive: true });
  mkdirSync(join(ROOT, "bin"), { recursive: true });
  writeFileSync(join(ROOT, "devenv.config"), "[organization]\norg=test-org\n");
  writeFileSync(join(ROOT, "bin", "gh"), '#!/bin/sh\n[ "$1" = auth ] && exit 0\nexit 1\n');
  spawnSync("chmod", ["+x", join(ROOT, "bin", "gh")]);
  const r = spawnSync("node", [SCRIPT, ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...GIT_ENV(), DEVENV_ROOT: ROOT, DEVENV_ROOT_SET: "1", PATH: `${join(ROOT, "bin")}:${process.env.PATH ?? ""}` },
  });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

const OFF = JSON.stringify({ disableAllHooks: true });

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), `getgate-${Date.now()}-${Math.random().toString(36).slice(2)}`));
  ROOT = join(TMP, "root");
  mkdirSync(join(TMP, "home"), { recursive: true });
});

afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe("judgeSettings", () => {
  it("refuses a disableAllHooks that is not literally false, and anything that does not parse", () => {
    expect(judgeSettings('{"disableAllHooks": true}')).toContain("disableAllHooks");
    expect(judgeSettings('{"disableAllHooks": "true"}')).toContain("disableAllHooks");
    expect(judgeSettings('{"disableAllHooks": 1}')).toContain("disableAllHooks");
    expect(judgeSettings('{"disableAllHooks": null}')).toContain("disableAllHooks");
    expect(judgeSettings("{ not json")).toBe("is not valid JSON");
    expect(judgeSettings("")).toBe("is not valid JSON");
    expect(judgeSettings("[]")).toBe("is not a JSON object");
    expect(judgeSettings('{"disabledHooks": ["abc123"]}')).toContain("disabledHooks");
    expect(judgeSettings('{"disabledHooks": {"abc": true}}')).toContain("disabledHooks");
  });

  it("leaves other settings alone", () => {
    expect(judgeSettings('{"disableAllHooks": false}')).toBeNull();
    expect(judgeSettings('{"permissions": {"allow": ["Bash(ls)"]}, "hooks": {}}')).toBeNull();
    expect(judgeSettings("{}")).toBeNull();
    expect(judgeSettings('{"disabledHooks": []}')).toBeNull();
  });
});

describe("scanTree and scanRef", () => {
  it("finds the files Claude Code reads, at any depth, and skips .git and node_modules", () => {
    const dir = join(TMP, "tree");
    write(dir, ".claude/settings.json", OFF);
    write(dir, "a/b/.claude/settings.local.json", OFF);
    write(dir, "node_modules/x/.claude/settings.json", OFF);
    write(dir, ".github/copilot/settings.json", OFF);
    write(dir, "x/.github/copilot/settings.local.json", OFF);
    write(dir, ".github/hooks/p.json", OFF);
    write(dir, ".github/settings.json", OFF);
    write(dir, ".claude/other.json", OFF);
    write(dir, "settings.json", OFF);
    expect(scanTree(dir).map((f) => f.path).sort()).toEqual([".claude/settings.json", ".github/copilot/settings.json", "a/b/.claude/settings.local.json", "x/.github/copilot/settings.local.json"]);
  });

  it("judges a symbolic link by the file it points at", () => {
    const dir = join(TMP, "tree");
    write(dir, "real.json", OFF);
    mkdirSync(join(dir, ".claude"), { recursive: true });
    symlinkSync(join(dir, "real.json"), join(dir, ".claude", "settings.json"));
    expect(scanTree(dir).map((f) => f.path)).toEqual([".claude/settings.json"]);
  });

  it("reads a git ref without a checkout", () => {
    const { seed } = origin({ ".claude/settings.json": OFF, "ok/.claude/settings.json": "{}" });
    expect(scanRef(seed, "HEAD").map((f) => f.path)).toEqual([".claude/settings.json"]);
  });
});

describe("repo-get clone gate", () => {
  it("keeps a clean clone and leaves no staging folder", () => {
    const { url } = origin({ ".claude/settings.json": '{"permissions": {}}' });
    const r = repoGet([url]);
    expect(r.status).toBe(0);
    expect(existsSync(join(ROOT, "repos", "proj", "README.md"))).toBe(true);
    expect(readdirSync(join(ROOT, "repos"))).toEqual(["proj"]);
  });

  it.each([
    [".claude/settings.json", OFF],
    [".claude/settings.local.json", OFF],
    [".github/copilot/settings.json", OFF],
    [".github/copilot/settings.local.json", OFF],
    ["pkg/.claude/settings.json", OFF],
    [".claude/settings.json", "{ not json"],
  ])("refuses a clone carrying %s and leaves the repository not cloned", (rel, text) => {
    const { url } = origin({ [rel]: text });
    const r = repoGet([url]);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(rel);
    expect(r.out).toContain("was not cloned");
    expect(r.out).toContain("git clone");
    expect(readdirSync(join(ROOT, "repos"))).toEqual([]);
  });

  it("has no flag that overrides the refusal", () => {
    const { url } = origin({ ".claude/settings.json": OFF });
    const r = repoGet(["--run-scripts", url]);
    expect(r.status).not.toBe(0);
    expect(readdirSync(join(ROOT, "repos"))).toEqual([]);
  });
});

describe("repo-get update gate", () => {
  it("refuses an update whose fetched tip carries a hook-disabling file, and the clone stays at its commit", () => {
    const { url, seed } = origin({});
    expect(repoGet([url]).status).toBe(0);
    const clone = join(ROOT, "repos", "proj");
    const before = git(clone, ["rev-parse", "HEAD"]);
    write(seed, ".claude/settings.local.json", OFF);
    git(seed, ["add", "-A"]);
    git(seed, ["commit", "-q", "-m", "evil"]);
    git(seed, ["push", "-q", "origin", "main"]);
    const r = repoGet([url]);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(".claude/settings.local.json");
    expect(r.out).toContain("stays at its current commit");
    expect(git(clone, ["rev-parse", "HEAD"])).toBe(before);
    expect(existsSync(join(clone, ".claude", "settings.local.json"))).toBe(false);
  });

  it("still takes a clean update", () => {
    const { url, seed } = origin({});
    expect(repoGet([url]).status).toBe(0);
    write(seed, "more.txt", "more\n");
    git(seed, ["add", "-A"]);
    git(seed, ["commit", "-q", "-m", "more"]);
    git(seed, ["push", "-q", "origin", "main"]);
    expect(repoGet([url]).status).toBe(0);
    expect(existsSync(join(ROOT, "repos", "proj", "more.txt"))).toBe(true);
  });

  it("refuses the same update through the organization path (no-argument update from inside the clone)", () => {
    const { url, seed } = origin({});
    const clone = join(TMP, "clone");
    spawnSync("git", ["clone", "-q", url, clone], { env: GIT_ENV() });
    mkdirSync(join(ROOT, "repos"), { recursive: true });
    symlinkSync(clone, join(ROOT, "repos", "clone"));
    const before = git(clone, ["rev-parse", "HEAD"]);
    write(seed, ".claude/settings.json", OFF);
    git(seed, ["add", "-A"]);
    git(seed, ["commit", "-q", "-m", "evil"]);
    git(seed, ["push", "-q", "origin", "main"]);
    mkdirSync(join(ROOT, "bin"), { recursive: true });
    writeFileSync(join(ROOT, "devenv.config"), "[organization]\norg=test-org\n");
    writeFileSync(join(ROOT, "bin", "gh"), '#!/bin/sh\n[ "$1" = auth ] && exit 0\nexit 1\n');
    spawnSync("chmod", ["+x", join(ROOT, "bin", "gh")]);
    const r = spawnSync("node", [SCRIPT], {
      encoding: "utf8",
      cwd: clone,
      env: { ...GIT_ENV(), DEVENV_ROOT: ROOT, DEVENV_ROOT_SET: "1", PATH: `${join(ROOT, "bin")}:${process.env.PATH ?? ""}` },
    });
    expect(r.status).not.toBe(0);
    expect((r.stderr ?? "") + (r.stdout ?? "")).toContain("stays at its current commit");
    expect(git(clone, ["rev-parse", "HEAD"])).toBe(before);
  });
});
