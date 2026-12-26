#!/usr/bin/env node
// agent-list.ts - The workers of a run and their state
// Version: 1.0.0
// Description: Lists worker records with the live state their CLI reports.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { modelLines, workerRows, type WorkerRow } from "../lib/domain/agents/overview.ts";
import { listAllRecords, listRecords, listRuns } from "../lib/domain/agents/records.ts";
import { agentContext, AgentUsageError, parsed, runAgentTool, text } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-list";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} [--run RUN] [OPTIONS]

For: you and the orchestrating session. To follow a run, use agent-control-panel.

List the workers of a run, or of every run, with their state.

The state combines the worker's record with what its CLI reports now:
    working, asking (question dialog open), permission (waits for a permission
    decision), with-user (the user has the session open), idle (turn over),
    stopped (no process, can be continued), missing (the CLI does not know the
    session), ended (stopped for good by agent-stop).
The CLI's state is a hint. What a worker has to say is in its reports; the
REPORTS column shows new/total, and agent-wait returns the new ones. An "open
report" is a question or handback the worker still waits on, whether it was
shown before or not; a worker that is done but not ended is noted as well. A
report that cannot be read is noted and otherwise left out.
A list of the models in use, with the workers on each, comes last. It is read
from the workers' logs, so it also shows a model that the user chose inside a
session.

Options:
    --run RUN                   Only this run (default: all runs)
    --active                    Only workers that have not ended
    --ended                     Only workers that have ended
    --waiting                   Only workers that need the user. Give at most one of these
    --json                      Print as JSON; "open" is the command with which the
                                user opens a worker in a terminal
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 success (also when there are no workers)
    1 a worker record cannot be read
    2 invalid arguments
`);
  process.exit(0);
}

await runAgentTool(() => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, allowPositionals: false, name: TOOL_NAME, version: SCRIPT_VERSION, noDryRun: true, options: { run: { type: "string" }, json: { type: "boolean", default: false }, active: { type: "boolean", default: false }, ended: { type: "boolean", default: false }, waiting: { type: "boolean", default: false } } }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  const run = text(cli, "run");
  const filters: Record<string, (r: WorkerRow) => boolean> = { active: (r) => r.state !== "ended", ended: (r) => r.state === "ended", waiting: (r) => r.waiting !== null };
  const chosen = Object.keys(filters).filter((name) => cli.values[name] === true);
  if (chosen.length > 1) throw new AgentUsageError(`give only one of ${chosen.map((name) => `--${name}`).join(", ")}`);
  const wanted = chosen[0] === undefined ? () => true : filters[chosen[0]]!;
  const rows = workerRows(ctx.agents, run === "" ? listAllRecords(ctx.agents) : listRecords(ctx.agents, run), Date.now()).filter(wanted);

  if (cli.values["json"] === true) {
    console.log(JSON.stringify({ runs: run === "" ? listRuns(ctx.agents) : [run], workers: rows }, null, 2));
    return 0;
  }
  if (rows.length === 0) {
    const which = chosen[0] === undefined ? "workers" : { active: "workers that have not ended", ended: "ended workers", waiting: "workers that wait for the user" }[chosen[0]];
    console.log(run === "" ? `no ${which}` : `run "${run}" has no ${which}`);
    return 0;
  }
  const table = [["RUN", "WORKER", "TICKET", "SKILL", "KIND", "STATE", "REPORTS", "NOTES"], ...rows.map((r) => [r.run, r.worker, r.ticket, r.skill, r.kind, r.state, `${r.reports_new}/${r.reports_total}`, r.notes.join("; ")])];
  const widths = table[0]!.map((_, c) => Math.max(...table.map((row) => row[c]!.length)));
  for (const row of table) console.log(row.map((cell, c) => (c === row.length - 1 ? cell : cell.padEnd(widths[c]!))).join("  ").trimEnd());
  const models = modelLines(rows);
  if (models.length > 0) console.log(`\nMODELS\n${models.map((m) => `  ${m}`).join("\n")}`);
  return 0;
});
