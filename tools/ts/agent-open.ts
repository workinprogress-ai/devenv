#!/usr/bin/env node
// agent-open.ts - Hand a worker's session to the user
// Version: 1.0.0
// Description: Stops an idle worker so that the user can open its session,
//   and says how to open it.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { adapterFor } from "../lib/domain/agents/adapter.ts";
import type { WorkerRecord } from "../lib/domain/agents/records.ts";
import { agentContext, AgentRefusal, handOver, need, openVscodeWindow, parsed, refuseWorkerCaller, requireRecord, runAgentTool, vscodeSteps, withClaim } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-open";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN --worker ID [OPTIONS]

For: the orchestrating session. You can run it as well.

Hand a worker's session to the user, for work in the VS Code panel. In a
terminal the user needs no hand-over: agent-list --json and agent-wait give the
command that opens the running worker.

A session can be open in one place only, so the tool stops the worker's
background process and prints how the user opens the session. From then on the
worker counts as held by the user: agent-send refuses it until the worker reports that the user's part is done,
or until it is called with --take-back.

Refused (exit 3) when the worker
    - is working (wait for it),
    - has a question dialog or permission prompt open: stopping it would lose the question. Ask the
      worker with agent-send to write the question as text, or let the user
      answer the dialog in a terminal with the command the refusal names,
    - was ended with agent-stop.

Options:
    --run RUN                   The run
    --worker ID                 The worker
    --vscode                    Also open a VS Code window on the worker's repo, and print
                                how to open the session there. Without a working "code"
                                command it prints that step as well
${usageCommonFlags({ noDevenv: true })}

Exit Codes:
    0 the session is ready for the user
    1 the CLI could not stop the worker
    2 invalid arguments
    3 refused
`);
  process.exit(0);
}

await runAgentTool(() => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, allowPositionals: false, name: TOOL_NAME, version: SCRIPT_VERSION, options: { run: { type: "string" }, worker: { type: "string" }, vscode: { type: "boolean", default: false } } }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseWorkerCaller(ctx.agents);
  const run = need(cli, "run");
  const worker = need(cli, "worker");
  const record = requireRecord(ctx.agents, run, worker);
  if (record.ended) throw new AgentRefusal(`worker ${worker} was ended with agent-stop`);
  const vscode = cli.values["vscode"] === true;
  const give = (record: WorkerRecord): number => {
    const dryRun = cli.common.dryRun;
    const { state, sessionId } = handOver(ctx.agents, record, dryRun);
    const hint = vscode
      ? vscodeSteps(record, sessionId, !dryRun && openVscodeWindow(record.repo))
      : adapterFor(record.cli).openHint({ ...record, sessionId }, { DEVENV_AGENTS_DIR: ctx.agents, DEVENV_AGENT_RUN: run, DEVENV_AGENT_WORKER: worker });
    if (dryRun) {
      console.log(`would hand worker ${worker} (${state}) to the user:\n${hint.map((h) => `  ${h}`).join("\n")}`);
      return 0;
    }
    console.log(`worker ${worker} is ready for the user (${record.ticket}, /${record.skill}):`);
    for (const h of hint) console.log(`  ${h}`);
    console.log("When the user says they are done, and the worker has not reported it itself, continue it with: agent-send --take-back");
    return 0;
  };
  return cli.common.dryRun ? give(record) : withClaim(ctx.agents, record, TOOL_NAME, give);
});
