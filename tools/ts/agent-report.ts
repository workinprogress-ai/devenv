#!/usr/bin/env node
// agent-report.ts - A worker's report to its orchestrator
// Version: 1.0.0
// Description: Checks a report against the worker contract and writes it into
//   the run folder, where agent-wait finds it.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { requestFingerprint } from "../lib/domain/agents/approval.ts";
import { listRecords, normalizeTicket, updateRecord, withAgentsLock } from "../lib/domain/agents/records.ts";
import { parseNote, parseQuestion, REPORT_STATES, validateReport, writeReport, type ReportInput, type ReportNote, type ReportQuestion, type ReportState } from "../lib/domain/agents/reports.ts";
import { agentContext, AgentRefusal, AgentUsageError, many, need, requireRecord, parsed, runAgentTool, text } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-report";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --state STATE [OPTIONS]

For: a worker.

Write a worker's report for its orchestrator. A worker calls this before it
ends a turn in which it needs something, hands back, or is finished.

States:
    question      The worker cannot go on without an answer (needs --question)
    handback      The worker is ready for the user, or at a planned stop; only the
                  user's words let it go on
    user-present  The user is now working in this session
    done          The commission is finished (needs --result, no questions)
    note          Something for another ticket (needs --note, and nothing else). It
                  says nothing about this worker's own work: go on after it

