// /devenv-commit, the shared commit rules and repo-commit must describe the same tool: every option the skill names exists,
// and neither the skill nor the rules promise an editor save as the permission for a commit.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const SKILL = read("copilot/skills/devenv-commit/SKILL.md");
const SHARED = read("copilot/skills/common/references/commit-rules.md");
const DELEGATE = read("copilot/skills/devenv-delegate/SKILL.md");
const RULES = read("copilot/copilot-rules.md");

describe("the commit skill and its tool", () => {
  it("names only options that repo-commit has", () => {
    const help = spawnSync("node", [join(ROOT, "tools", "ts", "repo-commit.ts"), "--help"], { encoding: "utf8" }).stdout;
    const calls = [...`${SKILL}\n${SHARED}\n${DELEGATE}\n${RULES}`.matchAll(/`repo-commit ([^`]*)`/g)].map((m) => m[1] ?? "");
    const options = new Set(calls.flatMap((c) => c.match(/--[a-z-]+/g) ?? []));
    expect(options.size).toBeGreaterThan(4);
    for (const option of options) expect(help, option).toContain(option);
  });

  it("both skills that commit follow the shared rules", () => {
    for (const text of [SKILL, DELEGATE]) expect(text).toContain("](../common/references/commit-rules.md");
  });

  it("the approval of the titles is the permission, not an editor", () => {
    expect(RULES).toMatch(/approval of the titles/);
    for (const text of [SKILL, SHARED, RULES]) expect(text).not.toMatch(/approval-(session|request)|editor save|editor gate|broker/);
  });
});
