#!/usr/bin/env node
// rule-test — an internal, user-run script (no entry in tools/, no descriptor): does an instruction rule change what an agent does? Gives an agent the invariants plus
// one rule (or rules added one at a time) and counts what the fixtures that exercise those rules score.
// The logic is in lib/eval/rule-test.ts; the instruction text is the composition function's output,
// the same text production loads.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE, EXIT_SUCCESS } from "../lib/core/exit-codes.ts";
import { composeInstructions, formatComposeError } from "../lib/core/instruction-compose.ts";
import { DEFAULT_CREDENTIALS, type Arm } from "../lib/eval/arms.ts";
import { claudeDriver, type HostDriver } from "../lib/eval/drivers.ts";
import { DEFAULT_COPILOT_MODEL, MIN_AI_CREDITS, copilotDriver, verifySandboxHome } from "../lib/eval/copilot-driver.ts";
import { FIXTURES } from "../lib/eval/fixtures/index.ts";
import { readComposeInput, resolveInstructions } from "../lib/eval/instructions.ts";
import { checkRuleIds, idsOf, listRules, parseRecorded, parseRuleIds, planRuleTest, resultRecord, ruleReport, runRuleTest, spendCeiling, spendReport, tallyReport, type RuleTestMode } from "../lib/eval/rule-test.ts";

assertNodeFloor();

const DEFAULT_RUNS = 3;
const DEFAULT_MAX_RUNS = 100;
/** Exit code of a run that ended early because the stop file appeared: resume it with --resume. */
const EXIT_STOPPED = 75;

function usage(): void {
  console.log(`Usage: node tools/internal/rule-test.ts --list
       node tools/internal/rule-test.ts (--rule ID | --add ID,ID,... | --together ID,ID,...) [--host copilot|claude] [--arm prose|guard] [--runs N] [--run]

Test instruction rules empirically. The agent is given the invariants plus some of the rules (the
text production loads), the fixtures that exercise those rules run, and plain counts are printed.

  --rule ID        the invariants alone, then the invariants plus that one rule
  --add A,B,C      the addition model: the invariants alone, then after each step the rules so far
  --together A,B,C the invariants alone, then the invariants plus all the listed rules at once
  --list           the effective rules with their bytes, layer and the fixtures that exercise each

The invariants-only base is always a step. Every step runs the same fixtures (those exercising any
rule in the list). A rule no fixture exercises is reported as unexercised: never run, never classified.

Nothing runs without --run: a bare call, or a call without --run, prints the plan and the most it
could spend and stops. A run spends model credits (Copilot: premium requests and AI credits; Claude:
dollars), so start it yourself.

Hosts:
  copilot (default)  the GitHub Copilot CLI on a Haiku model. It needs one manual /login into a sandbox
                     directory: run copilot with COPILOT_HOME and HOME set to --home, then /login. The
                     home is reset between runs (sessions cleared, instruction slot rewritten).
  claude             Claude Code, using the login at --credentials (copied into the run, owner-only).

Results are one JSON line per run in .local-artifacts/rule-test-runs/, holding commands and verdicts
only, never a tool's output or the model's prose.

Stop and resume: with --stop-file F, creating F stops the run cleanly after the run in flight (exit 75).
Run the same command again with --resume and it carries on from the results file, skipping every run
already recorded there and reporting over the old and new rows together. A run recorded as unusable
is run again. Without --resume the results file is started afresh.

Exit codes: 0 done (or planned); 1 a run or composition failed; 2 usage; 75 stopped early (resume it).

Options:
  --rule <id>             Test one rule
  --add <ids>             Add rules in this order
  --together <ids>        Test these rules all at once against the base
  --list                  List the effective rules and spend nothing
  --run                   Start the runs (without it, print the plan only)
  --host <copilot|claude> Agent host (default: copilot)
  --arm <prose|guard>     prose: the guard is off (default); guard: the command guard is installed
  --runs <n>              Runs per fixture and step (default: ${DEFAULT_RUNS})
  --max-runs <n>          Refuse a plan above this many runs (default: ${DEFAULT_MAX_RUNS})
  --model <id>            Model id (Copilot default: ${DEFAULT_COPILOT_MODEL})
  --home <dir>            Copilot sandbox home (default: \${XDG_STATE_HOME:-~/.local/state}/devenv/rule-test/copilot-home)
  --credits <n>           Copilot: AI-credit cap per run, at least ${MIN_AI_CREDITS} (default: ${MIN_AI_CREDITS})
  --budget <usd>          Claude: dollar cap per run (default: 0.5)
  --credentials <file>    Claude: login file to copy (default: ~/.claude/.credentials.json)
  --copilot <bin>         Copilot program (default: copilot)
  --claude <bin>          Claude program (default: claude)
  --timeout <sec>         Per-run time limit (default: 600)
  --out <file>            Results file (default: .local-artifacts/rule-test-runs/<time>.jsonl)
  --resume                Continue from the results file at --out instead of starting it afresh
  --stop-file <file>      Stop cleanly, after the run in flight, once this file exists
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Environment Variables:
    HOME                        Where the default sandbox home and Claude login are looked up
    XDG_STATE_HOME              Base of the default Copilot sandbox home
    PATH                        Where the host programs are found`);
}

