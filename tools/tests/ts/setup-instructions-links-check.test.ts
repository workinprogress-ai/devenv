// instructions-links-check: both host links are verified against the composed file; the step warns and never fails.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkInstructionLinks, COMPOSED_FILE, linkWarnings } from "../../lib/core/instruction-layers.ts";

const STEP = join(import.meta.dirname, "..", "..", "ts", "setup-steps", "instructions-links-check.ts");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function layout(): { root: string; home: string; composed: string } {
  const base = mkdtempSync(join(tmpdir(), "instr-links-"));
  dirs.push(base);
  const root = join(base, "root");
  const home = join(base, "home");
  mkdirSync(join(root, "copilot", ".generated"), { recursive: true });
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".copilot"), { recursive: true });
  const composed = join(root, COMPOSED_FILE);
  writeFileSync(composed, "composed\n");
  writeFileSync(join(root, "copilot", "copilot-instructions.md"), "invariants\n");
  return { root, home, composed };
}
const states = (root: string, home: string) => Object.fromEntries(checkInstructionLinks(root, home).map((c) => [c.host, c.state]));

describe("checkInstructionLinks", () => {
  it("is ok when both links resolve to the composed file", () => {
    const { root, home, composed } = layout();
    symlinkSync(composed, join(home, ".claude", "CLAUDE.md"));
    symlinkSync(composed, join(home, ".copilot", "copilot-instructions.md"));
    expect(states(root, home)).toEqual({ claude: "ok", copilot: "ok" });
    expect(linkWarnings(checkInstructionLinks(root, home))).toEqual([]);
  });
  it("names a link that still points at the invariants file", () => {
    const { root, home, composed } = layout();
    symlinkSync(join(root, "copilot", "copilot-instructions.md"), join(home, ".claude", "CLAUDE.md"));
    symlinkSync(composed, join(home, ".copilot", "copilot-instructions.md"));
    expect(states(root, home).claude).toBe("wrong-target");
    expect(linkWarnings(checkInstructionLinks(root, home))[0]).toMatch(/claude instructions link .*CLAUDE\.md does not resolve to copilot\/\.generated/);
  });
  it("names a missing link and a dangling link", () => {
    const { root, home } = layout();
    symlinkSync(join(home, "gone"), join(home, ".copilot", "copilot-instructions.md"));
    expect(states(root, home)).toEqual({ claude: "missing", copilot: "dangling" });
  });
  it("skips a real file: a fork's own", () => {
    const { root, home, composed } = layout();
    writeFileSync(join(home, ".claude", "CLAUDE.md"), "my own\n");
    symlinkSync(composed, join(home, ".copilot", "copilot-instructions.md"));
    expect(states(root, home).claude).toBe("not-symlink");
    expect(linkWarnings(checkInstructionLinks(root, home))).toEqual([]);
  });
  it("reports a link as dangling when the composed file is missing", () => {
    const { root, home, composed } = layout();
    symlinkSync(composed, join(home, ".claude", "CLAUDE.md"));
    rmSync(composed);
    expect(states(root, home).claude).toBe("dangling");
  });
});

describe("the step", () => {
  it("warns and still exits 0 when a link is wrong", () => {
    const { root, home } = layout();
    const r = spawnSync("node", [STEP], { encoding: "utf8", env: { ...process.env, DEVENV_TOOLBOX_ROOT: root, HOME: home } });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/WARNING: the claude instructions link/);
    expect(r.stdout).toMatch(/2 link\(s\) need attention/);
  });
  it("says ok when both links are right", () => {
    const { root, home, composed } = layout();
    symlinkSync(composed, join(home, ".claude", "CLAUDE.md"));
    symlinkSync(composed, join(home, ".copilot", "copilot-instructions.md"));
    const r = spawnSync("node", [STEP], { encoding: "utf8", env: { ...process.env, DEVENV_TOOLBOX_ROOT: root, HOME: home } });
    expect(r.stdout).toMatch(/instructions-links-check: ok/);
    expect(r.stderr).toBe("");
  });
});
