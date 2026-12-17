// The vitest lane runs with Node's compile cache on (vitest.config.ts). These tests pin the three
// properties the lane relies on: spawned tools inherit the cache, an edited source is never served
// stale, and an unusable cache directory neither fails nor hangs a spawn.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SPAWN_TIMEOUT_MS = 30_000;
let tmp = "";

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "devenv-compile-cache-test-"));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** Run a node script with an explicit cache setting; a hang surfaces as a null status. */
function runNode(script: string, cacheDir: string | undefined) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (cacheDir === undefined) delete env["NODE_COMPILE_CACHE"];
  else env["NODE_COMPILE_CACHE"] = cacheDir;
  return spawnSync("node", [script], { encoding: "utf8", env, timeout: SPAWN_TIMEOUT_MS });
}

function writeScript(name: string, body: string): string {
  const file = join(tmp, name);
  writeFileSync(file, body);
  return file;
}

describe("vitest lane compile cache", () => {
  it("is set in the worker and inherited by a spawned node child", () => {
    const cache = process.env["NODE_COMPILE_CACHE"];
    expect(cache, "vitest.config.ts sets a default cache directory").toBeTruthy();
    const probe = writeScript("probe.ts", 'import { getCompileCacheDir } from "node:module";\nconsole.log(getCompileCacheDir() ?? "none");\n');
    const r = spawnSync("node", [probe], { encoding: "utf8", env: process.env, timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(0);
    expect(r.stdout.trim().startsWith(cache as string)).toBe(true);
  });

  it("uses an ordinary directory, never a pseudo-filesystem path that hangs node", () => {
    const cache = process.env["NODE_COMPILE_CACHE"] ?? "";
    expect(cache.startsWith("/proc")).toBe(false);
    expect(cache.startsWith("/sys")).toBe(false);
  });

  it("serves the edited source, not a stale cache entry, after a file changes", () => {
    const cache = join(tmp, "cache-edit");
    const file = writeScript("edited.ts", 'const label: string = "v1";\nconsole.log(label);\n');
    expect(runNode(file, cache).stdout.trim()).toBe("v1");
    expect(runNode(file, cache).stdout.trim()).toBe("v1"); // second run reads the cache
    writeFileSync(file, 'const label: string = "v2";\nconsole.log(label);\n');
    expect(runNode(file, cache).stdout.trim()).toBe("v2");
  });

  it("still runs a spawn when the cache directory cannot be created", () => {
    const blocker = writeScript("blocker", "a plain file, not a directory");
    const file = writeScript("plain.ts", 'const n: number = 42;\nconsole.log(n);\n');
    const r = runNode(file, join(blocker, "cache"));
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("42");
  });

  it("treats an empty NODE_COMPILE_CACHE as off", () => {
    const probe = writeScript("off.ts", 'import { getCompileCacheDir } from "node:module";\nconsole.log(getCompileCacheDir() ?? "none");\n');
    const r = runNode(probe, "");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("none");
  });
});
