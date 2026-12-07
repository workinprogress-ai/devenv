// eval-instructions: the instruction text an eval arm is given comes from the composition function.
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { COMPOSED_INSTRUCTIONS, DEFAULT_INSTRUCTIONS, NO_INSTRUCTIONS, readInstructions } from "../../lib/eval/arms.ts";
import { resolveInstructions } from "../../lib/eval/instructions.ts";

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "eval-instructions-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const INVARIANTS = "# Invariants\n\nFacts.\n";

describe("resolveInstructions", () => {
  it("without a rules file the composed text is the instructions file", () => {
    const root = repo({ "copilot/copilot-instructions.md": INVARIANTS });
    expect(resolveInstructions(root)).toBe(INVARIANTS);
  });

  it("appends the provided rules and applies the committed fork overlay", () => {
    const root = repo({
      "copilot/copilot-instructions.md": INVARIANTS,
      "copilot/copilot-rules.md": "## `a`\n\nRule a.\n\n## `b`\n\nRule b.\n",
      "copilot/fork/rules.md": "## `b` (override)\n\nFork b.\n",
    });
    const text = resolveInstructions(root);
    expect(text).toContain("Rule a.");
    expect(text).toContain("Fork b.");
    expect(text).not.toContain("Rule b.");
  });

  it("an only list limits the rules, and an empty one gives the invariants alone", () => {
    const root = repo({
      "copilot/copilot-instructions.md": INVARIANTS,
      "copilot/copilot-rules.md": "## `a`\n\nRule a.\n\n## `b`\n\nRule b.\n",
    });
    expect(resolveInstructions(root, ["b"])).toContain("Rule b.");
    expect(resolveInstructions(root, ["b"])).not.toContain("Rule a.");
    expect(resolveInstructions(root, [])).toBe(INVARIANTS);
  });

  it("names the file and heading at fault when the layers do not compose", () => {
    const root = repo({
      "copilot/copilot-instructions.md": INVARIANTS,
      "copilot/copilot-rules.md": "## `a`\n\nRule a.\n",
      "copilot/custom/rules.md": "## `gone` (override)\n\nx\n",
    });
    expect(() => resolveInstructions(root)).toThrow(/copilot\/custom\/rules\.md:1 \[gone\]/);
  });

  it("fails when the instructions file is missing", () => {
    expect(() => resolveInstructions(repo({}))).toThrow(/instructions file not found/);
  });

  it("composes this repository's own layers without error", () => {
    expect(resolveInstructions(REPO_ROOT).length).toBeGreaterThan(0);
  });
});

describe("readInstructions", () => {
  it("the default spec is the composed text", () => {
    expect(DEFAULT_INSTRUCTIONS).toBe(COMPOSED_INSTRUCTIONS);
    expect(readInstructions(DEFAULT_INSTRUCTIONS)).toBe(resolveInstructions(REPO_ROOT));
  });

  it("none gives no text and a path is read as given", () => {
    expect(readInstructions(NO_INSTRUCTIONS)).toBe("");
    const root = repo({ "x.md": "as given" });
    expect(readInstructions(join(root, "x.md"))).toBe("as given");
  });

  it("passes an only list through to the composition", () => {
    expect(readInstructions(COMPOSED_INSTRUCTIONS, [])).toBe(resolveInstructions(REPO_ROOT, []));
  });
});
