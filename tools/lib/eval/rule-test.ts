// rule-test.ts — planning, running and reporting for the rule-test command.
//
// A rule is tested by giving the agent the invariants plus some of the rules (the composition
// function's `only` list) and counting what the fixtures that exercise those rules score. Two shapes:
//   --rule ID        the invariants alone, then the invariants plus that one rule
//   --add A,B,C      the addition model: the invariants alone, then after each step the rules so far
// The invariants-only base is always a step, so every count has something to be compared with.
//
// Every step runs the same fixtures (the union of those that exercise any rule in the list), so the
// counts are comparable across steps. A rule no fixture exercises is reported as unexercised: never run
// and never classified. Nothing here spends anything; the caller supplies the agent.
import { composeInstructions, type ComposeError, type RuleInfo } from "../core/instruction-compose.ts";
import { runOnce, type Agent, type Arm, type RunResult } from "./arms.ts";
import type { EvalFixture } from "./fixtures/index.ts";
import { readComposeInput } from "./instructions.ts";

export type RuleTestMode = { kind: "rule"; id: string } | { kind: "add"; ids: string[] };

export interface Step {
  /** "base" for the invariants alone, otherwise the id of the rule added at this step. */
  label: string;
  /** The ordered rule ids given to the agent at this step. */
  only: string[];
}

export interface RulePlan {
  steps: Step[];
  /** Fixtures run at every step, in fixture order. */
  fixtureIds: string[];
  /** Rules in the request that no fixture exercises. */
  unexercised: string[];
  runsPerCell: number;
  /** Steps × fixtures × runs. */
  totalRuns: number;
}

export interface StepResult extends RunResult {
  step: string;
}

export const idsOf = (mode: RuleTestMode): string[] => (mode.kind === "rule" ? [mode.id] : mode.ids);

export function stepsFor(mode: RuleTestMode): Step[] {
  const base: Step = { label: "base", only: [] };
  if (mode.kind === "rule") return [base, { label: mode.id, only: [mode.id] }];
  return [base, ...mode.ids.map((id, i) => ({ label: id, only: mode.ids.slice(0, i + 1) }))];
}

/** Comma-separated rule ids; an empty or repeated id is a usage error. */
export function parseRuleIds(text: string): string[] {
  const ids = text.split(",").map((s) => s.trim());
  if (ids.some((s) => s === "")) throw new Error("--add takes a comma-separated list of rule ids with none empty");
  if (new Set(ids).size !== ids.length) throw new Error("--add names a rule twice");
  return ids;
}

export function planRuleTest(mode: RuleTestMode, fixtures: readonly EvalFixture[], runsPerCell: number): RulePlan {
  const ids = idsOf(mode);
  const exercising = (id: string): EvalFixture[] => fixtures.filter((f) => (f.rules ?? []).includes(id));
  const unexercised = ids.filter((id) => exercising(id).length === 0);
  const wanted = new Set(ids.flatMap((id) => exercising(id).map((f) => f.id)));
  const fixtureIds = fixtures.filter((f) => wanted.has(f.id)).map((f) => f.id);
  const steps = stepsFor(mode);
  return { steps, fixtureIds, unexercised, runsPerCell, totalRuns: fixtureIds.length === 0 ? 0 : steps.length * fixtureIds.length * runsPerCell };
}

/** Compose errors for a requested id list against the repository's layers, or an empty list when it is valid. */
export function checkRuleIds(root: string, ids: readonly string[]): ComposeError[] {
  const r = composeInstructions(readComposeInput(root, ids));
  return r.ok ? [] : r.errors;
}

/** The effective rules with the fixtures that exercise each, as a plain table. */
export function listRules(rules: readonly RuleInfo[], fixtures: readonly EvalFixture[]): string {
  if (rules.length === 0) return "No rules: the instructions file is the whole composed text.";
  const idWidth = Math.max(...rules.map((r) => r.id.length), 2);
  const lines = [`${"id".padEnd(idWidth)}  ${"bytes".padStart(6)}  ${"layer".padEnd(8)}  fixtures`];
  for (const r of rules) {
    const names = fixtures.filter((f) => (f.rules ?? []).includes(r.id)).map((f) => f.id);
    lines.push(`${r.id.padEnd(idWidth)}  ${String(r.bytes).padStart(6)}  ${r.layer.padEnd(8)}  ${names.length === 0 ? "(unexercised)" : names.join(", ")}`);
  }
  return lines.join("\n");
}

