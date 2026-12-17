// The runner's opt-in --skip-fork-unless-changed flag, exercised against a fixture checkout with a stub
// pnpm that records its arguments. The real gate script is never run here: it sanctions the live setup
// chain, and these tests only need to see which vitest arguments it would have used.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "./harness/run-tool.ts";

const EXCLUDE = "tools/tests/ts/fork-*.test.ts";
let tmp = "";
let root = "";
let argsLog = "";

function put(path: string, body: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), body);
}
const git = (...args: string[]) =>
  spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", root, ...args], { encoding: "utf8" });

function runner(...args: string[]) {
  writeFileSync(argsLog, "");
  const r = spawnSync("bash", [join(root, "tools/tests/run-devenv-tests.sh"), ...args], {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, PATH: `${join(tmp, "bin")}${delimiter}${process.env["PATH"] ?? ""}` },
  });
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), vitestArgs: readFileSync(argsLog, "utf8") };
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "devenv-runner-test-"));
  root = join(tmp, "checkout");
  argsLog = join(tmp, "pnpm-args.log");
  mkdirSync(join(tmp, "bin"));
  writeFileSync(join(tmp, "bin", "pnpm"), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${argsLog}"\nexit 0\n`);
  chmodSync(join(tmp, "bin", "pnpm"), 0o755);

  mkdirSync(join(root, "tools/tests/ts/harness"), { recursive: true });
  copyFileSync(join(REPO_ROOT, "tools/tests/run-devenv-tests.sh"), join(root, "tools/tests/run-devenv-tests.sh"));
  copyFileSync(join(REPO_ROOT, "tools/tests/ts/harness/fork-impact.ts"), join(root, "tools/tests/ts/harness/fork-impact.ts"));
  // fork-impact.ts imports the exit-code constants; the fixture checkout needs that dependency-free file too.
  mkdirSync(join(root, "tools/lib/core"), { recursive: true });
  copyFileSync(join(REPO_ROOT, "tools/lib/core/exit-codes.ts"), join(root, "tools/lib/core/exit-codes.ts"));
  put("tools/ts/fork-export.ts", 'import "../lib/core/change-id.ts";\n');
  put("tools/ts/fork-sync.ts", "export {};\n");
  put("tools/ts/fork-setup.ts", "export {};\n");
  put("tools/lib/core/change-id.ts", "export const v = 1;\n");
  put("tools/ts/other.ts", "export {};\n");
  git("init", "-b", "master");
  git("add", "-A");
  git("commit", "-m", "init");
  git("checkout", "-b", "work");
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("run-devenv-tests.sh fork lane", () => {
  it("runs the full corpus by default: no verdict line, no exclusion", () => {
    const r = runner("--jobs", "2");
    expect(r.status).toBe(0);
    expect(r.out).not.toContain("Fork suites:");
    expect(r.vitestArgs).toContain("run --maxWorkers=2");
    expect(r.vitestArgs).not.toContain("--exclude");
  });

  it("skips the fork suites when the diff cannot affect them", () => {
    put("tools/ts/other.ts", "export const z = 1;\n");
    git("commit", "-am", "other");
    const r = runner("--skip-fork-unless-changed", "master");
    expect(r.status).toBe(0);
    expect(r.out).toContain("Fork suites: skip:");
    expect(r.vitestArgs).toContain(`--exclude ${EXCLUDE}`);
  });

  it("keeps the fork suites when a file a fork tool imports changed", () => {
    put("tools/lib/core/change-id.ts", "export const v = 2;\n");
    const r = runner("--skip-fork-unless-changed", "master");
    expect(r.out).toContain("Fork suites: run:");
    expect(r.vitestArgs).not.toContain("--exclude");
    git("checkout", "--", "tools/lib/core/change-id.ts");
  });

  it("keeps the fork suites when the base ref cannot be resolved", () => {
    const r = runner("--skip-fork-unless-changed", "no-such-ref");
    expect(r.out).toContain("Fork suites: run:");
    expect(r.vitestArgs).not.toContain("--exclude");
  });

  it("combines with the worker options", () => {
    const r = runner("--sequential", "--skip-fork-unless-changed", "master");
    expect(r.vitestArgs).toContain("--maxWorkers=1 --minWorkers=1");
    expect(r.vitestArgs).toContain(`--exclude ${EXCLUDE}`);
  });

  it("rejects the flag without a base ref", () => {
    const r = runner("--skip-fork-unless-changed");
    expect(r.status).toBe(1);
    expect(r.out).toContain("requires a base ref");
    expect(r.vitestArgs).toBe("");
  });

  it("documents the flag in the usage text", () => {
    const r = runner("--help");
    expect(r.status).toBe(0);
    expect(r.out).toContain("--skip-fork-unless-changed <base-ref>");
  });
});
