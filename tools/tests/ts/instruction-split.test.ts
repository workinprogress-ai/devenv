// instruction-split: the shipped invariants and rules compose without errors, with the
// confirmed rule ids in order, and keep the marker contract in the invariants alone.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { composeInstructions } from "../../lib/core/instruction-compose.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

const INVARIANTS = read("copilot/copilot-instructions.md");
const RULES = read("copilot/copilot-rules.md");

const EXPECTED_RULE_IDS = [
  "think-before-coding",
  "simplicity-first",
  "surgical-changes",
  "goal-driven-execution",
  "communicate-confidence",
  "explain-simply",
  "reground-on-demand",
  "guidelines-working-test",
  "repos-must-be-present",
  "knowledge-changes-via-issue",
  "check-links-at-canonical-paths",
  "issue-tools-only",
  "no-raw-provider-cli",
  "prefer-git-wrappers",
  "commit-and-merge-policy",
  "name-the-frame",
  "handover-facts",
  "language-policy",
  "no-mutating-git",
  "no-tool-probes",
  "command-guard-is-the-users",
  "bare-name-tools",
  "tracked-long-running-commands",
  "chat-formatting",
  "no-ephemeral-references",
  "temporary-files-on-disk",
  "ephemeral-markdown",
];

function contentLines(text: string): string[] {
  return text.split("\n").filter((l) => l.trim() !== "");
}

describe("the instruction split", () => {
  it("composes without errors and with the confirmed rule ids in order", () => {
    const composed = composeInstructions({
      invariants: INVARIANTS,
      provided: { file: "copilot/copilot-rules.md", text: RULES },
    });
    expect(composed.ok).toBe(true);
    if (!composed.ok) return;
    expect(composed.rules.map((r) => r.id)).toEqual(EXPECTED_RULE_IDS);
  });

  it("keeps the DEVENV marker contract in the invariants and no policy block text in both files", () => {
    // Built in two pieces so the marker scan does not read this test as a marker.
    const marker = "FIXME" + ":DEVENV[<plan-key>]:";
    expect(INVARIANTS).toContain(marker);
    expect(RULES).not.toContain(marker);
    const inv = new Set(contentLines(INVARIANTS));
    const dup = contentLines(RULES).filter((l) => inv.has(l));
    expect(dup).toEqual([]);
  });
});
