// plan-parse — deterministic plan structure parsing.
// Extracts phases, tasks, completion state, and
// file-path anchors from Plan-*.md (or Implementation_plan-*.md) as JSON.
// Six modes: structure (default), anchors, census, summary, lint, approval.
// The parsers are regex ports of the bash awk engines; the vitest suite
// in tools/tests/ts/plan-parse.test.ts pins their behavior.

import { readFileSync, existsSync } from "node:fs";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { invalidArgs } from "../lib/core/args.ts";
import { logError } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { planApproval } from "../lib/domain/agents/approval.ts";
import { lintPlan, parsePlan, planAnchors, planCensus, planStructure, planSummary, type LintReport } from "../lib/domain/plan.ts";

assertNodeFloor();


function usage(): never {
  console.log(`Usage: plan-parse FILE [OPTIONS]

Parse a Plan-*.md (or Implementation_plan-*.md) deterministically.

Modes (exactly one per invocation; two is a usage error, exit 2):
    --structure  (default) Phases with tasks and completion state:
                 {phases:[{number,title,start_line,tasks:[{id,text,done}]}],
                 acs:[{id,text,done}], prerequisites:[{text,check,for,met,
                 ticked,open}]} from the section '## Prerequisites'; one
                 that is ticked without 'met:' is still open
    --anchors    File paths mentioned in the plan with existence check
                 relative to the plan's directory: {anchors:[{path,exists}]}
    --census     One-line completion summary per phase:
                 {census:[{phase,total,done,open}], totals:{tasks,done,open}}
    --summary    Single-object progress summary with the artifact header
                 routing fields (null when absent): plan_file, doc_id,
                 issue_number, planning_repo, phases_total, phases_complete,
                 current_phase, tasks_done/open/total, pct_tasks,
                 weighted{done,total,pct} (S=1 M=2 L=4, missing size counts
                 as M), sized_tasks ratio, open_questions, unchecked_acs
    --lint       Structural lint as JSON {errors, warnings, checks, ok};
                 exit 1 on any error
    --approval   Fingerprint of the plan under an execution agenda (needs
                 --agenda): {ok, fingerprint, target_repos, phases:[{number,
                 title,mode}]}. It covers the header's target_repos, the
                 phase numbers and titles, each phase's agenda
                 entry with its remarks, and the plan sync (a
                 missing "sync:" equals "sync: off"); ticks and
                 notes do not change it. Exit 1 with {ok:false, errors} when
                 the plan has no target_repos, the agenda cannot be read, or
                 a phase with open tasks has no agenda entry

Options:
    --agenda TEXT  With --approval only: the agenda line as recorded in the
                 session file, e.g. "1 delegate | 2 supervised (per-task)"
    --require-header  With --lint only: make the DEVENV_ARTIFACT_V1 header
                 mandatory and validated (the issue-artifact-upsert gate)
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 success (lint: no errors)
    1 lint errors found (--lint mode); plan not approvable (--approval mode)
    2 invalid arguments`);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Output (the document builders live in lib/domain/plan.ts)
// ---------------------------------------------------------------------------

function emitLint(r: LintReport, requireHeader: boolean, headerFound: boolean): never {
  const out = {
    errors: r.errors,
    warnings: r.warnings,
    checks: { phases: r.nPhases, tasks: r.nTasks, header: headerFound, header_required: requireHeader },
    ok: r.ok,
  };
  console.log(JSON.stringify(out));
  process.exit(r.ok ? 0 : 1);
}

function emit(doc: object): never {
  console.log(JSON.stringify(doc, null, 2));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Argv
// ---------------------------------------------------------------------------

const SCRIPT_VERSION = "1.3.0";

let mode = "structure";
let requireHeader = false;
let agenda: string | undefined;
let file = "";

try {
  const cli = toolCli({
    name: "plan-parse",
    version: SCRIPT_VERSION,
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      structure: { type: "boolean", default: false },
      anchors: { type: "boolean", default: false },
      census: { type: "boolean", default: false },
      summary: { type: "boolean", default: false },
      lint: { type: "boolean", default: false },
      approval: { type: "boolean", default: false },
      agenda: { type: "string" },
      "require-header": { type: "boolean", default: false },
    },
  });
  if (cli.common.help) usage();
  for (const a of cli.positionals) {
    if (file !== "") invalidArgs(`Unexpected argument: ${a}`);
    file = a;
  }
  // Report flags in command-line order (the original loop's contract):
  // "already set" names the flag that appeared FIRST on the line.
  const seen: string[] = [];
  const modeFlags = ["structure", "anchors", "census", "summary", "lint", "approval"] as const;
  const order: string[] = [];
  for (const a of process.argv.slice(2)) {
    const long = a.startsWith("--") ? a.slice(2) : "";
    if ((modeFlags as readonly string[]).includes(long)) order.push(long);
  }
  for (const m of modeFlags) {
    if (cli.values[m] === true) seen.push(m);
  }
  // Use command-line order for the duplicate report when available.
  const first = order.length > 0 ? order[0] : (seen[0] ?? mode);
  if (seen.length > 1) {
    const second = order.length > 1 ? order[1] : (seen[1] ?? "");
    console.error(`plan-parse: only one mode flag allowed (already set: --${first}, got --${second})`);
    process.exit(EXIT_MISUSE);
  }
  if (seen.length === 1) mode = seen[0] as string;
  requireHeader = cli.values["require-header"] === true;
  agenda = cli.values["agenda"] as string | undefined;
} catch (err) {
  if (err instanceof Error && err.message.startsWith("Unexpected argument")) throw err;
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (file === "") invalidArgs("FILE is required");
if (!existsSync(file)) invalidArgs(`File not found: ${file}`);
if (requireHeader && mode !== "lint") {
  invalidArgs("--require-header is only valid together with --lint");
}

if (mode === "approval" && agenda === undefined) invalidArgs("--approval needs --agenda TEXT");
if (mode !== "approval" && agenda !== undefined) invalidArgs("--agenda is only valid together with --approval");

const content = readFileSync(file, "utf8");
const parsed = parsePlan(content);

if (mode === "lint") {
  const r = lintPlan(file, parsed, requireHeader, content);
  emitLint(r, requireHeader, content.includes("DEVENV_ARTIFACT_V1"));
}
if (mode === "approval") {
  const a = planApproval(content, agenda ?? "");
  if (!a.ok) {
    console.log(JSON.stringify({ ok: false, errors: a.errors }, null, 2));
    process.exit(1);
  }
  emit({ ok: true, fingerprint: a.fingerprint, target_repos: a.targetRepos, phases: a.phases });
}
if (mode === "anchors") emit(planAnchors(file, content));
if (mode === "summary") emit(planSummary(file, parsed, content));
if (mode === "census") emit(planCensus(parsed));
emit(planStructure(parsed, content));
