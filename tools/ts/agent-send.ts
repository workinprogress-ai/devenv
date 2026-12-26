#!/usr/bin/env node
// agent-send.ts - Give a worker its next message
// Version: 1.0.0
// Description: Continues a worker's session with a message that says who is
//   speaking: the orchestrator, or the user through the orchestrator.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { existsSync, readFileSync } from "node:fs";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { adapterFor, AgentCliError } from "../lib/domain/agents/adapter.ts";
import { requestFingerprint } from "../lib/domain/agents/approval.ts";
import { orchestratorMessage, relayedAnswer, relayedApproval, relayedNote } from "../lib/domain/agents/brief.ts";
import { updateRecord, withAgentsLock, type WorkerRecord } from "../lib/domain/agents/records.ts";
import { formatQuestion, isApproval, reportNumbers, type ReportQuestion } from "../lib/domain/agents/reports.ts";
import { agentContext, changeModel, AgentRefusal, AgentUsageError, liveStateAfterReport, many, markHandled, need, notesFor, openReports, parsed, refuseWorkerCaller, requireRecord, runAgentTool, stopIfEnded, withClaim } from "../lib/domain/agents/tool-support.ts";
import { workerEnv } from "../lib/domain/agents/worker-env.ts";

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
    ${TOOL_NAME} --run sprint-12 --worker plan-41 --relay "Keep the old endpoint name."
    ${TOOL_NAME} --run sprint-12 --worker plan-41 --relay "Looks good, approved." --approve 3
    ${TOOL_NAME} --run sprint-12 --worker groom-40 --message "Write your open question as text and report it."
`);
  process.exit(0);
}

/** The approval part of the message, after checking that each request is open, was shown, and still stands for the same thing. */
function approvals(agents: string, record: WorkerRecord, wanted: { report: number; question: number | null }[]): string[] {
  const open = openReports(agents, record);
  const byReport = new Map<number, Set<ReportQuestion>>();
  for (const { report: number, question } of wanted) {
    const report = open.find((r) => r.number === number);
    if (report === undefined) throw new AgentRefusal(`report ${number} of worker ${record.worker} is not waiting for an answer (open: ${open.map((r) => r.number).join(", ") || "none"})`);
    if (number > Math.max(record.shownReports, record.handledReports)) throw new AgentRefusal(`agent-wait has not returned report ${number} yet, so the user cannot have seen it`);
    const requests = question === null ? report.questions.filter(isApproval) : report.questions.slice(question - 1, question);
    if (requests.length === 0 || !requests.every(isApproval)) throw new AgentRefusal(`report ${number} has no request for approval${question === null ? "" : ` as question ${question}`}`);
    byReport.set(number, new Set([...(byReport.get(number) ?? []), ...requests]));
  }
  return [...byReport].map(([number, requests]) => {
    for (const q of requests) {
      const now = existsSync(q.file!) ? requestFingerprint(q.kind as "approve" | "approve-agenda", q.text, readFileSync(q.file!, "utf8")) : null;
      if (now === null || !now.ok || now.fingerprint !== q.fingerprint) {
        throw new AgentRefusal(`${q.file} is not what worker ${record.worker} asked about in report ${number} any more; have the worker look at it and ask again`);
      }
    }
    return relayedApproval(number, [...requests].map(formatQuestion));
  });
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
  const relayed = many(cli, "relay").map(relayedAnswer);
  const own = many(cli, "message").map(orchestratorMessage);
  if (relayed.length + own.length + many(cli, "note").length === 0) throw new AgentUsageError("give --relay TEXT (the user's words), --note WORKER:REPORT or --message TEXT (your own)");
  const approve = many(cli, "approve").map((item) => {
    const m = /^(\d+)(?::([1-9]\d*))?$/.exec(item);
    if (!m) throw new AgentUsageError(`--approve takes REPORT or REPORT:N (got "${item}")`);
    return { report: Number(m[1]), question: m[2] === undefined ? null : Number(m[2]) };
  });
  if (approve.length > 0 && relayed.length === 0) throw new AgentUsageError("--approve needs the user's words with --relay");

  const record = requireRecord(ctx.agents, run, worker);
  if (record.ended) throw new AgentRefusal(`worker ${worker} was ended with agent-stop; it takes no more messages`);
  const notes = notesFor(ctx.agents, run, record.ticket, many(cli, "note")).map(({ from, note }) => relayedNote(from, note));
  const deliver = (record: WorkerRecord): number => {
    const live = liveStateAfterReport(ctx.agents, record);
    if (live.state === "working") throw new AgentRefusal(`worker ${worker} is working (${live.detail}); wait for its report, or stop it first`);
    if (live.state === "with-user") throw new AgentRefusal(`worker ${worker} is open in a session of the user; a message now would start a copy of it`);
    if (live.state === "missing") throw new AgentRefusal(`${record.cli} does not know the session of worker ${worker} (${live.detail})`);
    if (record.heldSince !== "" && cli.values["take-back"] !== true) {
      throw new AgentRefusal(`worker ${worker} was handed to the user at ${record.heldSince}; send with --take-back once the user says they are done`);
    }
    const message = [...relayed, ...approvals(ctx.agents, record, approve), ...notes, ...own].join("\n\n");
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
    // A model chosen while the worker was busy goes with this message. If that fails, the
    // message goes out on the old model, and the choice stays for the next one.
    const withNextModel = (): boolean => {
      if (record.nextModel === "") return false;
      try {
        changeModel(ctx, record, live.sessionId, record.nextModel, record.nextEffort || record.effort, message);
        console.log(`worker ${worker} now uses ${record.nextModel}`);
        return true;
      } catch (e) {
        // Only when no other session can have the message; a second one would do the work twice.
        if (!(e instanceof AgentCliError) || e.leftover !== "none") throw e;
        console.error(`worker ${worker} keeps its model for now, changing to ${record.nextModel} failed: ${errorMessage(e)}`);
        return false;
      }
    };
    try {
      if (!withNextModel()) adapterFor(record.cli).send(live.sessionId, record.repo, message, env.launchEnv);
    } catch (e) {
      // Cut off in the middle, the message may have arrived; then the new turn stands.
      if (e instanceof AgentCliError && e.leftover === "unclear") {
        console.error("The message may or may not have arrived. Look at the worker before you send it again.");
        throw e;
      }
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
    stopIfEnded(ctx.agents, record, requireRecord(ctx.agents, run, worker).sessionId || live.sessionId);
    console.log(`sent to worker ${worker}${live.state === "asking" || live.state === "permission" ? " (an open dialog in the worker was closed by this)" : ""}`);
    return 0;
  };
  return cli.common.dryRun ? deliver(record) : withClaim(ctx.agents, record, TOOL_NAME, deliver);
});
