// instruction-split: the shipped invariants and rules, composed, carry exactly
// the wording of the instructions as they stood before the split. The fixture
// copy is the file before the move; the only differences allowed are the rule
// id headings, the rules header and sentence, the old section headings and
// horizontal rule, and the one relocated sentence.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  composeInstructions,
  RULES_HEADING,
  RULES_SENTENCE,
} from "../../lib/core/instruction-compose.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

const BEFORE = read("tools/tests/fixtures/instructions-before-split.md");
const INVARIANTS = read("copilot/copilot-instructions.md");
const RULES = read("copilot/copilot-rules.md");

const RELOCATED_SENTENCE =
  "This section is the single home for workspace-specific rules. Add new conventions here rather than scattering them across skills.";

// The one before-line that is split between the files: the bare-name rule keeps
// its first half, the invariants keep the fork customization point.
const SPLIT_LINE_MARKER = "The depth-1 `tools/` entry";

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
  "bare-name-tools",
  "tracked-long-running-commands",
  "chat-formatting",
  "no-ephemeral-references",
  "ephemeral-markdown",
];

function contentLines(text: string): string[] {
  return text.split("\n").filter((l) => l.trim() !== "");
}

function multiset(lines: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of lines) m.set(l, (m.get(l) ?? 0) + 1);
  return m;
}

function expectedLinesFromBefore(): string[] {
  const out: string[] = [];
  for (const line of contentLines(BEFORE)) {
    if (/^#{2,3} /.test(line)) continue; // the old section headings
    if (line.trim() === "---") continue; // the structural separator
    if (line === RELOCATED_SENTENCE) continue; // the relocated sentence
    const cut = line.indexOf(SPLIT_LINE_MARKER);
    if (cut > 0 && line.startsWith("**Invoke built-in tools on `PATH`")) {
      out.push(line.slice(0, cut).trimEnd(), line.slice(cut));
      continue;
    }
    out.push(line);
  }
  return out;
}

function shippedLines(): string[] {
  const composed = composeInstructions({
    invariants: INVARIANTS,
    provided: { file: "copilot/copilot-rules.md", text: RULES },
  });
  if (!composed.ok) throw new Error(composed.errors.map((e) => e.message).join("; "));
  return contentLines(composed.text).filter(
    (l) => l !== RULES_HEADING && l !== RULES_SENTENCE && !/^## `[a-z0-9-]+`$/.test(l),
  );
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

  it("keeps every line of the old file, unaltered, apart from the allowed differences", () => {
    const want = multiset(expectedLinesFromBefore());
    const got = multiset(shippedLines());
    const missing: string[] = [];
    const extra: string[] = [];
    for (const [line, n] of want) if ((got.get(line) ?? 0) < n) missing.push(line.slice(0, 80));
    for (const [line, n] of got) if ((want.get(line) ?? 0) < n) extra.push(line.slice(0, 80));
    expect({ missing, extra }).toEqual({ missing: [], extra: [] });
  });

  it("loads no more bytes than the single file did", () => {
    const before = Buffer.byteLength(BEFORE);
    const after = Buffer.byteLength(INVARIANTS) + Buffer.byteLength(RULES);
    expect(after).toBeLessThanOrEqual(before);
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
