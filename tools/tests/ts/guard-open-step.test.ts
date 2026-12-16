// The setup step that opens a locked toolbox for the run, run as a process against a temporary toolbox: a lock left by the
// previous container is lifted, and the last step of the run locks it again.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { unlockTrees } from "../../lib/domain/guard-lock.ts";

const STEPS = join(import.meta.dirname, "..", "..", "ts", "setup-steps");
let root: string;
const writable = (p: string): boolean => (statSync(p).mode & 0o222) !== 0;
const run = (step: string): ReturnType<typeof spawnSync> =>
  spawnSync(process.execPath, [join(STEPS, step)], { env: { ...process.env, DEVENV_TOOLBOX_ROOT: root, DEVENV_GUARD_LOCK_HELD: "" }, encoding: "utf8" });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "guard-open-")));
  mkdirSync(join(root, "tools", "ts"), { recursive: true });
  writeFileSync(join(root, "tools", "ts", "t.ts"), "x");
  mkdirSync(join(root, "copilot", "skills"), { recursive: true });
  mkdirSync(join(root, ".devcontainer"), { recursive: true });
  writeFileSync(join(root, ".devcontainer", "devcontainer.json"), "{}");
  writeFileSync(join(root, "README.md"), "x");
  mkdirSync(join(root, ".runtime"), { recursive: true });
});

afterEach(() => {
  unlockTrees(root);
  rmSync(root, { recursive: true, force: true });
});

describe("guard-open setup step", () => {
  it("lifts a lock left by the previous container, and the lock step restores it", () => {
    expect(run("guard-lock.ts").status).toBe(0);
    for (const rel of ["tools/ts/t.ts", ".devcontainer/devcontainer.json", "README.md"]) expect(writable(join(root, rel)), rel).toBe(false);
    expect(writable(root)).toBe(false);

    const opened = run("guard-open.ts");
    expect(opened.status).toBe(0);
    for (const rel of ["tools/ts/t.ts", ".devcontainer/devcontainer.json", "README.md"]) expect(writable(join(root, rel)), rel).toBe(true);
    expect(writable(root)).toBe(true);

    expect(run("guard-lock.ts").status).toBe(0);
    expect(writable(join(root, "README.md"))).toBe(false);
  });

  it("changes nothing on a toolbox that is already open", () => {
    const first = run("guard-open.ts");
    expect(first.status).toBe(0);
    expect(writable(join(root, "tools", "ts", "t.ts"))).toBe(true);
  });
});
