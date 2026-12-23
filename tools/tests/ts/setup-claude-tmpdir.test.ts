// The claude-integration step points Claude Code's temp directory at the workspace tmp/, in the user's settings file,
// without disturbing anything else there. Every run uses a temporary home and toolbox.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rmrf, tmpDir } from "./harness/index.ts";

const STEP = join(import.meta.dirname, "..", "..", "ts", "setup-steps", "claude-integration.ts");
let base = "";
let root = "";
let file = "";
beforeEach(() => {
  base = tmpDir("claude-tmpdir");
  root = join(base, "toolbox");
  file = join(base, "home", ".claude", "settings.json");
  mkdirSync(join(root, "copilot", "skills"), { recursive: true });
  mkdirSync(join(base, "home"));
});
afterEach(() => rmrf(base));

const run = (): { status: number | null; stderr: string } => spawnSync(process.execPath, [STEP], { env: { ...process.env, HOME: join(base, "home"), DEVENV_TOOLBOX_ROOT: root }, encoding: "utf8" });
const put = (text: string): void => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};
const settings = (): unknown => JSON.parse(readFileSync(file, "utf8"));

describe("Claude Code's temp directory", () => {
  it("is set on a home without a settings file", () => {
    expect(run().status).toBe(0);
    expect(settings()).toEqual({ env: { CLAUDE_CODE_TMPDIR: join(root, "tmp") } });
  });

  it("is added beside existing settings, keeps the file's mode, and a second run changes nothing", () => {
    put(JSON.stringify({ model: "opus", env: { OTHER: "1" }, hooks: { PreToolUse: [] } }));
    chmodSync(file, 0o600);
    run();
    expect(settings()).toEqual({ model: "opus", env: { OTHER: "1", CLAUDE_CODE_TMPDIR: join(root, "tmp") }, hooks: { PreToolUse: [] } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const before = statSync(file).mtimeMs;
    run();
    expect(statSync(file).mtimeMs).toBe(before);
  });

  it("keeps a value the user set, an empty one included", () => {
    for (const value of ["/data/claude", ""]) {
      put(JSON.stringify({ env: { CLAUDE_CODE_TMPDIR: value } }));
      run();
      expect(settings()).toEqual({ env: { CLAUDE_CODE_TMPDIR: value } });
    }
  });

  it.each(["not json", "[1]", '{"env": "x"}'])("leaves %s alone, warns and lets the step finish", (text) => {
    put(text);
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("WARNING");
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(existsSync(join(base, "home", ".claude", "skills"))).toBe(true);
  });
});