Options:
    --state STATE               One of: ${REPORT_STATES.join(", ")}
    --question TEXT             "quick: <question>" (a short answer settles it and can
                                be passed on) or "discuss: <topic>" (the user should
                                open this session). Repeatable. To ask for an approval:
                                "approve: WHAT | FILE", for the file as it is now, or
                                "approve-agenda: AGENDA LINE | PLAN FILE", with the full
                                agenda table in --result
    --decision TEXT             A decision the worker made on its own. Repeatable
    --result TEXT               What was produced
    --where PLACE               Where a result or a draft is. Repeatable: an existing
                                file or folder, a URL, or a ticket (owner/repo#N). A
                                commit or a branch goes into --result
    --not-checked TEXT          What was not verified. Repeatable
    --note TEXT                 With --state note. "user: TICKET | THE USER'S WORDS |
                                EFFECT" passes on what the user said about another
                                ticket, "finding: TICKET | WHAT | EFFECT" what the
                                worker found out. Repeatable
    --run RUN                   The run (default: DEVENV_AGENT_RUN)
    --worker ID                 The worker (default: DEVENV_AGENT_WORKER)
    --ticket TICKET             Instead of --worker: the run's current worker for this
                                ticket. For a session the user opened themselves
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 report written
    1 the run folder could not be written
    2 invalid arguments, or a report that does not fit its state
    3 no such worker in the run

Examples:
    ${TOOL_NAME} --state question --question "quick: keep the old endpoint name?"
    ${TOOL_NAME} --state done --result "Plan written and published." --where .local-artifacts/Plan-issue-41-001.md
`);
  process.exit(0);
}

/** The absolute path of something that exists, named from the current folder or the worker's repo. */
function existing(path: string, repo: string, option: string): string {
  const found = [resolve(path), resolve(repo, path)].find((p) => existsSync(p));
  if (found === undefined) throw new AgentUsageError(`${option} names ${path}, which does not exist; save the file first`);
  return found;
}

await runAgentTool(() => {
  const cli = parsed(() => toolCli({
    rejectEmptyValues: true,
    allowPositionals: false,
    name: TOOL_NAME,
    version: SCRIPT_VERSION,
    noDryRun: true,
    options: {
      state: { type: "string" },
      question: { type: "string", multiple: true },
      decision: { type: "string", multiple: true },
      result: { type: "string" },
      where: { type: "string", multiple: true },
      "not-checked": { type: "string", multiple: true },
      note: { type: "string", multiple: true },
      run: { type: "string" },
      worker: { type: "string" },
      ticket: { type: "string" },
    },
  }));
  if (cli.common.help) showUsage();

  const state = need(cli, "state");
  const questions: ReportQuestion[] = [];
  for (const raw of many(cli, "question")) {
    const q = parseQuestion(raw);
    if (typeof q === "string") throw new AgentUsageError(q);
    questions.push(q);
  }
  const notes = many(cli, "note").map((raw): ReportNote => {
    const n = parseNote(raw);
    if (typeof n === "string") throw new AgentUsageError(n);
    try {
      return { ...n, ticket: normalizeTicket(n.ticket) };
    } catch (e) {
      throw new AgentUsageError(e instanceof Error ? e.message : String(e));
    }
  });
  const input: ReportInput = {
    state: state as ReportState,
    questions,
    decisions: many(cli, "decision"),
    result: text(cli, "result"),
    where: many(cli, "where"),
    notChecked: many(cli, "not-checked"),
    notes,
  };
  const problems = validateReport(input);
  if (problems.length > 0) throw new AgentUsageError(problems.join("; "));

  const ctx = agentContext(import.meta.url);
  const run = text(cli, "run") || (process.env["DEVENV_AGENT_RUN"] ?? "");
  if (run === "") throw new AgentUsageError("no run: this session has no DEVENV_AGENT_RUN, so pass --run and --ticket");
  let worker = text(cli, "worker");
  const ticket = text(cli, "ticket") === "" ? "" : normalizeTicket(text(cli, "ticket"));
  if (worker === "" && ticket !== "") {
    const current = listRecords(ctx.agents, run)
      .filter((r) => r.ticket === ticket && !r.ended)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .at(-1);
    if (current === undefined) throw new AgentRefusal(`run "${run}" has no active worker for ticket ${ticket}`);
    worker = current.worker;
  }
  if (worker === "") worker = process.env["DEVENV_AGENT_WORKER"] ?? "";
  if (worker === "") throw new AgentUsageError("no worker: this session has no DEVENV_AGENT_WORKER, so pass --worker or --ticket");
  let repo: string;
  let own: string;
  try {
    ({ repo, ticket: own } = requireRecord(ctx.agents, run, worker));
  } catch (e) {
    throw new AgentRefusal(e instanceof Error ? e.message : String(e));
  }
  if (notes.some((n) => n.ticket === own)) throw new AgentUsageError(`a note is for another ticket; ${own} is this worker's own`);
  input.where = input.where.map((w) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(w) || /^([\w.-]+\/[\w.-]+)?#\d+$/.test(w) ? w : existing(w, repo, "--where")));
  for (const q of questions) {
    if (q.kind !== "approve" && q.kind !== "approve-agenda") continue;
    q.file = existing(q.file!, repo, `"${q.kind}"`);
    if (!statSync(q.file).isFile()) throw new AgentUsageError(`"${q.kind}" names ${q.file}, which is not a file`);
    const asked = requestFingerprint(q.kind, q.text, readFileSync(q.file, "utf8"));
    if (!asked.ok) throw new AgentUsageError(`the agenda does not fit the plan: ${asked.errors.join("; ")}`);
    q.fingerprint = asked.fingerprint;
  }

  const written = writeReport(ctx.agents, run, worker, input);
  if (input.state === "note") {
    console.log(`report ${written.number} written: ${written.path}`);
    console.log("The orchestrator passes it on. Go on with your work; this was not the report about it.");
    return 0;
  }
  // user-present starts the user's hold; any other report gives the worker back to the orchestrator.
  withAgentsLock(ctx.agents, () =>
    updateRecord(ctx.agents, run, worker, (r) => {
      if (input.state !== "user-present") r.heldSince = "";
      else if (r.heldSince === "") Object.assign(r, { heldSince: new Date().toISOString(), heldBy: "report" });
    }),
  );
  console.log(`report ${written.number} written: ${written.path}`);
  console.log(
    input.state === "user-present"
      ? "The orchestrator now knows that the user is here. Work with the user; report done when the commission is finished, or handback if more is to come."
      : "End your turn now. The orchestrator reads the report and continues from there.",
  );
  return 0;
});
