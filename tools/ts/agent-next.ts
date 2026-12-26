#!/usr/bin/env node
// agent-next.ts - Go through the workers that wait for the user
// Version: 1.0.0
// Description: Opens the worker that has waited longest for the user in this
//   terminal, and the next one when the user leaves it.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { adapterFor } from "../lib/domain/agents/adapter.ts";
import { releaseClaim, takeClaim } from "../lib/domain/agents/claims.ts";
import { waitingQueue, workerRows, type WorkerRow } from "../lib/domain/agents/overview.ts";
import { listAllRecords, listRecords, updateRecord, withAgentsLock, type WorkerRecord } from "../lib/domain/agents/records.ts";
import { agentContext, AgentRefusal, AgentUsageError, duration, EXIT_REFUSED, handOver, liveStateOf, openVscodeWindow, parsed, refuseAgentCaller, requireRecord, runAgentTool, text, vscodeSteps, withClaim } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-next";
const PREVIEW_MS = 3000;
const LOOK_MS = 5000;

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} [--run RUN] [--worker ID] [--vscode [--stay]]

For: you, in a terminal. An agent cannot run it.

Go through the workers that need you.

Without --vscode, it opens the session of the worker that has waited longest, in
this terminal and without stopping it. A worker waits for you when it has an open question or a
handback, or when a question dialog or permission prompt is open in it. When you
leave the session, the next worker is shown for ${PREVIEW_MS / 1000} seconds and then opened:
    Enter    open it now
    s        skip it
    q        quit
A worker that you leave without an answer, or skip, goes to the back of the
queue, and is not opened again without asking. When nobody waits, the tool waits
for the next one.

Several terminals can run it at the same time; each gets another worker. While
you have a worker open, the orchestrating session sends it nothing.

With --vscode, it hands over the worker that has waited longest and ends: it stops
the worker, opens a VS Code window on its repo, and says which session to open
there. The orchestrating session sends that worker nothing until it reports.

Options:
    --run RUN                   Only this run (default: all runs)
    --worker ID                 Open this worker, whether it waits or not, and end.
                                Needs --run
    --vscode                    Work with the worker in VS Code, not in this terminal
    --stay                      With --vscode: keep running. Shows who waits and who is open
                                in VS Code. Enter hands over the next one, a number brings
                                the window of an open one to the front, q quits
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 you quit, or left the worker given with --worker
    1 the CLI could not open the worker
    2 invalid arguments
    3 called by an agent or without a terminal, or the worker cannot be opened
