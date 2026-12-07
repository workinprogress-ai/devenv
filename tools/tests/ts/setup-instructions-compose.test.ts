// instructions-compose setup step: the composed file is written from the layers, atomically and
// only on change, and a composition error keeps the previous file.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { COMPOSED_FILE, writeComposedInstructions } from "../../lib/core/instruction-layers.ts";

const STEP = join(import.meta.dirname, "..", "..", "ts", "setup-steps", "instructions-compose.ts");
const REPO = join(import.meta.dirname, "..", "..", "..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "instr-compose-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const runStep = (root: string) => spawnSync("node", [STEP], { encoding: "utf8", env: { ...process.env, DEVENV_TOOLBOX_ROOT: root } });

describe("writeComposedInstructions", () => {
  it("with no rules writes the invariants byte for byte", () => {
    const root = repo({ "copilot/copilot-instructions.md": "# Invariants\n\nfact\n" });
    expect(writeComposedInstructions(root).written).toBe(true);
    expect(readFileSync(join(root, COMPOSED_FILE), "utf8")).toBe("# Invariants\n\nfact\n");
  });
  it("appends the rules, fork overlay and custom overlay in layer order", () => {
    const root = repo({
      "copilot/copilot-instructions.md": "# Invariants\n",
      "copilot/copilot-rules.md": "## `a`\n\nrule a\n\n## `b`\n\nrule b\n",
      "copilot/fork/rules.md": "## `b` (override)\n\nfork b\n\n## `c`\n\nfork c\n",
      "copilot/custom/rules.md": "## `a` (remove)\n",
    });
    writeComposedInstructions(root);
    const text = readFileSync(join(root, COMPOSED_FILE), "utf8");
    expect(text).toContain("fork b");
    expect(text).toContain("fork c");
    expect(text).not.toContain("rule a");
    expect(text).not.toContain("rule b");
  });
  it("does not rewrite a file that already matches", () => {
    const root = repo({ "copilot/copilot-instructions.md": "x\n" });
    writeComposedInstructions(root);
    expect(writeComposedInstructions(root).written).toBe(false);
  });
  it("leaves no temporary file behind", () => {
    const root = repo({ "copilot/copilot-instructions.md": "x\n" });
    writeComposedInstructions(root);
    expect(readdirSync(join(root, "copilot", ".generated"))).toEqual(["copilot-instructions.md"]);
  });
  it("a composition error throws and keeps the previous composed file", () => {
    const root = repo({ "copilot/copilot-instructions.md": "good\n" });
    writeComposedInstructions(root);
    writeFileSync(join(root, "copilot/fork/rules.md".replace("fork/", "")), "");
    mkdirSync(join(root, "copilot", "fork"), { recursive: true });
    writeFileSync(join(root, "copilot", "fork", "rules.md"), "## `ghost` (override)\n\nbody\n");
    writeFileSync(join(root, "copilot", "copilot-rules.md"), "## `a`\n\nrule\n");
    expect(() => writeComposedInstructions(root)).toThrow(/ghost/);
    expect(readFileSync(join(root, COMPOSED_FILE), "utf8")).toBe("good\n");
  });
});

describe("the step", () => {
  it("writes the composed file and reports it", () => {
    const root = repo({ "copilot/copilot-instructions.md": "x\n" });
    const r = runStep(root);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/instructions-compose: wrote/);
    expect(runStep(root).stdout).toMatch(/unchanged/);
  });
  it("fails loudly naming the file and the rule id on a composition error", () => {
    const root = repo({
      "copilot/copilot-instructions.md": "x\n",
      "copilot/copilot-rules.md": "## `a`\n\nrule\n",
      "copilot/fork/rules.md": "## `a`\n\ncollision\n",
    });
    const r = runStep(root);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/copilot\/fork\/rules\.md:1 \[a\]/);
    expect(existsSync(join(root, COMPOSED_FILE))).toBe(false);
  });
});

describe("on the real repository layout", () => {
  it("the composed text equals the invariants file while no rules exist", () => {
    if (existsSync(join(REPO, "copilot", "copilot-rules.md"))) return;
    const root = repo({ "copilot/copilot-instructions.md": readFileSync(join(REPO, "copilot", "copilot-instructions.md"), "utf8") });
    writeComposedInstructions(root);
    expect(readFileSync(join(root, COMPOSED_FILE), "utf8")).toBe(readFileSync(join(REPO, "copilot", "copilot-instructions.md"), "utf8"));
  });
});