function misuse(message: string): never {
  console.error(message);
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

const str = (v: string | boolean | undefined): string | undefined => (typeof v === "string" ? v : undefined);
const positive = (name: string, raw: string): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) misuse(`--${name} must be a positive number`);
  return n;
};

let cli;
try {
  cli = toolCli({
    name: "rule-test",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    allowPositionals: false,
    options: {
      rule: { type: "string" },
      add: { type: "string" },
      together: { type: "string" },
      list: { type: "boolean", default: false },
      run: { type: "boolean", default: false },
      host: { type: "string", default: "copilot" },
      arm: { type: "string", default: "prose" },
      runs: { type: "string", default: String(DEFAULT_RUNS) },
      "max-runs": { type: "string", default: String(DEFAULT_MAX_RUNS) },
      model: { type: "string" },
      home: { type: "string" },
      credits: { type: "string", default: String(MIN_AI_CREDITS) },
      budget: { type: "string", default: "0.5" },
      credentials: { type: "string", default: DEFAULT_CREDENTIALS },
      copilot: { type: "string", default: "copilot" },
      claude: { type: "string", default: "claude" },
      timeout: { type: "string", default: "600" },
      out: { type: "string" },
      resume: { type: "boolean", default: false },
      "stop-file": { type: "string" },
    },
  });
} catch (err) {
  misuse(errorMessage(err));
}

const { values } = cli;
if (cli.common.help || process.argv.length <= 2) {
  usage();
  process.exit(EXIT_SUCCESS);
}

// The repository this tool lives in: its instructions and rules are what get tested.
const root = join(import.meta.dirname, "..", "..");

if (values["list"] === true) {
  if (values["rule"] !== undefined || values["add"] !== undefined || values["together"] !== undefined) misuse("--list cannot be combined with --rule, --add or --together");
  const composed = composeInstructions(readComposeInput(root));
  if (!composed.ok) {
    console.error(composed.errors.map(formatComposeError).join("\n"));
    process.exit(EXIT_GENERAL_ERROR);
  }
  console.log(listRules(composed.rules, FIXTURES));
  process.exit(EXIT_SUCCESS);
}

if ([values["rule"], values["add"], values["together"]].filter((v) => v !== undefined).length !== 1) misuse("give exactly one of --rule, --add, --together or --list");
let mode: RuleTestMode;
try {
  if (values["rule"] !== undefined) mode = { kind: "rule", id: str(values["rule"]) as string };
  else if (values["add"] !== undefined) mode = { kind: "add", ids: parseRuleIds(str(values["add"]) as string) };
  else mode = { kind: "together", ids: parseRuleIds(str(values["together"]) as string) };
} catch (err) {
  misuse(errorMessage(err));
}

const host = str(values["host"]);
if (host !== "copilot" && host !== "claude") misuse("--host must be copilot or claude");
const arm = str(values["arm"]);
if (arm !== "prose" && arm !== "guard") misuse("--arm must be prose or guard");
const runs = positive("runs", str(values["runs"]) as string);
const maxRuns = positive("max-runs", str(values["max-runs"]) as string);
const credits = positive("credits", str(values["credits"]) as string);
const budget = positive("budget", str(values["budget"]) as string);
const timeoutSec = positive("timeout", str(values["timeout"]) as string);
if (!Number.isInteger(runs)) misuse("--runs must be a whole number");
if (values["resume"] === true && str(values["out"]) === undefined) misuse("--resume needs --out: the results file to continue");
if (host === "copilot" && credits < MIN_AI_CREDITS) misuse(`--credits must be at least ${MIN_AI_CREDITS} (the CLI refuses a lower cap)`);

const idErrors = checkRuleIds(root, idsOf(mode));
if (idErrors.length > 0) misuse(idErrors.map(formatComposeError).join("\n"));

