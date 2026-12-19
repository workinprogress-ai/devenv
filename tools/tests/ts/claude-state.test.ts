// Claude's session folders move onto the workspace volume and ~/.claude links to them. Every run uses temp roots;
// nothing real is touched.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rmrf, tmpDir } from "./harness/index.ts";
import { CLAUDE_STATE_DIRS, persistClaudeState } from "../../lib/domain/claude-state.ts";

let root = "";
let home = "";
beforeEach(() => {
  root = tmpDir("claude-state-root");
  home = tmpDir("claude-state-home");
});
afterEach(() => {
  rmrf(root);
  rmrf(home);
});

const persistent = (sub: string): string => join(root, ".runtime", "claude", sub);
const put = (path: string, text: string): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

describe("persistClaudeState", () => {
  it("creates the persistent folders and links ~/.claude to them on a fresh home", () => {
    const r = persistClaudeState(root, home);
    expect(r.linked).toEqual([...CLAUDE_STATE_DIRS]);
    for (const sub of CLAUDE_STATE_DIRS) {
      expect(lstatSync(persistent(sub)).isDirectory()).toBe(true);
      expect(readlinkSync(join(home, ".claude", sub))).toBe(persistent(sub));
    }
  });

  it("merges an existing real folder into the persistent one, then links", () => {
    put(join(home, ".claude", "projects", "-ws", "a.jsonl"), "session");
    const r = persistClaudeState(root, home);
    expect(r.migrated).toEqual(["projects/-ws"]);
    expect(readFileSync(join(persistent("projects"), "-ws", "a.jsonl"), "utf8")).toBe("session");
    expect(readlinkSync(join(home, ".claude", "projects"))).toBe(persistent("projects"));
  });

  it("keeps the persistent entry on a collision, warns, and leaves the real folder in place", () => {
    put(join(persistent("plans"), "x.md"), "kept");
    put(join(home, ".claude", "plans", "x.md"), "old");
    const r = persistClaudeState(root, home);
    expect(r.warnings.join("\n")).toContain("plans/x.md");
    expect(readFileSync(join(persistent("plans"), "x.md"), "utf8")).toBe("kept");
    expect(lstatSync(join(home, ".claude", "plans")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(home, ".claude", "plans", "x.md"), "utf8")).toBe("old");
  });

  it("changes nothing on a second run", () => {
    persistClaudeState(root, home);
    const again = persistClaudeState(root, home);
    expect(again).toEqual({ linked: [], migrated: [], warnings: [] });
  });

  it("corrects a link that points elsewhere", () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    symlinkSync(join(home, "elsewhere"), join(home, ".claude", "projects"));
    expect(persistClaudeState(root, home).linked).toContain("projects");
    expect(readlinkSync(join(home, ".claude", "projects"))).toBe(persistent("projects"));
  });

  it("leaves a plain file where a folder is expected and warns", () => {
    put(join(home, ".claude", "projects"), "file");
    const r = persistClaudeState(root, home);
    expect(r.warnings.join("\n")).toContain("not a directory");
    expect(existsSync(join(home, ".claude", "file-history"))).toBe(true);
  });
});