`);
  process.exit(0);
}

/** One key, or null when none came in time. */
function key(ms: number): Promise<string | null> {
  const input = process.stdin;
  return new Promise((resolve) => {
    const done = (pressed: string | null): void => {
      clearTimeout(timer);
      input.off("data", onData);
      input.off("end", onEnd);
      input.setRawMode(false);
      // Nothing may read here while the CLI has the terminal.
      input.pause();
      resolve(pressed);
    };
    const onData = (data: Buffer): void => done(data.toString("utf8"));
    const onEnd = (): void => done("q");
    const timer = setTimeout(() => done(null), ms);
    input.setRawMode(true);
    input.once("data", onData);
    input.once("end", onEnd);
    input.resume();
  });
}
const quits = (k: string | null): boolean => k !== null && /^[q\x03\x04]/.test(k);
const enter = (k: string | null): boolean => k !== null && /^[\r\n]/.test(k);

/** Replace the line the cursor is on. */
const status = (line: string): void => {
  const width = Math.max(20, (process.stdout.columns || 80) - 1);
  process.stdout.write(`\r\x1b[K${line.length > width ? `${line.slice(0, width - 1)}…` : line}`);
};

await runAgentTool(async () => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, allowPositionals: false, name: TOOL_NAME, version: SCRIPT_VERSION, noDryRun: true, options: { run: { type: "string" }, worker: { type: "string" }, vscode: { type: "boolean", default: false }, stay: { type: "boolean", default: false } } }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  refuseAgentCaller(ctx.agents, "show the user the command instead");
  const run = text(cli, "run");
  const only = text(cli, "worker");
  const vscode = cli.values["vscode"] === true;
  const stay = cli.values["stay"] === true;
  if (only !== "" && run === "") throw new AgentUsageError("--worker needs --run");
  if (stay && !vscode) throw new AgentUsageError("--stay needs --vscode; in the terminal the next worker is opened anyway");
  if (stay && only !== "") throw new AgentUsageError("--stay goes through all workers that wait; leave out --worker");

  /** Open the worker until the user leaves it. The claim keeps every other tool away from it. */
  const open = (record: WorkerRecord): void => {
    const claimed = takeClaim(ctx.agents, record, TOOL_NAME);
    if (typeof claimed === "string") throw new AgentRefusal(claimed === TOOL_NAME ? `worker ${record.worker} is open in another terminal` : `${claimed} is changing worker ${record.worker} right now; try again in a moment`);
    try {
      if (claimed.ended) throw new AgentRefusal(`worker ${record.worker} was ended with agent-stop`);
      const live = liveStateOf(claimed);
      if (live.state === "with-user") throw new AgentRefusal(`worker ${record.worker} is open in another session already`);
      if (live.sessionId === "" || live.state === "missing") throw new AgentRefusal(`${record.cli} does not know the session of worker ${record.worker} (${live.detail})`);
      const adapter = adapterFor(record.cli);
      console.log(`${record.worker} (${record.ticket}, /${record.skill}). ${adapter.leaveHint}`);
      const code = adapter.attach(live.sessionId, record.repo);
      withAgentsLock(ctx.agents, () =>
        updateRecord(ctx.agents, record.run, record.worker, (r) => {
          r.leftAt = new Date().toISOString();
        }),
      );
      if (code !== 0) throw new Error(`the CLI ended with exit code ${code} for worker ${record.worker}`);
    } finally {
      releaseClaim(ctx.agents, record);
    }
  };

  /** Stop the worker and send the user to VS Code. */
  const openInVscode = (record: WorkerRecord): void => {
    if (record.ended) throw new AgentRefusal(`worker ${record.worker} was ended with agent-stop`);
    withClaim(ctx.agents, record, TOOL_NAME, (claimed) => {
      const { sessionId } = handOver(ctx.agents, claimed);
      console.log(`${record.worker} (${record.ticket}, /${record.skill}):`);
      for (const step of vscodeSteps(claimed, sessionId, openVscodeWindow(record.repo))) console.log(`  ${step}`);
    });
  };

  if (only !== "") {
    (vscode ? openInVscode : open)(requireRecord(ctx.agents, run, only));
    return 0;
  }

  const id = (r: WorkerRow): string => `${r.run}/${r.worker}`;
  const skipped = new Map<string, number>();
  if (vscode) {
    let shown = "";
    for (;;) {
      const records = (run === "" ? listAllRecords(ctx.agents) : listRecords(ctx.agents, run)).filter((r) => !r.ended);
      const recordOf = (row: WorkerRow): WorkerRecord => records.find((r) => r.run === row.run && r.worker === row.worker)!;
      const rows = workerRows(ctx.agents, records, Date.now());
      const queue = waitingQueue(rows, (row) => skipped.get(id(row)) ?? 0).map((q) => q.row);
      const opened = rows.filter((r) => r.waiting === null && (r.held_since !== "" || r.state === "with-user"));
      const next = queue[0];
      if (!stay) {
        for (const row of queue) {
          try {
            openInVscode(recordOf(row));
            return 0;
          } catch (e) {
            // One with an open dialog cannot be handed over; the next one can.
            console.error(errorMessage(e));
          }
        }
        console.log(queue.length === 0 ? "Nobody needs you." : "None of the workers that wait can be opened in VS Code.");
        return queue.length === 0 ? 0 : EXIT_REFUSED;
      }
      const lines = [
        ...(queue.length === 0 ? ["Nobody waits."] : ["Waiting:", ...queue.map((r) => `     ${r.worker} (${r.ticket}), ${r.waiting!.why}`)]),
        ...(opened.length === 0 ? [] : ["Open:", ...opened.map((r, i) => `  ${i + 1}  ${r.worker} (${r.ticket})${r.asks_again ? "  <- needs you again" : r.state === "with-user" ? "" : "  no tab open"}`)]),
        `${next === undefined ? "" : `Enter opens ${next.worker}, `}${opened.length === 0 ? "" : "a number shows that window, "}q quits.`,
      ].join("\n");
      // Print only what is new, so that the steps of the last hand-over stay readable.
      if (lines !== shown) console.log(`\n${lines}`);
      shown = lines;
      const pressed = await key(LOOK_MS);
      if (pressed === null) continue;
      if (quits(pressed)) return 0;
      const chosen = opened[Number(pressed) - 1];
      if (chosen !== undefined && !openVscodeWindow(recordOf(chosen).repo)) console.log(`Open its window in a terminal of VS Code: code ${recordOf(chosen).repo}`);
      if (!enter(pressed) || next === undefined) continue;
      console.log("");
      try {
        openInVscode(recordOf(next));
      } catch (e) {
        console.error(errorMessage(e));
        skipped.set(id(next), Date.now());
      }
    }
  }
  for (;;) {
    const records = (run === "" ? listAllRecords(ctx.agents) : listRecords(ctx.agents, run)).filter((r) => !r.ended);
    const recordOf = (row: WorkerRow): WorkerRecord => records.find((r) => r.run === row.run && r.worker === row.worker)!;
    const rows = workerRows(ctx.agents, records, Date.now());
    const queue = waitingQueue(rows, (row) => Math.max(Date.parse(recordOf(row).leftAt) || 0, skipped.get(id(row)) ?? 0));
    const first = queue[0];
    if (first === undefined) {
      status(`Nobody needs you. ${records.length} worker${records.length === 1 ? "" : "s"} on record. Waiting for the next one; q quits.`);
      if (quits(await key(LOOK_MS))) break;
      continue;
    }
    const { row, seen } = first;
    let pressed: string | null;
    if (seen) {
      // Opening it again by itself would trap the user in a worker they do not want to answer now.
      status(`${queue.length} left without an answer: ${queue.map((q) => q.row.worker).join(", ")}. Enter opens ${row.worker} again, q quits.`);
      pressed = await key(LOOK_MS);
      if (pressed === null) continue;
    } else {
      status(`Next: ${row.worker} (${row.ticket}), ${row.waiting!.why}, waiting ${duration(Date.now() - Date.parse(row.waiting!.since))}. Enter opens it now, s skips, q quits.`);
      pressed = await key(PREVIEW_MS);
    }
    if (quits(pressed)) break;
    if (pressed !== null && /^s/i.test(pressed)) {
      skipped.set(id(row), Date.now());
      continue;
    }
    if (pressed !== null && !enter(pressed)) continue;
    console.log("");
    try {
      open(recordOf(row));
    } catch (e) {
      // Another terminal can have taken it in the meantime. Say why, and go on with the others.
      console.error(e instanceof Error ? e.message : String(e));
      skipped.set(id(row), Date.now());
    }
  }
  console.log("");
  return 0;
});
