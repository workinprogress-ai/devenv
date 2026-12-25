#!/usr/bin/env node
// agent-open.ts - Hand a worker's session to the user
// Version: 1.0.0
// Description: Stops an idle worker so that the user can open its session,
//   and says how to open it.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { adapterFor } from "../lib/domain/agents/adapter.ts";
import { withAgentsLock } from "../lib/domain/agents/records.ts";
import { agentContext, AgentRefusal, liveStateAfterReport, markHandled, need, parsed, refuseWorkerCaller, requireRecord, runAgentTool } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-open";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN --worker ID [OPTIONS]

Hand a worker's session to the user. A session can be open in one place only,
so the tool stops the worker's background process and prints how the user
opens the session. From then on the worker counts as held by the user:
agent-send refuses it until the worker reports that the user's part is done,
or until it is called with --take-back.

Refused (exit 3) when the worker
    - is working (wait for it),
    - has a question dialog open: stopping it would lose the question. Ask the
      worker with agent-send to write the question as text, or let the user
      answer the dialog in a terminal with the command the refusal names,
    - was ended with agent-stop.

Options:
    --run RUN                   The run
    --worker ID                 The worker
${usageCommonFlags({ noDevenv: true })}

Exit Codes:
    0 the session is ready for the user
    1 the CLI could not stop the worker
    2 invalid arguments
    3 refused
`);
  process.exit(0);
}

runAgentTool(() => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, allowPositionals: false, name: TOOL_NAME, version: SCRIPT_VERSION, options: { run: { type: "string" }, worker: { type: "string" } } }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseWorkerCaller(ctx.agents);
  const run = need(cli, "run");
  const worker = need(cli, "worker");
  const record = requireRecord(ctx.agents, run, worker);
  if (record.ended) throw new AgentRefusal(`worker ${worker} was ended with agent-stop`);
  const adapter = adapterFor(record.cli);
  const live = liveStateAfterReport(ctx.agents, record);
  if (live.state === "working") throw new AgentRefusal(`worker ${worker} is working (${live.detail}); wait for its report before handing it over`);
  if (live.state === "asking") {
    throw new AgentRefusal(
      `worker ${worker} has a question dialog open, and stopping it would lose the question. Either ask it with agent-send to write the question as text, or let the user answer in a terminal: claude attach ${live.sessionId}`,
    );
  }
  if (live.state === "missing") throw new AgentRefusal(`${record.cli} does not know the session of worker ${worker} (${live.detail})`);
  const hint = adapter.openHint({ ...record, sessionId: live.sessionId });
  if (cli.common.dryRun) {
    console.log(`would hand worker ${worker} (${live.state}) to the user:\n${hint.map((h) => `  ${h}`).join("\n")}`);
    return 0;
  }
  if (live.state !== "with-user") adapter.stop(live.sessionId);
  withAgentsLock(ctx.agents, () =>
    markHandled(ctx.agents, record, (r) => {
      if (r.heldSince === "") r.heldSince = new Date().toISOString();
    }),
  );
  console.log(`worker ${worker} is ready for the user (${record.ticket}, /${record.skill}):`);
  for (const h of hint) console.log(`  ${h}`);
  console.log("When the user says they are done, and the worker has not reported it itself, continue it with: agent-send --take-back");
  return 0;
});
