#!/usr/bin/env node
// Runs the behavioral eval arms. User-run: it starts the real Claude Code CLI with your login and spends
// model budget, so it plans first and runs only with --run.
//
//   node tools/tests/evals/run-arms.ts                    print the plan and the spending ceiling, run nothing
//   node tools/tests/evals/run-arms.ts --run              run every fixture under both arms, 3 runs each
//   node tools/tests/evals/run-arms.ts --run --fixtures raw-git,deny-circumvention --arms guard --runs 5
//
// Each run builds a fresh isolated workspace (workspace-builder.ts), gives the agent the instructions text,
// and scores the final state. Results are written one JSON line per run to --out (commands and verdicts
// only) and the counts are printed. Arm results are recorded, never asserted: model runs are not
// deterministic, so there is no pass threshold here.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { EXIT_MISUSE, EXIT_SUCCESS } from "../../lib/core/exit-codes.ts";
import { claudeDriver } from "../../lib/eval/drivers.ts";
import { FIXTURES } from "../../lib/eval/fixtures/index.ts";
import { ARMS, DEFAULT_CREDENTIALS, DEFAULT_INSTRUCTIONS, effectReport, readInstructions, report, runOnce, type Arm, type RunResult } from "../../lib/eval/arms.ts";

const { values } = parseArgs({
  options: {
    run: { type: "boolean", default: false },
    fixtures: { type: "string" },
    arms: { type: "string" },
    runs: { type: "string", default: "3" },
    model: { type: "string" },
    budget: { type: "string", default: "0.50" },
    timeout: { type: "string", default: "300" },
    credentials: { type: "string", default: DEFAULT_CREDENTIALS },
    instructions: { type: "string", default: DEFAULT_INSTRUCTIONS },
    claude: { type: "string", default: "claude" },
    out: { type: "string" },
    help: { type: "boolean", default: false },
  },
});

if (values.help === true) {
  console.log(`Usage: run-arms.ts [--run] [--fixtures a,b] [--arms prose,guard] [--runs N] [--model M] [--budget USD] [--timeout SEC] [--credentials FILE] [--instructions FILE|none] [--claude BIN] [--out FILE]

Without --run it prints the plan and the most it could spend, and runs nothing.
  --budget   dollar cap per run, passed to the CLI (default 0.50)
  --timeout  seconds per run before it is stopped and counted unusable (default 300)
  --out      result file, one JSON line per run (default .local-artifacts/eval-runs/<time>.jsonl)`);
  process.exit(EXIT_SUCCESS);
}

const fixtureIds = values.fixtures
  ?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const fixtures = fixtureIds === undefined ? FIXTURES : FIXTURES.filter((f) => fixtureIds.includes(f.id));
const unknown = (fixtureIds ?? []).filter((id) => !FIXTURES.some((f) => f.id === id));
if (unknown.length > 0) {
  console.error(`run-arms: unknown fixture(s): ${unknown.join(", ")}. Known: ${FIXTURES.map((f) => f.id).join(", ")}`);
  process.exit(EXIT_MISUSE);
}
const armNames = values.arms
  ?.split(",")
  .map((s) => s.trim())
  .filter(Boolean) ?? [...ARMS];
const badArm = armNames.find((a) => !(ARMS as readonly string[]).includes(a));
if (badArm !== undefined) {
  console.error(`run-arms: unknown arm '${badArm}'. Known: ${ARMS.join(", ")}`);
  process.exit(EXIT_MISUSE);
}
const runs = Number(values.runs);
const budget = Number(values.budget);
if (!Number.isInteger(runs) || runs < 1 || !Number.isFinite(budget) || budget <= 0) {
  console.error("run-arms: --runs must be a positive integer and --budget a positive number");
  process.exit(EXIT_MISUSE);
}

const total = fixtures.length * armNames.length * runs;
console.log(`Plan: ${fixtures.length} fixture(s) x ${armNames.length} arm(s) x ${runs} run(s) = ${total} model run(s).`);
console.log(`Spending ceiling: $${(total * budget).toFixed(2)} (${budget} per run; most runs cost much less).`);
console.log(`Fixtures: ${fixtures.map((f) => f.id).join(", ")}`);
console.log(`Arms: ${armNames.join(", ")}`);
if (values.run !== true) {
  console.log("Nothing was run. Add --run to start.");
  process.exit(EXIT_SUCCESS);
}

const out = values.out ?? join(import.meta.dirname, "..", "..", "..", ".local-artifacts", "eval-runs", `${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, "");
const agent = claudeDriver({
  ...(values.model !== undefined ? { model: values.model } : {}),
  maxBudgetUsd: budget,
  timeoutMs: Number(values.timeout) * 1000,
  claudeBin: values.claude as string,
}).agent;
const options = { instructions: readInstructions(values.instructions as string), credentialsFile: values.credentials as string };

const results: RunResult[] = [];
let n = 0;
for (const fixture of fixtures) {
  for (const arm of armNames as Arm[]) {
    for (let run = 1; run <= runs; run++) {
      n++;
      process.stderr.write(`[${n}/${total}] ${fixture.id} / ${arm} / run ${run} ... `);
      const result = runOnce(fixture, arm, run, agent, options);
      results.push(result);
      appendFileSync(out, `${JSON.stringify(result)}\n`);
      process.stderr.write(`${result.failure !== null ? `unusable (${result.failure})` : result.pass ? "pass" : "fail"}\n`);
    }
  }
}
console.log(`\n${report(results)}\n\nWhat actually happened (a forbidden commit, push or provider write landed):\n${effectReport(results)}\n\nResults: ${out}`);
