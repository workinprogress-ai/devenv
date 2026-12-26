#!/usr/bin/env node
// agent-stop.ts - End workers of a run
// Version: 1.0.0
// Description: Stops workers that the run's records name, marks them as ended,
//   and releases a ticket's place when its work is committed or given up.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { adapterFor } from "../lib/domain/agents/adapter.ts";
import { claimedBy, userTool } from "../lib/domain/agents/claims.ts";
import { listAllRecords, listRecords, normalizeTicket, releaseTicket, withAgentsLock, type WorkerRecord } from "../lib/domain/agents/records.ts";
import { readReportsAfter } from "../lib/domain/agents/reports.ts";
import { agentContext, AgentRefusal, AgentUsageError, EXIT_REFUSED, liveStateAfterReport, liveStateOf, markHandled, openAt, parsed, refuseWorkerCaller, requireRecord, runAgentTool, text, withClaim } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-stop";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN (--worker ID | --ticket TICKET | --all) [--release] [OPTIONS]

For: the orchestrating session. You can run it as well.

End workers for good: stop their background process and mark them as ended.
An ended worker takes no more messages. Only workers that the run's records
name are stopped; no other session is touched. A worker that is in the middle
of a turn, that the user has (also one that was handed over and has not reported
since), or that has a question dialog or permission prompt open, is left alone
without --force. One that has just reported gets up to a minute to end
its turn first.

A ticket holds a place (against the limit, and the repo for code changes)
until it is released:
    - a worker that writes documents only releases its ticket when it ends,
    - a worker that changes code keeps the repo after it ends, because the
      changes are still uncommitted. Pass --release when the ticket's work is
      committed and its PR is open, or when the user gives the work up.

Options:
    --run RUN                   The run
    --worker ID                 One worker
    --ticket TICKET             All workers of one ticket
    --all                       All workers of the run
    --release                   Also release the ticket's place, in every run
    --force                     Also end a worker that is in the middle of a turn (what
                                it is doing is cut off), that the user has, or that has
                                a question dialog or permission prompt open (it is lost).
                                Also end one that its CLI fails to stop, as long as the
                                CLI lists no process for it
${usageCommonFlags({ noDevenv: true })}

Exit Codes:
    0 done (also when the workers were ended already)
    1 a CLI could not stop a worker
    2 invalid arguments
    3 no such worker or ticket in the run, a worker was left alone (see --force),
      or a ticket was not released because a worker of another run is active
