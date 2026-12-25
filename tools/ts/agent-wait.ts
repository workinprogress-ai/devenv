#!/usr/bin/env node
// agent-wait.ts - Wait until a worker of a run needs the orchestrator
// Version: 1.0.0
// Description: Returns the reports that were not handled yet; otherwise waits
//   until a report arrives or a worker stops, blocks or stalls without one.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { listRecords, updateRecord, withAgentsLock } from "../lib/domain/agents/records.ts";
import { reportNumbers } from "../lib/domain/agents/reports.ts";
import { agentContext, AgentUsageError, many, need, requireRecord, parsed, refuseWorkerCaller, runAgentTool, text, workerViews } from "../lib/domain/agents/tool-support.ts";
import { waitEvents } from "../lib/domain/agents/wait.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-wait";
const MAX_FAILED_LOOKS = 5;

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN [OPTIONS]

Wait until a worker of the run needs the orchestrator, and print why as JSON:
    {run, events: [{worker, ticket, event, detail, report?}], pending, note?}

Events:
    report     A report that was not handled yet (the report is included)
    no-report  The worker ended its turn, or lost its process, without a report
    blocked    A question dialog or permission prompt is open
    stalled    The worker counts as working, but its log stopped changing
    user-left  The user worked in the session and closed it, without a report

Reports that are already there are returned at once. Otherwise the tool looks
at the workers every few seconds, for as long as it takes: a worker is given
time while its log changes. It returns without events when no worker of the
run is working or with the user ("pending": 0).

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
    ${TOOL_NAME} --run sprint-12 --handled plan-41:2 --handled groom-40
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

runAgentTool(() => {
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
        if (m[2] === undefined) r.handledSilence = r.shownSilence;
      }),
    );
  }

  const started = Date.now();
  let seenQuiet = new Set<string>();
  let failedLooks = 0;
  for (;;) {
    const records = listRecords(ctx.agents, run);
    const views = workerViews(ctx.agents, records);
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
          });
        }
      });
      const note = verdict.events.length > 0 ? undefined : records.length === 0 ? `run "${run}" has no workers` : "no worker of this run is working or with the user";
      console.log(JSON.stringify({ run, events: verdict.events, pending: verdict.pending, ...(note === undefined ? {} : { note }) }, null, 2));
      return 0;
    }
    if (timeoutMs !== null && Date.now() - started >= timeoutMs) {
      console.log(JSON.stringify({ run, events: [], pending: verdict.pending, timed_out: true }, null, 2));
      return 0;
    }
    seenQuiet = new Set(verdict.unconfirmed);
    sleep(intervalMs);
  }
});
