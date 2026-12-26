#!/usr/bin/env node
// agent-open.ts - Hand a worker's session to the user
// Version: 1.0.0
// Description: Stops an idle worker so that the user can open its session,
//   and says how to open it, or opens it in a VS Code tab or this terminal.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { adapterFor } from "../lib/domain/agents/adapter.ts";
import type { WorkerRecord } from "../lib/domain/agents/records.ts";
import { agentContext, AgentRefusal, AgentUsageError, handOver, need, parsed, refuseAgentCaller, refuseWorkerCaller, requireRecord, runAgentTool, vscodeSteps, withClaim } from "../lib/domain/agents/tool-support.ts";
import { openInTerminal, openInVscode } from "../lib/domain/agents/user-session.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-open";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN --worker ID [--terminal | --vscode] [OPTIONS]

For: the orchestrating session, and you. --terminal is for you only.

Open a worker for the user. With --terminal it opens in this terminal, without
stopping the worker, and the tool ends when the user leaves it. That is the
command that agent-wait and agent-list --json give as "open".

Without --terminal it hands the worker over for work in the VS Code panel. A session can be open in one place only, so the tool stops the worker's
background process and prints how the user opens the session. From then on the
worker counts as held by the user: agent-send refuses it until the worker reports that the user's part is done,
or until it is called with --take-back.

Refused (exit 3) without --terminal when the worker
    - is working (wait for it),
    - has a question dialog or permission prompt open: stopping it would lose the question. Ask the
      worker with agent-send to write the question as text, or let the user
      answer the dialog in a terminal with the command the refusal names,
    - was ended with agent-stop.

Options:
    --run RUN                   The run
    --worker ID                 The worker
    --terminal                  For you, in a terminal: open it here
    --vscode                    Open the session in a tab of the VS Code window on the
                                worker's repo. Without such a window it opens one, which
                                takes about half a minute. When the right window is not
                                certain, it sends nothing, and says what did not work and
                                how to open the session by hand
${usageCommonFlags({ noDevenv: true })}

Exit Codes:
    0 the session is ready for the user, or the user has left it (--terminal)
    1 the CLI could not stop or open the worker
    2 invalid arguments
    3 refused
`);
  process.exit(0);
}

await runAgentTool(async () => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, allowPositionals: false, name: TOOL_NAME, version: SCRIPT_VERSION, options: { run: { type: "string" }, worker: { type: "string" }, vscode: { type: "boolean", default: false }, terminal: { type: "boolean", default: false } } }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseWorkerCaller(ctx.agents);
  const run = need(cli, "run");
  const worker = need(cli, "worker");
  const terminal = cli.values["terminal"] === true;
  if (terminal && (cli.values["vscode"] === true || cli.common.dryRun)) throw new AgentUsageError("--terminal opens the worker here; leave out --vscode and --dry-run");
  const record = requireRecord(ctx.agents, run, worker);
  if (terminal) {
    refuseAgentCaller(ctx.agents, "show the user the command instead");
    openInTerminal(ctx.agents, record, TOOL_NAME, (attach, hint) => {
      console.log(`${worker} (${record.ticket}, /${record.skill}). ${hint}`);
      return attach();
    });
    return 0;
  }
  if (record.ended) throw new AgentRefusal(`worker ${worker} was ended with agent-stop`);
  const vscode = cli.values["vscode"] === true;
  const ready = (lines: string[]): number => {
    console.log(`worker ${worker} is ready for the user (${record.ticket}, /${record.skill}):`);
    for (const l of lines) console.log(`  ${l}`);
    console.log("When the user says they are done, and the worker has not reported it itself, continue it with: agent-send --take-back");
    return 0;
  };
  if (vscode && !cli.common.dryRun) return ready(await openInVscode(ctx.agents, record, TOOL_NAME, { progress: console.log }));
  const give = (record: WorkerRecord): number => {
    const dryRun = cli.common.dryRun;
    const { state, sessionId } = handOver(ctx.agents, record, { dryRun, openIn: vscode ? "vscode" : "" });
    const hint = vscode
      ? vscodeSteps(record, sessionId, false)
      : adapterFor(record.cli).openHint({ ...record, sessionId }, { DEVENV_AGENTS_DIR: ctx.agents, DEVENV_AGENT_RUN: run, DEVENV_AGENT_WORKER: worker });
    if (dryRun) {
      console.log(`would hand worker ${worker} (${state}) to the user:\n${hint.map((h) => `  ${h}`).join("\n")}`);
      return 0;
    }
    return ready(hint);
  };
  return cli.common.dryRun ? give(record) : withClaim(ctx.agents, record, TOOL_NAME, give);
});
