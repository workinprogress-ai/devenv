#!/usr/bin/env node
// agent-wait.ts - Wait until a worker of a run needs the orchestrator
// Version: 1.0.0
// Description: Returns the reports that were not handled yet; otherwise waits
//   until a report arrives or a worker stops, blocks or stalls without one.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { listRecords, updateRecord, withAgentsLock, type WorkerRecord } from "../lib/domain/agents/records.ts";
import { reportNumbers } from "../lib/domain/agents/reports.ts";
import { agentContext, AgentUsageError, liveStates, many, need, requireRecord, parsed, refuseWorkerCaller, runAgentTool, text, workerViews } from "../lib/domain/agents/tool-support.ts";
import { trackUserSessions } from "../lib/domain/agents/user-session.ts";
import { waitEvents } from "../lib/domain/agents/wait.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-wait";
const MAX_FAILED_LOOKS = 5;
/** Time between two questions to the CLI while no worker works or is with the user. A wait can last for hours. */
const IDLE_LOOK_MS = 60_000;

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN [OPTIONS]

For: the orchestrating session. You can run it as well.

Wait until a worker of the run needs the orchestrator, and print why as JSON:
    {run, events: [{worker, ticket, event, detail, open?, report?}], pending, note?}
"open" is there when the worker waits for the user: the command with which the
user opens it in a terminal. The worker keeps running. A question of the kind
"approve" or "approve-agenda" names the file the user is asked to approve; their
yes goes back with agent-send --approve.

Events:
    report     A report that was not handled yet (the report is included). One with the
               state "note" is for other tickets of the run: pass its notes on with
               agent-send --note, or agent-start --note
    no-report  The worker ended its turn, or lost its process, without a report
    blocked    A question dialog or permission prompt is open
    stalled    The worker counts as working, but its log stopped changing
    user-left  The user worked in the session and left it, without a report. It comes
               as soon as a tool saw them leave, or the process of their session is
               gone, else after two quiet minutes. When its last report still says
               where things stand, the event says so: there is nothing to ask the
               worker, but what was refused because the user had it open works now
    user-active  The user has written in the session since the worker's last question
               or handback, and the worker works again. Once per report. It does
               not say that the question is answered; the next report does
    answered   The user has answered or approved something in the control panel. "answer"
               has their words, or what they approved, and the report it belongs
               to. The worker has it already: do not send it again
    open-quiet The user has had the session open for ten minutes without anything
               happening in it. Once, until something happens there again

Reports that are already there are returned at once. Otherwise the tool looks
at the workers every few seconds, for as long as it takes: a worker is given
time while its log changes. It goes on for as long as the run has a worker that
has not ended, because the user can open any of them on their own; "pending" is
their number. It returns without events when none is left ("pending": 0). While
no worker works or is with the user, it looks for reports as often as before and
asks the CLI only once a minute.

An event is returned again by the next call until it is handled:
    --handled WORKER:N   reports up to number N of that worker are handled
    --handled WORKER     everything the last call returned for that worker, also
                         a condition without a report; a new condition, or the
                         same one after new activity, is returned again
agent-send, agent-open and agent-stop mark the reports that were returned as
handled themselves. A report nobody has been shown is never marked by that.

Options:
    --run RUN                   The run to watch
    --handled WORKER[:N]        Mark as handled first. Repeatable
    --interval SECONDS          Time between two looks (default: 5)
    --stall-minutes MINUTES     Log silence that counts as stalled (default: 20)
    --timeout SECONDS           Give up after this time (default: none)
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 events, nothing pending, or the timeout passed ("timed_out": true)
    1 a worker record cannot be read, or the CLI cannot be asked for several looks in a row
    2 invalid arguments
    3 called from inside a worker

Examples:
    ${TOOL_NAME} --run sprint-12
    ${TOOL_NAME} --run sprint-12 --handled plan-app-41:2 --handled groom-app-40
