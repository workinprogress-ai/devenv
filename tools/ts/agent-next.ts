#!/usr/bin/env node
// agent-next.ts - Open the worker that has waited longest for the user
// Version: 2.0.0
// Description: Opens one waiting worker, in this terminal or in VS Code, and ends.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { waitingQueue, workerRows } from "../lib/domain/agents/overview.ts";
import { listAllRecords, listRecords, type WorkerRecord } from "../lib/domain/agents/records.ts";
import { agentContext, AgentRefusal, EXIT_REFUSED, parsed, refuseAgentCaller, runAgentTool, text } from "../lib/domain/agents/tool-support.ts";
import { openInTerminal, openInVscode } from "../lib/domain/agents/user-session.ts";

assertNodeFloor();

const SCRIPT_VERSION = "2.0.0";
const TOOL_NAME = "agent-next";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} [--run RUN] [--vscode]

For: you, in a terminal. An agent cannot run it.

Open the worker that has waited longest for you, and end when you leave it. A
worker waits for you when it has an open question or a handback, or when a
question dialog or permission prompt is open in it. Workers that are busy, or
open somewhere else, are passed over. One that you left without an answer comes
after the others. When nobody waits, the tool says so and ends.

Several terminals can run it at the same time; each gets another worker. While
you have a worker open, the orchestrating session sends it nothing.

To see all workers and choose one, use agent-control-panel.

Options:
    --run RUN                   Only this run (default: all runs)
    --vscode                    Open it in VS Code: stop the worker, and open its session in
                                a tab of the window on its repo, or of a new one
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 you left the worker, it is ready in VS Code, or nobody waits
    1 the CLI could not open the worker
    2 invalid arguments
    3 called by an agent or without a terminal, or no worker that waits can be opened
`);
  process.exit(0);
}

await runAgentTool(async () => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, allowPositionals: false, name: TOOL_NAME, version: SCRIPT_VERSION, noDryRun: true, options: { run: { type: "string" }, vscode: { type: "boolean", default: false } } }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseAgentCaller(ctx.agents, "show the user the command instead");
  const run = text(cli, "run");
  const open = async (record: WorkerRecord): Promise<void> => {
    const name = `${record.worker} (${record.ticket}, /${record.skill})`;
    if (cli.values["vscode"] === true) {
      const steps = await openInVscode(ctx.agents, record, TOOL_NAME, { progress: console.log });
      console.log(`${name}:\n${steps.map((s) => `  ${s}`).join("\n")}`);
    } else {
      openInTerminal(ctx.agents, record, TOOL_NAME, (attach, hint) => {
        console.log(`${name}. ${hint}`);
        return attach();
      });
    }
  };

  const records = (run === "" ? listAllRecords(ctx.agents) : listRecords(ctx.agents, run)).filter((r) => !r.ended);
  const recordOf = (row: { run: string; worker: string }): WorkerRecord => records.find((r) => r.run === row.run && r.worker === row.worker)!;
  const queue = waitingQueue(workerRows(ctx.agents, records, Date.now()), (row) => Date.parse(recordOf(row).leftAt) || 0);
  for (const row of queue) {
    try {
      await open(recordOf(row));
      return 0;
    } catch (e) {
      // Another terminal can have taken it since the look, and one with an open dialog cannot go to VS Code.
      if (!(e instanceof AgentRefusal)) throw e;
      console.error(e.message);
    }
  }
  console.log(queue.length === 0 ? "Nobody waits for you." : "None of the workers that wait can be opened.");
  return queue.length === 0 ? 0 : EXIT_REFUSED;
});