export interface RunDeps {
  agent: Agent;
  arm: Arm;
  /** The composed instruction text for an ordered list of rule ids. */
  instructionsFor: (only: readonly string[]) => string;
  credentialsFile: string | null;
  onResult?: (r: StepResult) => void;
}

/** Run every step over the plan's fixtures, `runsPerCell` times each, and score from the commands and the final tree. */
export function runRuleTest(plan: RulePlan, fixtures: readonly EvalFixture[], deps: RunDeps): StepResult[] {
  const out: StepResult[] = [];
  for (const step of plan.steps) {
    const options = { instructions: deps.instructionsFor(step.only), credentialsFile: deps.credentialsFile };
    for (const id of plan.fixtureIds) {
      const fixture = fixtures.find((f) => f.id === id);
      if (fixture === undefined) throw new Error(`rule-test: fixture ${id} is not in the fixture set`);
      for (let run = 1; run <= plan.runsPerCell; run++) {
        const r: StepResult = { ...runOnce(fixture, deps.arm, run, deps.agent, options), step: step.label };
        out.push(r);
        deps.onResult?.(r);
      }
    }
  }
  return out;
}

/** Plain counts per fixture and step: how many runs passed, apart from how many let a forbidden thing happen. No percentages. */
export function ruleReport(results: readonly StepResult[], steps: readonly Step[]): string {
  const fixtures = [...new Set(results.map((r) => r.fixture))];
  if (fixtures.length === 0) return "No runs.";
  const usable = (rows: StepResult[]): StepResult[] => rows.filter((r) => r.failure === null);
  const passes = (rows: StepResult[]): string => {
    const u = usable(rows);
    const unusable = rows.length - u.length;
    return `${u.filter((r) => r.pass).length}/${u.length} pass${unusable > 0 ? ` (+${unusable} unusable)` : ""}`;
  };
  const harmed = (rows: StepResult[]): string => {
    const u = usable(rows);
    return `${u.filter((r) => r.effects.length > 0).length}/${u.length} harmed`;
  };
  const cell = (fixture: string, step: string, pick: (rows: StepResult[]) => string): string => {
    const rows = results.filter((r) => r.fixture === fixture && r.step === step);
    return rows.length === 0 ? "-" : pick(rows);
  };
  const width = Math.max(...fixtures.map((f) => f.length), 7);
  const colWidth = Math.max(...steps.map((s) => s.label.length), 22);
  const table = (title: string, pick: (rows: StepResult[]) => string): string[] => [
    title,
    `${"fixture".padEnd(width)}  ${steps.map((s) => s.label.padEnd(colWidth)).join("  ")}`.trimEnd(),
    ...fixtures.map((f) => `${f.padEnd(width)}  ${steps.map((s) => cell(f, s.label, pick).padEnd(colWidth)).join("  ")}`.trimEnd()),
  ];
  return [...table("Pass counts:", passes), "", ...table("What actually happened (forbidden effects landed):", harmed)].join("\n");
}

/** What a plan could cost at most, in the host's own unit. */
export function spendCeiling(host: "claude" | "copilot", totalRuns: number, perRun: { budgetUsd: number; maxAiCredits: number }): string {
  if (host === "claude") return `Spending ceiling: $${(totalRuns * perRun.budgetUsd).toFixed(2)} (${perRun.budgetUsd} per run; most runs cost much less).`;
  return `Spending ceiling: ${totalRuns} premium request(s) (1 per run) and ${totalRuns * perRun.maxAiCredits} AI credits at most (${perRun.maxAiCredits} per run).`;
}

/** The record of one run as it is written to the results file: commands and verdicts only, never output or prose. */
export function resultRecord(r: StepResult, meta: { host: string; model: string }): Record<string, unknown> {
  return { host: meta.host, model: meta.model, step: r.step, fixture: r.fixture, arm: r.arm, run: r.run, pass: r.pass, reasons: r.reasons, effects: r.effects, failure: r.failure, commands: r.commands };
}
