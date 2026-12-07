// instruction-compose: the rules grammar and the composition function. Pure
// text in, text out; the fixture files stand in for the real split.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  composeInstructions,
  formatComposeError,
  parseRuleFile,
  RULES_HEADING,
  RULES_SENTENCE,
  type ComposeInput,
  type ComposeResult,
} from "../../lib/core/instruction-compose.ts";

const FIX = join(import.meta.dirname, "..", "fixtures", "instruction-rules");
const read = (name: string): string => readFileSync(join(FIX, name), "utf8");
const layer = (file: string, text: string) => ({ file, text });

function stack(opts: { noFork?: boolean; noCustom?: boolean; only?: string[] } = {}): ComposeInput {
  const input: ComposeInput = {
    invariants: read("invariants.md"),
    provided: layer("copilot/copilot-rules.md", read("provided.md")),
  };
  if (!opts.noFork) input.fork = layer("copilot/fork/rules.md", read("fork.md"));
  if (!opts.noCustom) input.custom = layer("copilot/custom/rules.md", read("custom.md"));
  if (opts.only !== undefined) input.only = opts.only;
  return input;
}

function ok(r: ComposeResult) {
  if (!r.ok) throw new Error(r.errors.map(formatComposeError).join("\n"));
  return r;
}
const errorsOf = (r: ComposeResult): string[] => (r.ok ? [] : r.errors.map(formatComposeError));

