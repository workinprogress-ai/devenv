#!/usr/bin/env node
// agent-send.ts - Give a worker its next message
// Version: 1.0.0
// Description: Continues a worker's session with a message that says who is
//   speaking: the orchestrator, or the user through the orchestrator.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { orchestratorMessage, relayedAnswer, relayedNote } from "../lib/domain/agents/brief.ts";
import { deliver } from "../lib/domain/agents/delivery.ts";
import { agentContext, AgentUsageError, many, need, notesFor, parsed, refuseWorkerCaller, requireRecord, runAgentTool } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-send";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN --worker ID (--relay TEXT | --note NOTE | --message TEXT)... [OPTIONS]

For: the orchestrating session. You can run it as well.

Give a worker its next message. The worker continues under the same session,
with everything it knew before.

Every message says who is speaking:
    --relay TEXT     The user's own words, passed on unchanged. The worker
                     treats them as the user's answer.
    --message TEXT   The orchestrator's own words: an instruction, a hint, a
                     request to report. Never an answer in the user's name.
    --note NOTE      What another worker of the run reported for this ticket,
                     passed on as reported: the user's words or a finding.
All can be given, and each more than once; they arrive in the order relay, note, message.

An approval is passed on only for a request that is still open, that agent-wait
has returned, and whose file (for an agenda: the scope of its plan) is still as it
was when the worker asked. Otherwise it is refused, and the worker has to ask again.

Refused (exit 3) when the worker
    - is working (wait for it, or stop it),
    - is open in a session of the user, also with "claude attach",
    - was handed to the user with agent-open and --take-back is not given,
    - was ended with agent-stop.
A question dialog or permission prompt that is open in the worker is closed by
the message; ask the worker to write its question as text.
A model that agent-model has set for a busy worker takes effect with this message.

Options:
    --run RUN                   The run
    --worker ID                 The worker
    --relay TEXT                The user's words. Repeatable
    --note WORKER:REPORT[:N]    A note from this report of that worker; N picks one, counted
                                from 1. Refused when it is for another ticket. Repeatable
    --message TEXT              The orchestrator's words. Repeatable
    --approve REPORT[:N]        With --relay: those words approve what the worker asked
                                for in this report ("approve" questions); N picks one
                                question of the report, counted from 1. Repeatable
    --take-back                 The user said they are done with a worker that agent-open handed to them
${usageCommonFlags({ noDevenv: true })}

Exit Codes:
    0 the message was given to the worker
    1 the CLI could not continue the session
    2 invalid arguments
    3 refused

Examples:
    ${TOOL_NAME} --run sprint-12 --worker plan-app-41 --relay "Keep the old endpoint name."
    ${TOOL_NAME} --run sprint-12 --worker plan-app-41 --relay "Looks good, approved." --approve 3
    ${TOOL_NAME} --run sprint-12 --worker groom-40 --message "Write your open question as text and report it."
`);
  process.exit(0);
}

await runAgentTool(() => {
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
      note: { type: "string", multiple: true },
      approve: { type: "string", multiple: true },
      "take-back": { type: "boolean", default: false },
    },
  }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseWorkerCaller(ctx.agents);
  const run = need(cli, "run");
  const worker = need(cli, "worker");
  const relayed = many(cli, "relay").map((t) => relayedAnswer(t));
  const own = many(cli, "message").map((t) => orchestratorMessage(t));
  if (relayed.length + own.length + many(cli, "note").length === 0) throw new AgentUsageError("give --relay TEXT (the user's words), --note WORKER:REPORT or --message TEXT (your own)");
  const approve = many(cli, "approve").map((item) => {
    const m = /^(\d+)(?::([1-9]\d*))?$/.exec(item);
    if (!m) throw new AgentUsageError(`--approve takes REPORT or REPORT:N (got "${item}")`);
    return { report: Number(m[1]), question: m[2] === undefined ? null : Number(m[2]) };
  });
  if (approve.length > 0 && relayed.length === 0) throw new AgentUsageError("--approve needs the user's words with --relay");

  const record = requireRecord(ctx.agents, run, worker);
  const notes = notesFor(ctx.agents, run, record.ticket, many(cli, "note")).map(({ from, note }) => relayedNote(from, note));
  const message = { relayed, approve, others: [...notes, ...own], takeBack: cli.values["take-back"] === true };
  for (const line of deliver(ctx, record, message, { tool: TOOL_NAME, dryRun: cli.common.dryRun, warn: console.error })) console.log(line);
  return 0;
});
