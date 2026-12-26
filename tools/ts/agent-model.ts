#!/usr/bin/env node
// agent-model.ts - Change the model of workers
// Version: 1.0.0
// Description: Puts the conversation of one or more workers on another model.
//   A worker that is busy changes with its next message.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { orchestratorMessage } from "../lib/domain/agents/brief.ts";
import { updateRecord, withAgentsLock, type WorkerRecord } from "../lib/domain/agents/records.ts";
import { agentContext, AgentRefusal, AgentUsageError, changeModel, EXIT_REFUSED, liveStateAfterReport, many, need, parsed, refuseWorkerCaller, requireRecord, runAgentTool, text, withClaim } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-model";
/** What an idle worker is told. The CLI changes the model only together with a message. */
const NOTICE = "The user has put this session on another model. Nothing else has changed: what you wait for, you still wait for. Answer only \"ok\". Do not go on with your work and do not report.";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN --worker ID... --model MODEL [OPTIONS]

For: you and the orchestrating session, which runs it at your request.

Put workers on another model. The user decides this; the orchestrating session
runs it at their request. A worker keeps its conversation, everything it was
started with, and the questions it waits on. It gets a one-line message about the
change, which it only acknowledges. The CLI may give it a new session for that,
so the command that opens the worker can change.

A worker that is in the middle of a turn, or has a dialog open, is not
interrupted: the choice is recorded and takes effect with the next message that
agent-send gives it. agent-list shows it until then. A second call replaces it.

Refused (exit 3) for a worker that the user has open or that agent-open handed
to them (they can change the model there), and for one that was ended.

Options:
    --run RUN                   The run
    --worker ID                 The worker. Repeatable
    --model MODEL               The model, as the worker's CLI names it
    --effort LEVEL              The effort (default: the one the worker was started with)
${usageCommonFlags({ noDevenv: true })}

Exit Codes:
    0 every worker uses the model, or will with its next message
    1 the CLI could not change a worker; that worker stays as it was,
      unless the message says that a new session could not be recorded or found
    2 invalid arguments
    3 refused for at least one worker; the others were changed

Examples:
    ${TOOL_NAME} --run sprint-12 --worker plan-app-41 --worker plan-app-42 --model sonnet
    ${TOOL_NAME} --run sprint-12 --worker delegate-40 --model opus --effort high
`);
  process.exit(0);
}

await runAgentTool(() => {
  const cli = parsed(() => toolCli({
    rejectEmptyValues: true,
    allowPositionals: false,
    name: TOOL_NAME,
    version: SCRIPT_VERSION,
    options: { run: { type: "string" }, worker: { type: "string", multiple: true }, model: { type: "string" }, effort: { type: "string" } },
  }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseWorkerCaller(ctx.agents);
  const run = need(cli, "run");
  const workers = [...new Set(many(cli, "worker"))];
  if (workers.length === 0) throw new AgentUsageError("--worker is required");
  const model = need(cli, "model");
  const effort = text(cli, "effort");
  const records = workers.map((w) => requireRecord(ctx.agents, run, w));
  const chosen = `${model}${effort === "" ? "" : `, effort ${effort}`}`;

  const change = (record: WorkerRecord): string => {
    if (record.ended) throw new AgentRefusal("it was ended with agent-stop");
    const live = liveStateAfterReport(ctx.agents, record);
    if (live.state === "with-user" || record.heldSince !== "") throw new AgentRefusal("the user has it; they can change the model in the session");
    if (live.state === "missing") throw new AgentRefusal(`${record.cli} does not know its session (${live.detail})`);
    const later = live.state === "working" || live.state === "asking" || live.state === "permission";
    if (cli.common.dryRun) return `would change to ${chosen}${later ? " with its next message" : ""}`;
    if (later) {
      withAgentsLock(ctx.agents, () =>
        updateRecord(ctx.agents, run, record.worker, (r) => {
          r.nextModel = model;
          r.nextEffort = effort;
        }),
      );
      return `is busy (${live.state}); it changes to ${chosen} with its next message`;
    }
    changeModel(ctx, record, live.sessionId, model, effort || record.effort, orchestratorMessage(NOTICE));
    return `now uses ${chosen}`;
  };

  let failed = 0;
  let refused = 0;
  for (const record of records) {
    try {
      console.log(`worker ${record.worker}: ${cli.common.dryRun ? change(record) : withClaim(ctx.agents, record, TOOL_NAME, change)}`);
    } catch (e) {
      if (e instanceof AgentRefusal) refused += 1;
      else failed += 1;
      console.error(`worker ${record.worker}: not changed, ${errorMessage(e)}`);
    }
  }
  return failed > 0 ? 1 : refused > 0 ? EXIT_REFUSED : 0;
});
