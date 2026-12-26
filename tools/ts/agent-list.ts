#!/usr/bin/env node
// agent-list.ts - The workers of a run and their state
// Version: 1.0.0
// Description: Lists worker records with the live state their CLI reports.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { followScreen, modelLines, workerRows, type WorkerRow } from "../lib/domain/agents/overview.ts";
import { listAllRecords, listRecords, listRuns } from "../lib/domain/agents/records.ts";
import { agentContext, AgentUsageError, parsed, refuseAgentCaller, runAgentTool, text } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-list";
const REFRESH_MS = 5000;

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} [--run RUN] [OPTIONS]

For: you and the orchestrating session. --follow is for you only.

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
    --follow                    For the user, in a terminal: keep the list on the
                                screen and refresh it every ${REFRESH_MS / 1000} seconds until Ctrl+C.
                                Workers that need the user come first, with the
                                command that opens them. Also shows when each
                                worker was last active, and the phase and ticked
                                tasks of a delegate worker's plan
    --json                      Print as JSON; "open" is the command with which the
                                user opens a worker in a terminal
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 success (also when there are no workers)
    1 a worker record cannot be read
    2 invalid arguments
    3 --follow was called by an agent or without a terminal
`);
  process.exit(0);
}

/** Keep the overview on the screen until the user ends it. The screen's former content comes back afterwards. */
async function follow(look: () => WorkerRow[]): Promise<number> {
  const out = process.stdout;
  let end: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, end);
  let rows: WorkerRow[] = [];
  let stopped = false;
  const draw = (): void => {
    const size = { columns: out.columns || 80, rows: out.rows || 24 };
    out.write(`\x1b[H\x1b[2J${followScreen(rows, size, Date.now(), `${new Date().toLocaleTimeString()}, refreshed every ${REFRESH_MS / 1000} s. Ctrl+C ends the view, the workers go on.`)}`);
  };
  out.write("\x1b[?1049h\x1b[?25l");
  out.on("resize", draw);
  try {
    void ended.then(() => {
      stopped = true;
    });
    while (!stopped) {
      rows = look();
      draw();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([ended, new Promise((resolve) => { timer = setTimeout(resolve, REFRESH_MS); })]);
      clearTimeout(timer);
    }
  } finally {
    out.off("resize", draw);
    out.write("\x1b[?25h\x1b[?1049l");
  }
  return 0;
}

await runAgentTool(() => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, allowPositionals: false, name: TOOL_NAME, version: SCRIPT_VERSION, noDryRun: true, options: { run: { type: "string" }, json: { type: "boolean", default: false }, follow: { type: "boolean", default: false } } }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  const run = text(cli, "run");
  const look = (): WorkerRow[] => workerRows(ctx.agents, run === "" ? listAllRecords(ctx.agents) : listRecords(ctx.agents, run), Date.now());
  if (cli.values["follow"] === true) {
    if (cli.values["json"] === true) throw new AgentUsageError("--follow and --json do not go together");
    refuseAgentCaller(ctx.agents, "an orchestrating session waits with agent-wait");
    return follow(look);
  }
  const rows = look();

  if (cli.values["json"] === true) {
    console.log(JSON.stringify({ runs: run === "" ? listRuns(ctx.agents) : [run], workers: rows }, null, 2));
    return 0;
  }
  if (rows.length === 0) {
    console.log(run === "" ? "no workers" : `run "${run}" has no workers`);
    return 0;
  }
  const table = [["RUN", "WORKER", "TICKET", "SKILL", "KIND", "STATE", "REPORTS", "NOTES"], ...rows.map((r) => [r.run, r.worker, r.ticket, r.skill, r.kind, r.state, `${r.reports_new}/${r.reports_total}`, r.notes.join("; ")])];
  const widths = table[0]!.map((_, c) => Math.max(...table.map((row) => row[c]!.length)));
  for (const row of table) console.log(row.map((cell, c) => (c === row.length - 1 ? cell : cell.padEnd(widths[c]!))).join("  ").trimEnd());
  const models = modelLines(rows);
  if (models.length > 0) console.log(`\nMODELS\n${models.map((m) => `  ${m}`).join("\n")}`);
  return 0;
});