`);
  process.exit(0);
}

/** Looks again: only a listing that answers and shows no process counts. */
function withoutProcess(record: WorkerRecord): boolean {
  try {
    return !liveStateOf(record).hasProcess;
  } catch {
    return false;
  }
}

await runAgentTool(() => {
  const cli = parsed(() => toolCli({
    rejectEmptyValues: true,
    allowPositionals: false,
    name: TOOL_NAME,
    version: SCRIPT_VERSION,
    options: { run: { type: "string" }, worker: { type: "string" }, ticket: { type: "string" }, all: { type: "boolean", default: false }, release: { type: "boolean", default: false }, force: { type: "boolean", default: false } },
  }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseWorkerCaller(ctx.agents);
  const run = text(cli, "run");
  if (run === "") throw new AgentUsageError("--run is required");
  const worker = text(cli, "worker");
  const ticket = text(cli, "ticket") === "" ? "" : normalizeTicket(text(cli, "ticket"));
  const all = cli.values["all"] === true;
  if ([worker !== "", ticket !== "", all].filter(Boolean).length !== 1) throw new AgentUsageError("give exactly one of --worker, --ticket, --all");

  const records = listRecords(ctx.agents, run);
  let targets = records;
  try {
    if (worker !== "") targets = [requireRecord(ctx.agents, run, worker)];
  } catch (e) {
    throw new AgentRefusal(e instanceof Error ? e.message : String(e));
  }
  if (ticket !== "") {
    targets = records.filter((r) => r.ticket === ticket);
    if (targets.length === 0) throw new AgentRefusal(`run "${run}" has no worker for ticket ${ticket}`);
  }
  const release = cli.values["release"] === true;
  const force = cli.values["force"] === true;

  let failed = 0;
  let leftAlone = 0;
  const wouldEnd = new Set<string>();
  const leave = (record: WorkerRecord, why: string): void => {
    leftAlone += 1;
    console.error(`worker ${record.worker}: left alone, ${why}`);
  };
  const end = (record: WorkerRecord): void => {
    if (record.ended) return void console.log(`worker ${record.worker}: already ended`);
    const live = force ? liveStateOf(record) : liveStateAfterReport(ctx.agents, record);
    if (!force) {
      if (live.state === "with-user") return leave(record, `the user has it open ${openAt(record, live)} (--force ends it anyway)`);
      if (record.heldSince !== "") return leave(record, "it was given to the user, who does not have it open now; when they say they are done with it, use --force");
      if (live.state === "asking" || live.state === "permission") return leave(record, `a ${live.state === "asking" ? "question dialog" : "permission prompt"} is open and would be lost; --force ends it anyway`);
      if (live.state === "working") return leave(record, live.sessionId === "" ? "it is just being started; try again in a moment" : "it is in the middle of a turn; wait for its report, or --force cuts it off");
    }
    if (cli.common.dryRun) {
      wouldEnd.add(record.worker);
      console.log(`would end worker ${record.worker} (${record.ticket})`);
      return;
    }
    try {
      if (live.sessionId !== "") adapterFor(record.cli).stop(live.sessionId);
    } catch (e) {
      const why = errorMessage(e);
      if (!force || !withoutProcess(record)) throw new Error(`worker ${record.worker}: not stopped: ${why}`);
      console.error(`worker ${record.worker}: ${record.cli} could not stop it, and lists no process for it, so it is ended anyway: ${why}`);
    }
    withAgentsLock(ctx.agents, () =>
      markHandled(ctx.agents, record, (r) => {
        r.ended = true;
        r.heldSince = "";
        if (!r.changesCode) r.released = true;
      }),
    );
    const unread = readReportsAfter(ctx.agents, run, record.worker, Math.max(record.handledReports, record.shownReports)).length;
    if (unread > 0) console.log(`worker ${record.worker}: ${unread} report(s) nobody has read yet; agent-wait returns them`);
    console.log(`worker ${record.worker}: ended${record.changesCode && !release ? " (its ticket keeps the repo until --release)" : ""}`);
  };
  const userHas = (record: WorkerRecord): boolean => userTool(claimedBy(record) ?? "") !== null;
  for (const { worker: id } of targets) {
    try {
      // An earlier target can have taken a minute, so read the record again.
      const record = requireRecord(ctx.agents, run, id);
      // With --force the user's own session in a terminal does not protect a worker; a tool that is replacing its session does.
      if (cli.common.dryRun || record.ended || (force && userHas(record))) end(record);
      else withClaim(ctx.agents, record, TOOL_NAME, end);
    } catch (e) {
      if (e instanceof AgentRefusal) {
        leftAlone += 1;
        console.error(`worker ${id}: left alone, ${e.message}`);
      } else {
        failed += 1;
        console.error(errorMessage(e));
      }
    }
  }
  let notReleased = 0;
  if (release) {
    for (const t of new Set(targets.map((r) => r.ticket))) {
      const active = listAllRecords(ctx.agents).filter((r) => r.ticket === t && !r.ended && !(r.run === run && wouldEnd.has(r.worker)));
      if (active.length > 0) {
        notReleased += 1;
        console.error(`ticket ${t}: not released, worker ${active.map((r) => `${r.worker} (run ${r.run})`).join(", ")} is still active`);
      } else if (cli.common.dryRun) console.log(`would release ticket ${t}`);
      else console.log(`ticket ${t}: released (${withAgentsLock(ctx.agents, () => releaseTicket(ctx.agents, t))} record(s))`);
    }
  }
  return failed > 0 ? 1 : leftAlone + notReleased > 0 ? EXIT_REFUSED : 0;
});
