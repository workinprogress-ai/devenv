#!/usr/bin/env node
// agent-list.ts - The workers of a run and their state
// Version: 1.0.0
// Description: Lists worker records with the live state their CLI reports.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { adapterFor } from "../lib/domain/agents/adapter.ts";
import { listAllRecords, listRecords, listRuns } from "../lib/domain/agents/records.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { readReport, reportNumbers, type Report } from "../lib/domain/agents/reports.ts";
import { agentContext, duration, openReports, parsed, runAgentTool, text, workerViews } from "../lib/domain/agents/tool-support.ts";
import type { WorkerView } from "../lib/domain/agents/wait.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-list";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} [--run RUN] [OPTIONS]

List the workers of a run, or of every run, with their state.

The state combines the worker's record with what its CLI reports now:
    working, asking (question dialog open), permission (waits for a permission
    decision), with-user (the user has the session open), idle (turn over),
    stopped (no process, can be continued), missing (the CLI does not know the
    session), ended (stopped for good by agent-stop).
The CLI's state is a hint. What a worker has to say is in its reports; the
REPORTS column shows new/total, and agent-wait returns the new ones. An "open
report" is a question or handback the worker still waits on, whether it was
shown before or not; a worker that is done but not ended is noted as well. A
report that cannot be read is noted and otherwise left out.

Options:
    --run RUN                   Only this run (default: all runs)
    --json                      Print as JSON
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 success (also when there are no workers)
    1 a worker record cannot be read
    2 invalid arguments
`);
  process.exit(0);
}

function notes(v: WorkerView, open: number[], last: string, currentVersion: (cli: string) => string, now: number): string[] {
  const out: string[] = [];
  if (open.length > 0) out.push(`open report ${open.join(", ")}`);
  const r = v.record;
  if (!r.ended && last === "done" && v.lastReport > r.reportsAtSend) out.push(`reported done (report ${v.lastReport}), not ended yet`);
  if (r.heldSince !== "") out.push(`held by the user for ${duration(now - Date.parse(r.heldSince))}`);
  else if (!r.ended && v.live.state === "with-user") out.push("open in a session of the user");
  if (r.ended) out.push(r.released ? "ticket released" : "ticket still holds its place");
  if (!r.ended) {
    const version = currentVersion(r.cli);
    if (version !== "" && version !== r.cliVersion) out.push(`${r.cli} is now ${version}, started with ${r.cliVersion}`);
  }
  return out;
}

runAgentTool(() => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, allowPositionals: false, name: TOOL_NAME, version: SCRIPT_VERSION, noDryRun: true, options: { run: { type: "string" }, json: { type: "boolean", default: false } } }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  const run = text(cli, "run");
  const records = run === "" ? listAllRecords(ctx.agents) : listRecords(ctx.agents, run);
  // One damaged report must not hide the other workers: leave it out and say so.
  const damaged = new Map<string, Map<number, string>>();
  const read = (agents: string, of: string, worker: string, after: number): Report[] =>
    reportNumbers(agents, of, worker)
      .filter((n) => n > after)
      .flatMap((n) => {
        try {
          return [readReport(agents, of, worker, n)];
        } catch (e) {
          const key = `${of}/${worker}`;
          damaged.set(key, (damaged.get(key) ?? new Map<number, string>()).set(n, `report ${n} cannot be read: ${errorMessage(e)}`));
          return [];
        }
      });
  const views = workerViews(ctx.agents, records, read);

  const versions = new Map<string, string>();
  const currentVersion = (name: string): string => {
    if (!versions.has(name)) {
      try {
        versions.set(name, adapterFor(name).version());
      } catch {
        versions.set(name, "");
      }
    }
    return versions.get(name)!;
  };
  const now = Date.now();
  const rows = views.map((v) => ({ v, open: openReports(ctx.agents, v.record, read), last: read(ctx.agents, v.record.run, v.record.worker, v.lastReport - 1)[0]?.state ?? "" })).map(({ v, open, last }) => ({
    run: v.record.run,
    worker: v.record.worker,
    ticket: v.record.ticket,
    skill: v.record.skill,
    kind: `${v.record.attended ? "attended" : "unattended"}, ${v.record.changesCode ? "code" : "documents"}`,
    state: v.record.ended ? "ended" : v.live.state,
    detail: v.record.ended ? "" : v.live.detail,
    reports_new: v.unhandled.length,
    reports_total: v.lastReport,
    reports_open: open,
    last_report_state: last,
    held_since: v.record.heldSince,
    released: v.record.released,
    session_id: v.record.sessionId,
    name: v.record.name,
    notes: [...notes(v, open, last, currentVersion, now), ...(damaged.get(`${v.record.run}/${v.record.worker}`)?.values() ?? [])],
  }));

  if (cli.values["json"] === true) {
    console.log(JSON.stringify({ runs: run === "" ? listRuns(ctx.agents) : [run], workers: rows }, null, 2));
    return 0;
  }
  if (rows.length === 0) {
    console.log(run === "" ? "no workers" : `run "${run}" has no workers`);
    return 0;
  }
  const table = [["RUN", "WORKER", "TICKET", "SKILL", "KIND", "STATE", "REPORTS", "NOTES"], ...rows.map((r) => [r.run, r.worker, r.ticket, r.skill, r.kind, r.state, `${r.reports_new}/${r.reports_total}`, r.notes.join("; ")])];
  const widths = table[0]!.map((_, c) => Math.max(...table.map((row) => row[c]!.length)));
  for (const row of table) console.log(row.map((cell, c) => (c === row.length - 1 ? cell : cell.padEnd(widths[c]!))).join("  ").trimEnd());
  return 0;
});
