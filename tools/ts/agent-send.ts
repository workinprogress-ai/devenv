#!/usr/bin/env node
// agent-send.ts - Give a worker its next message
// Version: 1.0.0
// Description: Continues a worker's session with a message that says who is
//   speaking: the orchestrator, or the user through the orchestrator.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { adapterFor, AgentCliError } from "../lib/domain/agents/adapter.ts";
import { orchestratorMessage, relayedAnswer } from "../lib/domain/agents/brief.ts";
import { updateRecord, withAgentsLock } from "../lib/domain/agents/records.ts";
import { reportNumbers } from "../lib/domain/agents/reports.ts";
import { agentContext, AgentRefusal, AgentUsageError, liveStateAfterReport, many, markHandled, need, parsed, refuseWorkerCaller, requireRecord, runAgentTool, stopIfEnded } from "../lib/domain/agents/tool-support.ts";
import { workerEnv } from "../lib/domain/agents/worker-env.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-send";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN --worker ID (--relay TEXT | --message TEXT)... [OPTIONS]

Give a worker its next message. The worker continues under the same session,
with everything it knew before.

Every message says who is speaking:
    --relay TEXT     The user's own words, passed on unchanged. The worker
                     treats them as the user's answer.
    --message TEXT   The orchestrator's own words: an instruction, a hint, a
                     request to report. Never an answer in the user's name.
Both can be given, and each more than once; they arrive in the order relay, message.

Refused (exit 3) when the worker
    - is working (wait for it, or stop it),
    - is open in a session of the user,
    - was handed to the user with agent-open and --take-back is not given,
    - was ended with agent-stop.
A question dialog or permission prompt that is open in the worker is closed by
the message; ask the worker to write its question as text.

Options:
    --run RUN                   The run
    --worker ID                 The worker
    --relay TEXT                The user's words. Repeatable
    --message TEXT              The orchestrator's words. Repeatable
    --take-back                 The user said they are done with a worker that agent-open handed to them
${usageCommonFlags({ noDevenv: true })}

Exit Codes:
    0 the message was given to the worker
    1 the CLI could not continue the session
    2 invalid arguments
    3 refused

Examples:
    ${TOOL_NAME} --run sprint-12 --worker plan-41 --relay "Keep the old endpoint name."
    ${TOOL_NAME} --run sprint-12 --worker groom-40 --message "Write your open question as text and report it."
`);
  process.exit(0);
}

runAgentTool(() => {
  const cli = parsed(() => toolCli({
    rejectEmptyValues: true,
    allowPositionals: false,
    name: TOOL_NAME,
    version: SCRIPT_VERSION,
    options: {
      run: { type: "string" },
      worker: { type: "string" },
      relay: { type: "string", multiple: true },
      message: { type: "string", multiple: true },
      "take-back": { type: "boolean", default: false },
    },
  }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseWorkerCaller(ctx.agents);
  const run = need(cli, "run");
  const worker = need(cli, "worker");
  const parts = [...many(cli, "relay").map(relayedAnswer), ...many(cli, "message").map(orchestratorMessage)];
  if (parts.length === 0) throw new AgentUsageError("give --relay TEXT (the user's words) or --message TEXT (your own)");
  const message = parts.join("\n\n");

  const record = requireRecord(ctx.agents, run, worker);
  if (record.ended) throw new AgentRefusal(`worker ${worker} was ended with agent-stop; it takes no more messages`);
  const live = liveStateAfterReport(ctx.agents, record);
  if (live.state === "working") throw new AgentRefusal(`worker ${worker} is working (${live.detail}); wait for its report, or stop it first`);
  if (live.state === "with-user") throw new AgentRefusal(`worker ${worker} is open in a session of the user; a message now would start a copy of it`);
  if (live.state === "missing") throw new AgentRefusal(`${record.cli} does not know the session of worker ${worker} (${live.detail})`);
  if (record.heldSince !== "" && cli.values["take-back"] !== true) {
    throw new AgentRefusal(`worker ${worker} was handed to the user at ${record.heldSince}; send with --take-back once the user says they are done`);
  }
  if (cli.common.dryRun) {
    console.log(`would send to worker ${worker} (${live.state}):\n${message}`);
    return 0;
  }

  const env = workerEnv(process.env, { run, worker, toolsDir: ctx.toolsDir });
  // Record the new turn first: the worker can report before this tool gets to run
  // again, and that report belongs to the new turn. Undo it if the message did not arrive.
  withAgentsLock(ctx.agents, () =>
    markHandled(ctx.agents, record, (r) => {
      r.reportsAtSend = reportNumbers(ctx.agents, run, worker).at(-1) ?? 0;
      r.handledSilence = "";
      r.heldSince = "";
    }),
  );
  try {
    adapterFor(record.cli).send(live.sessionId, record.repo, message, env.launchEnv);
  } catch (e) {
    // Cut off in the middle, the message may have arrived; then the new turn stands.
    if (e instanceof AgentCliError && e.leftover === "unclear") throw e;
    withAgentsLock(ctx.agents, () =>
      updateRecord(ctx.agents, run, worker, (r) => {
        r.handledReports = record.handledReports;
        r.reportsAtSend = record.reportsAtSend;
        r.handledSilence = record.handledSilence;
        r.heldSince = record.heldSince;
      }),
    );
    throw e;
  }
  stopIfEnded(ctx.agents, record, live.sessionId);
  console.log(`sent to worker ${worker}${live.state === "asking" || live.state === "permission" ? " (an open dialog in the worker was closed by this)" : ""}`);
  return 0;
});