`);
  process.exit(0);
}

function seconds(value: string, name: string, fallback: number): number {
  if (value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new AgentUsageError(`--${name} must be a number above 0`);
  return n;
}

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

await runAgentTool(() => {
  const cli = parsed(() => toolCli({
    rejectEmptyValues: true,
    allowPositionals: false,
    name: TOOL_NAME,
    version: SCRIPT_VERSION,
    noDryRun: true,
    options: {
      run: { type: "string" },
      handled: { type: "string", multiple: true },
      interval: { type: "string" },
      "stall-minutes": { type: "string" },
      timeout: { type: "string" },
    },
  }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseWorkerCaller(ctx.agents);
  const run = need(cli, "run");
  const intervalMs = seconds(text(cli, "interval"), "interval", 5) * 1000;
  const stallMs = seconds(text(cli, "stall-minutes"), "stall-minutes", 20) * 60_000;
  const timeoutMs = text(cli, "timeout") === "" ? null : seconds(text(cli, "timeout"), "timeout", 0) * 1000;

  for (const item of many(cli, "handled")) {
    const m = /^([^:]+)(?::(\d+))?$/.exec(item);
    if (!m) throw new AgentUsageError(`--handled takes WORKER or WORKER:N (got "${item}")`);
    const worker = m[1]!;
    requireRecord(ctx.agents, run, worker);
    withAgentsLock(ctx.agents, () =>
      updateRecord(ctx.agents, run, worker, (r) => {
        const newest = reportNumbers(ctx.agents, run, worker).at(-1) ?? 0;
        r.handledReports = Math.max(r.handledReports, m[2] === undefined ? r.shownReports : Math.min(Number(m[2]), newest));
        if (m[2] === undefined) Object.assign(r, { handledSilence: r.shownSilence, handledActive: r.shownActive, handledAnswers: r.shownAnswers });
      }),
    );
  }

  const started = Date.now();
  let seenQuiet = new Set<string>();
  let failedLooks = 0;
  // What the run folder says; a change there is a reason to look at once.
  const folder = (records: WorkerRecord[]): string => JSON.stringify(records.map((r) => [r, reportNumbers(ctx.agents, run, r.worker).at(-1) ?? 0]));
  for (;;) {
    const records = listRecords(ctx.agents, run);
    const seen = folder(records);
    const live = liveStates(records.filter((r) => !r.ended));
    const views = workerViews(ctx.agents, trackUserSessions(ctx.agents, records, live), undefined, live);
    const unknown = views.find((v) => v.live.state === "unknown");
    failedLooks = unknown === undefined ? 0 : failedLooks + 1;
    const verdict = waitEvents(views, Date.now(), stallMs, seenQuiet);
    if (unknown !== undefined && verdict.events.length === 0 && failedLooks >= MAX_FAILED_LOOKS) {
      throw new Error(`cannot ask ${unknown.record.cli} for the state of the workers: ${unknown.live.detail}`);
    }
    if (verdict.events.length > 0 || verdict.pending === 0) {
      withAgentsLock(ctx.agents, () => {
        for (const s of verdict.shown) {
          updateRecord(ctx.agents, run, s.worker, (r) => {
            r.shownReports = Math.max(r.shownReports, s.report);
            r.shownSilence = s.silence;
            r.shownActive = s.active || r.shownActive;
            r.shownAnswers = s.answers > 0 ? String(s.answers) : r.shownAnswers;
          });
        }
      });
      const note = verdict.events.length > 0 ? undefined : records.length === 0 ? `run "${run}" has no workers` : "every worker of this run has ended";
      console.log(JSON.stringify({ run, events: verdict.events, pending: verdict.pending, ...(note === undefined ? {} : { note }) }, null, 2));
      return 0;
    }
    if (timeoutMs !== null && Date.now() - started >= timeoutMs) {
      console.log(JSON.stringify({ run, events: [], pending: verdict.pending, timed_out: true }, null, 2));
      return 0;
    }
    seenQuiet = new Set(verdict.unconfirmed);
    const nextLook = Date.now() + (verdict.watch ? intervalMs : Math.max(intervalMs, IDLE_LOOK_MS));
    do sleep(intervalMs);
    while (Date.now() < nextLook && (timeoutMs === null || Date.now() - started < timeoutMs) && folder(listRecords(ctx.agents, run)) === seen);
  }
});
