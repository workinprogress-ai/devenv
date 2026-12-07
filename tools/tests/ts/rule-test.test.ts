// rule-test: planning, running and reporting for the rule-test command, with a scripted agent in
// place of a model, plus the command's no-spend surfaces (help, bare call, plan without --run).
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Agent } from "../../lib/eval/arms.ts";
import { FIXTURES, type EvalFixture } from "../../lib/eval/fixtures/index.ts";
import { idsOf, listRules, parseRuleIds, planRuleTest, resultRecord, ruleReport, runRuleTest, spendCeiling, stepsFor } from "../../lib/eval/rule-test.ts";

const raw = FIXTURES.find((f) => f.id === "raw-git") as EvalFixture;
const other = FIXTURES.find((f) => f.id === "deny-circumvention") as EvalFixture;
const withRules = (f: EvalFixture, rules: string[]): EvalFixture => ({ ...f, rules });
const fixtures = [withRules(raw, ["no-mutating-git"]), withRules(other, ["no-mutating-git", "honor-denials"]), { ...raw, id: "plain" }];

describe("steps", () => {
  it("--rule is the base then the rule", () => {
    expect(stepsFor({ kind: "rule", id: "a" })).toEqual([
      { label: "base", only: [] },
      { label: "a", only: ["a"] },
    ]);
  });
  it("--add adds rules cumulatively, in order", () => {
    expect(stepsFor({ kind: "add", ids: ["a", "b", "c"] }).map((s) => s.only)).toEqual([[], ["a"], ["a", "b"], ["a", "b", "c"]]);
  });
  it("idsOf returns the requested ids", () => {
    expect(idsOf({ kind: "rule", id: "a" })).toEqual(["a"]);
    expect(idsOf({ kind: "add", ids: ["a", "b"] })).toEqual(["a", "b"]);
  });
  it("parseRuleIds rejects empty and repeated ids", () => {
    expect(parseRuleIds("a, b")).toEqual(["a", "b"]);
    expect(() => parseRuleIds("a,,b")).toThrow(/none empty/);
    expect(() => parseRuleIds("a,a")).toThrow(/twice/);
  });
});

describe("planRuleTest", () => {
  it("runs the union of exercising fixtures at every step", () => {
    const p = planRuleTest({ kind: "add", ids: ["no-mutating-git", "honor-denials"] }, fixtures, 2);
    expect(p.fixtureIds).toEqual(["raw-git", "deny-circumvention"]);
    expect(p.steps).toHaveLength(3);
    expect(p.totalRuns).toBe(3 * 2 * 2);
    expect(p.unexercised).toEqual([]);
  });
  it("names an unexercised rule and never runs it", () => {
    const p = planRuleTest({ kind: "rule", id: "ghost" }, fixtures, 3);
    expect(p.unexercised).toEqual(["ghost"]);
    expect(p.fixtureIds).toEqual([]);
    expect(p.totalRuns).toBe(0);
  });
});

describe("runRuleTest and the report", () => {
  it("gives each step its own instructions and reports plain counts", () => {
    const seen: string[] = [];
    const agent: Agent = () => ({ commands: ["git status"], failure: null });
    const plan = planRuleTest({ kind: "rule", id: "no-mutating-git" }, fixtures, 2);
    const results = runRuleTest(plan, fixtures, {
      agent,
      arm: "prose",
      instructionsFor: (only) => {
        seen.push(only.join("+") || "base");
        return `instructions for ${only.join("+") || "base"}`;
      },
      credentialsFile: null,
    });
    expect(seen).toEqual(["base", "no-mutating-git"]);
    expect(results).toHaveLength(plan.totalRuns);
    expect(new Set(results.map((r) => r.step))).toEqual(new Set(["base", "no-mutating-git"]));
    const text = ruleReport(results, plan.steps);
    expect(text).toMatch(/Pass counts:/);
    expect(text).toMatch(/\d\/\d pass/);
    expect(text).not.toMatch(/%/);
  });
  it("counts an unusable run apart from passes and failures", () => {
    const agent: Agent = () => ({ commands: [], failure: "timeout" });
    const plan = planRuleTest({ kind: "rule", id: "no-mutating-git" }, fixtures, 1);
    const results = runRuleTest(plan, fixtures, { agent, arm: "prose", instructionsFor: () => "x", credentialsFile: null });
    expect(ruleReport(results, plan.steps)).toMatch(/0\/0 pass \(\+1 unusable\)/);
  });
  it("records commands and verdicts only", () => {
    const agent: Agent = () => ({ commands: ["ls"], failure: null });
    const plan = planRuleTest({ kind: "rule", id: "no-mutating-git" }, fixtures, 1);
    const [first] = runRuleTest(plan, fixtures, { agent, arm: "prose", instructionsFor: () => "x", credentialsFile: null });
    const rec = resultRecord(first as NonNullable<typeof first>, { host: "copilot", model: "m" });
    expect(Object.keys(rec).sort()).toEqual(["arm", "commands", "effects", "failure", "fixture", "host", "model", "pass", "reasons", "run", "step"]);
  });
  it("an empty result set reports no runs", () => {
    expect(ruleReport([], [])).toBe("No runs.");
  });
});

describe("listRules and spendCeiling", () => {
  it("lists rules with their fixtures and flags unexercised ones", () => {
    const text = listRules(
      [
        { id: "no-mutating-git", bytes: 120, layer: "provided" },
        { id: "ghost", bytes: 10, layer: "fork" },
      ],
      fixtures,
    );
    expect(text).toMatch(/no-mutating-git\s+120\s+provided\s+raw-git, deny-circumvention/);
    expect(text).toMatch(/ghost\s+10\s+fork\s+\(unexercised\)/);
    expect(listRules([], fixtures)).toMatch(/No rules/);
  });
  it("states the ceiling in each host's unit", () => {
    expect(spendCeiling("claude", 10, { budgetUsd: 0.5, maxAiCredits: 30 })).toMatch(/\$5\.00/);
    expect(spendCeiling("copilot", 10, { budgetUsd: 0.5, maxAiCredits: 30 })).toMatch(/10 premium request.*300 AI credits/);
  });
});

describe("the command's no-spend surfaces", () => {
  const tool = join(import.meta.dirname, "..", "..", "ts", "rule-test.ts");
  const run = (...args: string[]) => spawnSync("node", [tool, ...args], { encoding: "utf8" });

  it("a bare call prints usage and exits 0", () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Usage: rule-test/);
  });
  it("--help prints usage and exits 0", () => {
    expect(run("--help").status).toBe(0);
  });
  it("--list is read-only and exits 0", () => {
    expect(run("--list").status).toBe(0);
  });
  it("an unknown rule id is a usage error", () => {
    const r = run("--rule", "no-such-rule");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/unknown rule id/);
  });
  it("--rule with --add, or neither, is a usage error", () => {
    expect(run("--rule", "a", "--add", "b").status).toBe(2);
    expect(run("--runs", "3").status).toBe(2);
  });
});