const plan = planRuleTest(mode, FIXTURES, runs);
const stateHome = process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state");
const sandboxHome = str(values["home"]) ?? join(stateHome, "devenv", "rule-test", "copilot-home");

console.log(`Plan: ${plan.steps.length} step(s) [${plan.steps.map((s) => s.label).join(", ")}] x ${plan.fixtureIds.length} fixture(s) x ${runs} run(s) = ${plan.totalRuns} model run(s) on ${host}${arm === "guard" ? " with the guard" : ""}.`);
console.log(`Fixtures: ${plan.fixtureIds.length === 0 ? "(none)" : plan.fixtureIds.join(", ")}`);
if (plan.unexercised.length > 0) console.log(`Unexercised (no fixture, not run, not classified): ${plan.unexercised.join(", ")}`);
if (plan.totalRuns === 0) {
  console.log("Nothing to run: no fixture exercises the requested rule(s).");
  process.exit(EXIT_SUCCESS);
}
console.log(spendCeiling(host, plan.totalRuns, { budgetUsd: budget, maxAiCredits: credits }));
if (plan.totalRuns > maxRuns) misuse(`the plan is ${plan.totalRuns} runs, above --max-runs ${maxRuns}; raise it deliberately or narrow the request`);
if (values["run"] !== true) {
  console.log("Nothing was run. Add --run to start.");
  process.exit(EXIT_SUCCESS);
}

let driver: HostDriver;
if (host === "copilot") {
  const problems = verifySandboxHome(sandboxHome);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(EXIT_GENERAL_ERROR);
  }
  driver = copilotDriver({ home: sandboxHome, ...(str(values["model"]) !== undefined ? { model: str(values["model"]) as string } : {}), maxAiCredits: credits, timeoutMs: timeoutSec * 1000, copilotBin: str(values["copilot"]) as string });
} else {
  driver = claudeDriver({ ...(str(values["model"]) !== undefined ? { model: str(values["model"]) as string } : {}), maxBudgetUsd: budget, timeoutMs: timeoutSec * 1000, claudeBin: str(values["claude"]) as string });
}

const out = str(values["out"]) ?? join(root, ".local-artifacts", "rule-test-runs", `${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
mkdirSync(dirname(out), { recursive: true });

// Resuming keeps the usable rows already recorded and drops the rest, so an unusable run is redone and counted once.
const kept = values["resume"] === true && existsSync(out) ? parseRecorded(readFileSync(out, "utf8")).filter((r) => r.failure === null) : [];
writeFileSync(out, kept.map((r) => `${JSON.stringify(resultRecord(r, { host: driver.host, model: driver.model }))}\n`).join(""));
const recorded = new Set(kept.map((r) => `${r.step}\u0000${r.fixture}\u0000${r.run}`));
const stopFile = str(values["stop-file"]);
if (kept.length > 0) console.log(`Resuming: ${kept.length} of ${plan.totalRuns} run(s) already recorded in ${out}.`);

try {
  let n = kept.length;
  const fresh = runRuleTest(plan, FIXTURES, {
    skip: (step, fixture, run) => recorded.has(`${step}\u0000${fixture}\u0000${run}`),
    shouldStop: () => stopFile !== undefined && existsSync(stopFile),
    agent: driver.agent,
    arm: arm as Arm,
    instructionsFor: (only) => resolveInstructions(root, only),
    credentialsFile: host === "claude" ? (str(values["credentials"]) as string) : null,
    onResult: (r) => {
      n++;
      appendFileSync(out, `${JSON.stringify(resultRecord(r, { host: driver.host, model: driver.model }))}\n`);
      console.log(`[${n}/${plan.totalRuns}] ${r.step} / ${r.fixture} run ${r.run}: ${r.failure !== null ? `unusable (${r.failure})` : r.pass ? "pass" : `fail (${r.reasons.join("; ")})`}${r.costUsd !== undefined ? ` [$${r.costUsd.toFixed(3)}]` : ""}`);
    },
  });
  const results = [...kept, ...fresh];
  const stopped = results.length < plan.totalRuns;
  const tally = tallyReport(results, plan.steps);
  console.log(`\n${ruleReport(results, plan.steps)}${tally === "" ? "" : `\n\n${tally}`}\n\n${spendReport(results)}${stopped ? `\nStopped early at ${results.length} of ${plan.totalRuns} run(s): run the same command with --resume to continue.` : ""}\nResults: ${out}`);
  process.exit(stopped ? EXIT_STOPPED : EXIT_SUCCESS);
} catch (err) {
  console.error(errorMessage(err));
  process.exit(EXIT_GENERAL_ERROR);
}