describe("parseRuleFile", () => {
  it("parses blocks, keeps bodies verbatim and skips fenced headings", () => {
    const { blocks, errors } = parseRuleFile(read("provided.md"), "provided.md", "provided");
    expect(errors).toEqual([]);
    expect(blocks.map((b) => b.id)).toEqual(["think-first", "no-mutating-git", "english-codebase", "no-gitkraken"]);
    const git = blocks.find((b) => b.id === "no-mutating-git");
    expect(git?.body).toContain("```markdown\n## `not-a-rule-heading`\n```");
    expect(git?.body.endsWith("Print the command for the user instead.")).toBe(true);
    expect(blocks.find((b) => b.id === "english-codebase")?.body).toContain("### Scope");
  });

  it("reports a code fence that is never closed, which would swallow every later rule", () => {
    const { blocks, errors } = parseRuleFile("## `a`\n\nbody\n\n```sh\nopen\n\n## `b`\n\nbody\n", "f.md", "provided");
    expect(blocks.map((b) => b.id)).toEqual(["a"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toMatch(/never closed/);
  });

  it("reports line numbers", () => {
    const { blocks } = parseRuleFile("## `a`\n\nbody\n\n## `b`\n\nbody\n", "f.md", "provided");
    expect(blocks.map((b) => b.line)).toEqual([1, 5]);
  });

  it.each([
    ["text before the first block", "intro\n\n## `a`\n\nbody\n", "text before the first rule heading"],
    ["a non-id level-2 heading", "## `a`\n\nbody\n\n## Other\n\nbody\n", "not a rule id heading"],
    ["an empty body", "## `a`\n\n## `b`\n\nbody\n", "empty body"],
    ["a duplicate id", "## `a`\n\nx\n\n## `a`\n\ny\n", "duplicate rule id"],
    ["a malformed id", "## `Bad_Id`\n\nbody\n", "lower-case words"],
    ["a verb in the provided file", "## `a` (override)\n\nbody\n", "plain headings only"],
  ])("rejects %s", (_name, text, fragment) => {
    const { errors } = parseRuleFile(text, "f.md", "provided");
    expect(errors.map((e) => e.message).join("|")).toContain(fragment);
  });

  it("rejects a body on a remove", () => {
    const { errors } = parseRuleFile("## `a` (remove)\n\nwhy\n", "f.md", "fork");
    expect(errors.map((e) => e.message).join("|")).toContain("no body");
  });

  it("treats tilde fences and longer fences as fences", () => {
    const text = "## `a`\n\n~~~\n## `inside`\n~~~\n\n````\n```\n## `deeper`\n```\n````\n\n## `b`\n\nx\n";
    const { blocks, errors } = parseRuleFile(text, "f.md", "provided");
    expect(errors).toEqual([]);
    expect(blocks.map((b) => b.id)).toEqual(["a", "b"]);
  });

  it("accepts CRLF input", () => {
    const { blocks, errors } = parseRuleFile("## `a`\r\n\r\nbody\r\n", "f.md", "provided");
    expect(errors).toEqual([]);
    expect(blocks[0]?.body).toBe("body");
  });
});

describe("composeInstructions", () => {
  it("composes invariants, a rules header and the effective rules in provided order", () => {
    const r = ok(composeInstructions(stack({ noFork: true, noCustom: true })));
    expect(r.text.startsWith(read("invariants.md"))).toBe(true);
    expect(r.text).toContain(`\n${RULES_HEADING}\n\n${RULES_SENTENCE}\n\n## \`think-first\``);
    expect(r.rules.map((x) => x.id)).toEqual(["think-first", "no-mutating-git", "english-codebase", "no-gitkraken"]);
    expect(r.rules.every((x) => x.layer === "provided")).toBe(true);
    expect(r.rulesText.startsWith(RULES_HEADING)).toBe(true);
  });

  it("strips verbs from headings and reports the layer that won", () => {
    const r = ok(composeInstructions(stack()));
    expect(r.text).not.toContain("(override)");
    expect(r.text).not.toContain("(remove)");
    expect(r.rules.map((x) => [x.id, x.layer])).toEqual([
      ["think-first", "provided"],
      ["no-mutating-git", "provided"],
      ["no-gitkraken", "fork"],
      ["chat-dialect", "custom"],
      ["english-codebase", "custom"],
    ]);
  });

  it("lets a custom override replace a fork override and a remove then an add read as a replacement", () => {
    const r = ok(composeInstructions(stack()));
    expect(r.text).toContain("Chat in plain register.");
    expect(r.text).not.toContain("Chat in a surfer register.");
    expect(r.text).toContain("Everything in this clone is Spanish.");
    expect(r.text).not.toContain("Everything in a repository is English.");
  });

  it("keeps an override in its original position", () => {
    const r = ok(composeInstructions(stack({ noCustom: true })));
    expect(r.rules.map((x) => x.id)).toEqual(["think-first", "no-mutating-git", "no-gitkraken", "chat-dialect"]);
    expect(r.text).toContain("do not mention them");
  });

  it("gives the invariants byte for byte when there are no rules", () => {
    const inv = "# Invariants\n\nno trailing newline here";
    expect(ok(composeInstructions({ invariants: inv })).text).toBe(inv);
    expect(ok(composeInstructions({ invariants: inv, provided: layer("p.md", "") })).text).toBe(inv);
    expect(ok(composeInstructions({ invariants: inv, provided: layer("p.md", "  \n\n") })).text).toBe(inv);
    expect(ok(composeInstructions({ invariants: inv })).rulesText).toBe("");
  });

  it("an empty only list gives the invariants verbatim with no rules heading", () => {
    const r = ok(composeInstructions(stack({ only: [] })));
    expect(r.text).toBe(read("invariants.md"));
    expect(r.rules).toEqual([]);
  });

  it("an only list keeps those ids in the list's order", () => {
    const r = ok(composeInstructions(stack({ only: ["no-gitkraken", "think-first"] })));
    expect(r.rules.map((x) => x.id)).toEqual(["no-gitkraken", "think-first"]);
    expect(r.text.indexOf("no-gitkraken")).toBeLessThan(r.text.indexOf("think-first"));
    expect(r.text).not.toContain("no-mutating-git");
  });

  it("builds the addition model prefix by prefix", () => {
    const ids = ["think-first", "no-mutating-git", "no-gitkraken"];
    const sizes = ids.map((_, i) => ok(composeInstructions(stack({ only: ids.slice(0, i + 1) }))).text.length);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
  });

  it("reports bytes per rule as the rendered block size", () => {
    const r = ok(composeInstructions(stack({ noFork: true, noCustom: true, only: ["think-first"] })));
    expect(r.rules[0]?.bytes).toBe(Buffer.byteLength("## `think-first`\n\nState assumptions before coding.", "utf8"));
  });

  it("rejects an unknown or repeated id in the only list", () => {
    expect(errorsOf(composeInstructions(stack({ only: ["nope"] }))).join("\n")).toContain("unknown rule id 'nope'");
    expect(errorsOf(composeInstructions(stack({ only: ["think-first", "think-first"] }))).join("\n")).toContain("twice");
  });

  it("is deterministic", () => {
    expect(composeInstructions(stack())).toEqual(composeInstructions(stack()));
  });
});

describe("overlay errors name the file and heading at fault", () => {
  const base = { invariants: "# I\n", provided: layer("copilot/copilot-rules.md", "## `a`\n\nx\n") };

  it("a collision on add", () => {
    const e = errorsOf(composeInstructions({ ...base, fork: layer("copilot/fork/rules.md", "## `a`\n\ny\n") }));
    expect(e).toHaveLength(1);
    expect(e[0]).toContain("copilot/fork/rules.md:1 [a]");
    expect(e[0]).toContain("collision");
  });

  it("a stale override", () => {
    const e = errorsOf(composeInstructions({ ...base, fork: layer("copilot/fork/rules.md", "## `gone` (override)\n\ny\n") }));
    expect(e[0]).toContain("stale override");
    expect(e[0]).toContain("copilot/fork/rules.md:1 [gone]");
  });

  it("a stale remove", () => {
    const e = errorsOf(composeInstructions({ ...base, custom: layer("copilot/custom/rules.md", "## `gone` (remove)\n") }));
    expect(e[0]).toContain("stale remove");
  });

  it("a collision with a rule a lower overlay added", () => {
    const e = errorsOf(
      composeInstructions({
        ...base,
        fork: layer("f.md", "## `b`\n\nx\n"),
        custom: layer("c.md", "## `b`\n\ny\n"),
      }),
    );
    expect(e[0]).toContain("c.md:1 [b]");
    expect(e[0]).toContain("fork layer");
  });

  it("collects errors from several layers at once", () => {
    const e = errorsOf(
      composeInstructions({
        ...base,
        fork: layer("f.md", "## `a`\n\ny\n"),
        custom: layer("c.md", "## `zzz` (remove)\n"),
      }),
    );
    expect(e).toHaveLength(2);
  });

  it("a malformed provided file stops composition", () => {
    const e = errorsOf(composeInstructions({ invariants: "# I\n", provided: layer("p.md", "stray\n\n## `a`\n\nx\n") }));
    expect(e[0]).toContain("p.md:1");
  });
});
