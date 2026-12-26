#!/usr/bin/env node
// agent-start.ts - Start one worker session for a ticket
// Version: 1.0.0
// Description: Checks whether the worker may start, starts it in the
//   background with its launch brief, and records it in the run folder.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { repoUrlOwner } from "../lib/core/git.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { adapterFor, AgentCliError } from "../lib/domain/agents/adapter.ts";
import { checkRecordedApproval, delegateScope, type ApprovalCheck } from "../lib/domain/agents/approval.ts";
import { headerField } from "../lib/domain/artifacts.ts";
import { planPrerequisites, type Prerequisite } from "../lib/domain/plan.ts";
import { buildBrief, relayedNote, repoSlug, ticketSlug } from "../lib/domain/agents/brief.ts";
import { activeSessions, checkLaunch, DELEGATE_SKILL, uncommittedFiles, warningToken } from "../lib/domain/agents/launch-checks.ts";
import { NO_LATER_FIELDS, assertAgentName, canonicalRepo, listAllRecords, normalizeTicket, removeRecord, updateRecord, withAgentsLock, writeRecord, type WorkerRecord } from "../lib/domain/agents/records.ts";
import { AGENT_CLIS, MODEL_LEVELS, readAgentSettings, type AgentCli, type ModelLevel } from "../lib/domain/agents/settings.ts";
import { agentContext, AgentUsageError, EXIT_REFUSED, many, need, notesFor, parsed, runAgentTool, stopIfEnded, text } from "../lib/domain/agents/tool-support.ts";
import { workerEnv } from "../lib/domain/agents/worker-env.ts";
import { parseWorkerKinds, workerKindFor } from "../lib/domain/agents/worker-kinds.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-start";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} --run RUN --ticket TICKET --skill SKILL --repo DIR --commission TEXT [OPTIONS]

For: the orchestrating session. You can run it as well.

Start one worker: a background session of a coding CLI that works on one
ticket with one skill. The tool first checks whether the worker may start,
then starts it with its launch brief and records it under the run.

A start is refused (exit 3) when
  - the caller is itself a worker,
  - the skill is devenv-delegate and the plan has no matching recorded approval,
    names more than one repo or another repo than --repo, or belongs to another issue,
  - the ticket already has an active worker,
  - the worker would change code in a repo that another ticket occupies,
  - the ticket is new and the limit of tickets in work is reached.
A start is held back (exit 3) until it is repeated with --confirm-warnings TOKEN when
  - the repo has uncommitted files, or git cannot say whether it has,
  - a session file in the repo names another active session,
  - the worker would write documents in a repo where code is being changed, or
    change code in a repo where documents are being written,
  - the plan of a delegate run cannot be compared with the repo (no origin remote),
  - the plan lists a prerequisite that is not ticked, or does not say how it was
    checked. The tool reads the list and runs none of its checks,
  - --changes documents is given for a skill that can change code.
The warnings are for the user to judge. The refusal prints a TOKEN that stands for
the warnings it showed for this run, worker and ticket; pass it only on the user's
word. For another start, or when there is a warning about something else since, it
does not count and the start is held back again.

Options:
    --run RUN                   Name of the run (letters, digits, . _ -)
    --ticket TICKET             owner/repo#N, or the path of a local ticket file
    --skill SKILL               Skill the worker follows, e.g. devenv-plan
    --repo DIR                  The repo the worker works in (a subfolder means its repo)
    --commission TEXT           What the result is and where it goes
    --worker ID                 Worker name within the run. Leave it out: the default is
                                <skill>-<last part of the repo's name>-<ticket number>, such
                                as plan-billing-41, with -2, -3, … when the run has it already
    --plan FILE                 The plan to execute; required for devenv-delegate
    --kind KIND                 attended | unattended, when the user chose another than the
                                registry's "Worker kinds" table has for the skill
    --changes WHAT              documents | code, likewise. devenv-delegate keeps its kind
    --run-sheet REF             URL or file of the run-sheet, for the brief: it tells the
                                worker about the run's other tickets
    --note WORKER:REPORT[:N]    What another worker of the run reported for this ticket;
                                N picks one note of the report. Repeatable
    --orchestrator NAME         Name of the orchestrating session, for the brief
    --cli NAME                  ${AGENT_CLIS.join(" | ")} (default: personal settings)
    --level LEVEL               standard | complex: take the model and effort of this level from
                                the personal settings. A level that is not set means the CLI's
                                own default
    --model NAME                Model for the worker, instead of the one of the level
    --effort EFFORT             Effort for the worker, instead of the one of the level
    --confirm-warnings TOKEN    The user has seen the warnings and wants the start
    --json                      Print the result as JSON
${usageCommonFlags({ noDevenv: true })}

Personal settings: agent-config shows and changes them.

Exit Codes:
    0 started (or, with --dry-run, would start)
    1 the CLI could not start the worker
    2 invalid arguments
    3 refused, or warnings that need --confirm-warnings

Examples:
    ${TOOL_NAME} --run sprint-12 --ticket acme/app#41 --skill devenv-plan \\
        --repo repos/app --commission "Write the plan and publish it to the ticket."
`);
  process.exit(0);
}

/** A value the caller got wrong is a usage error, not a failure of the tool. */
function usage<T>(check: () => T): T {
  try {
    return check();
  } catch (e) {
    throw new AgentUsageError(e instanceof Error ? e.message : String(e));
  }
}

/** <skill>-<repo>-<ticket number>, with a counter when the run has used it: a ticket can need the same skill twice. */
function defaultWorker(skill: string, ticket: string, repo: string, taken: Set<string>): string {
  const base = `${skill.replace(/^devenv-/, "")}-${repoSlug(ticket, repo)}-${ticketSlug(ticket)}`.slice(0, 58);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

await runAgentTool(() => {
  const cli = parsed(() => toolCli({
    rejectEmptyValues: true,
    allowPositionals: false,
    name: TOOL_NAME,
    version: SCRIPT_VERSION,
    options: {
      run: { type: "string" },
      ticket: { type: "string" },
      skill: { type: "string" },
      repo: { type: "string" },
      commission: { type: "string" },
      worker: { type: "string" },
      plan: { type: "string" },
      kind: { type: "string" },
      changes: { type: "string" },
      "run-sheet": { type: "string" },
      note: { type: "string", multiple: true },
      orchestrator: { type: "string" },
      cli: { type: "string" },
      level: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      "confirm-warnings": { type: "string" },
      json: { type: "boolean", default: false },
    },
  }));
  if (cli.common.help) showUsage();

  const ctx = agentContext(import.meta.url);
  const run = need(cli, "run");
  const ticket = usage(() => normalizeTicket(need(cli, "ticket")));
  if (!/#\d+$/.test(ticket) && !existsSync(ticket)) throw new AgentUsageError(`--ticket ${ticket} is neither owner/repo#N nor an existing file`);
  const skill = need(cli, "skill").replace(/^\//, "");
  if (!/^devenv-[a-z0-9-]+$/.test(skill)) throw new AgentUsageError(`--skill takes a skill name such as devenv-plan (got "${skill}")`);
  const commission = need(cli, "commission");
  const repoArg = resolve(need(cli, "repo"));
  if (!existsSync(repoArg) || !statSync(repoArg).isDirectory()) throw new AgentUsageError(`--repo ${repoArg} is not a folder`);
  const repo = canonicalRepo(repoArg);
  const givenWorker = text(cli, "worker");
  usage(() => {
    assertAgentName("run", run);
    if (givenWorker !== "") assertAgentName("worker", givenWorker);
  });

  const skillFile = join(ctx.root, "copilot", "skills", skill, "SKILL.md");
  if (!existsSync(skillFile)) throw new AgentUsageError(`no skill "${skill}" (${skillFile} does not exist)`);
  const registry = join(ctx.root, "copilot", "skills", "devenv-help", "references", "skills-registry.md");
  const listed = workerKindFor(parseWorkerKinds(existsSync(registry) ? readFileSync(registry, "utf8") : ""), skill);

  const kindArg = text(cli, "kind");
  const changesArg = text(cli, "changes");
  if (!["", "attended", "unattended"].includes(kindArg)) throw new AgentUsageError(`--kind must be attended or unattended (got "${kindArg}")`);
  if (!["", "documents", "code"].includes(changesArg)) throw new AgentUsageError(`--changes must be documents or code (got "${changesArg}")`);
  if (skill === DELEGATE_SKILL && (kindArg === "attended" || changesArg === "documents")) throw new AgentUsageError("devenv-delegate always runs unattended and changes code");
  const kind = {
    attended: kindArg === "" ? listed.attended : kindArg === "attended",
    changesCode: changesArg === "" ? listed.changesCode : changesArg === "code",
  };
  const notes = notesFor(ctx.agents, run, ticket, many(cli, "note")).map(({ from, note }) => relayedNote(from, note));
  const settings = readAgentSettings(ctx.root);
  const cliName = text(cli, "cli") || settings.cli;
  if (!(AGENT_CLIS as readonly string[]).includes(cliName)) throw new AgentUsageError(`--cli must be one of ${AGENT_CLIS.join(", ")}`);
  const level = text(cli, "level");
  if (level !== "" && !(MODEL_LEVELS as readonly string[]).includes(level)) throw new AgentUsageError(`--level must be one of ${MODEL_LEVELS.join(", ")} (got "${level}")`);
  const ofLevel = level === "" ? undefined : settings.levels[cliName as AgentCli]?.[level as ModelLevel];
  const model = text(cli, "model") || (ofLevel?.model ?? "");
  const effort = text(cli, "effort") || (ofLevel?.effort ?? "");

  const planArg = text(cli, "plan");
  let approval: ApprovalCheck | null = null;
  let planFile = "";
  let scope: { refusals: string[]; warnings: string[] } | null = null;
  let prerequisites: Prerequisite[] = [];
  if (skill === DELEGATE_SKILL) {
    if (planArg === "") throw new AgentUsageError("--plan FILE is required for devenv-delegate");
    planFile = resolve(planArg);
    if (!existsSync(planFile)) throw new AgentUsageError(`--plan ${planFile} does not exist`);
    const sessionFile = join(dirname(planFile), `session-state-${basename(planFile, ".md")}.md`);
    const planText = readFileSync(planFile, "utf8");
    prerequisites = planPrerequisites(planText);
    approval = checkRecordedApproval(planText, existsSync(sessionFile) ? readFileSync(sessionFile, "utf8") : null);
    if (approval.ok) {
      const origin = repoUrlOwner(repo);
      scope = delegateScope({ targetRepos: approval.targetRepos, issueNumber: headerField(planText, "issue_number"), docId: headerField(planText, "doc_id") }, { originRepo: origin === null ? null : `${origin.owner}/${origin.name}`, ticket });
    }
  }

  const asJson = cli.values["json"] === true;
  const print = (doc: Record<string, unknown>, lines: string[]): void => {
    if (asJson) console.log(JSON.stringify(doc, null, 2));
    else console.log(lines.join("\n"));
  };
  const adapter = adapterFor(cliName);
  const cliVersion = cli.common.dryRun ? "" : adapter.version();
  const orchestrator = text(cli, "orchestrator");

  // Under the lock: check, and take the place by writing the record. The launch
  // itself comes after, so that a slow CLI does not block the other tools.
  const decided = withAgentsLock(ctx.agents, () => {
    const records = listAllRecords(ctx.agents);
    const worker = givenWorker || defaultWorker(skill, ticket, repo, new Set(records.filter((r) => r.run === run).map((r) => r.worker)));
    const name = `${run}-${worker}`;
    const shown = {
      run,
      worker,
      ticket,
      skill,
      kind: `${kind.attended ? "attended" : "unattended"}, ${kind.changesCode ? "code" : "documents"}${kind.attended !== listed.attended || kind.changesCode !== listed.changesCode ? " (chosen, not the skill's usual kind)" : ""}`,
      repo,
      cli: cliName,
      level: level || "(none)",
      model: model || "(CLI default)",
      effort: effort || "(none)",
      name,
    };
    const verdict = checkLaunch(
      { run, worker, ticket, skill, repo, attended: kind.attended, changesCode: kind.changesCode, loweredToDocuments: listed.changesCode && !kind.changesCode, limit: settings.limit },
      {
        records,
        callerWorker: process.env["DEVENV_AGENT_WORKER"] ?? "",
        callerSessionId: process.env["CLAUDE_CODE_SESSION_ID"] ?? "",
        approval,
        scope,
        prerequisites,
        uncommitted: uncommittedFiles(repo),
        otherSessions: activeSessions(repo),
      },
    );
    const token = warningToken({ run, worker, ticket }, verdict.subjects);
    const refused = verdict.refusals.length > 0;
    if (refused || (verdict.warnings.length > 0 && text(cli, "confirm-warnings") !== token)) {
      print({ started: false, ...shown, refusals: verdict.refusals, warnings: verdict.warnings, ...(refused ? {} : { confirm_token: token }) }, [
        refused ? `not started: worker ${worker} (run ${run}) is refused` : `not started: worker ${worker} (run ${run}) has warnings for the user to judge`,
        ...verdict.refusals.map((r) => `  refused: ${r}`),
        ...verdict.warnings.map((w) => `  warning: ${w}`),
        ...(refused ? [] : [`  Tell the user about each warning. Only if they want the start, repeat the call with --confirm-warnings ${token}`]),
      ]);
      return null;
    }
    const brief = buildBrief({
      run,
      worker,
      orchestrator: orchestrator || "the orchestrating session",
      ticket,
      repo,
      skill,
      skillFile,
      contractFile: join(ctx.root, "copilot", "skills", "common", "references", "worker-contract.md"),
      attended: kind.attended,
      changesCode: kind.changesCode,
      commission,
      ...(text(cli, "run-sheet") === "" ? {} : { runSheet: text(cli, "run-sheet") }),
      notes,
      ...(approval?.ok ? { agenda: { planFile, line: approval.agenda, fingerprint: approval.fingerprint } } : {}),
    });
    const record: WorkerRecord = {
      run,
      worker,
      orchestrator,
      ticket,
      skill,
      attended: kind.attended,
      changesCode: kind.changesCode,
      repo,
      cli: cliName,
      cliVersion,
      model,
      effort,
      sessionId: "",
      name,
      startedAt: new Date().toISOString(),
      ended: false,
      released: false,
      handledReports: 0,
      reportsAtSend: 0,
      shownReports: 0,
      shownSilence: "",
      handledSilence: "",
      heldSince: "",
      ...NO_LATER_FIELDS,
      level,
      plan: planFile,
    };
    if (!cli.common.dryRun) {
      // The brief's command for temporary notes needs the folder. Without it there is no start, so nothing goes on record before.
      mkdirSync(join(repo, ".local-artifacts"), { recursive: true });
      writeRecord(ctx.agents, record);
    }
    return { record, shown, brief, warnings: verdict.warnings };
  });
  if (decided === null) return EXIT_REFUSED;

  const { record, shown, brief, warnings } = decided;
  const confirmed = warnings.map((w) => `  warning (confirmed): ${w}`);
  const summary = [`  ticket: ${ticket} | skill: /${skill} | kind: ${shown.kind}`, `  repo: ${repo}`];
  if (cli.common.dryRun) {
    print({ started: false, dry_run: true, ...shown, warnings, brief }, [`would start worker ${record.worker} (run ${run})`, ...summary, `  cli: ${cliName} | level: ${shown.level} | model: ${shown.model} | effort: ${shown.effort}`, ...confirmed, "", brief]);
    return 0;
  }

  const env = workerEnv(process.env, { run, worker: record.worker, toolsDir: ctx.toolsDir });
  let sessionId: string;
  try {
    ({ sessionId } = adapter.start({
      name: record.name,
      cwd: repo,
      prompt: brief,
      model,
      effort,
      attended: kind.attended,
      launchEnv: env.launchEnv,
      // The worker reports into the run folder this tool used, wherever its own tools resolve theirs.
      settingsEnv: { ...env.settingsEnv, DEVENV_AGENTS_DIR: ctx.agents },
    }));
  } catch (e) {
    // The call can fail after the session began, by a timeout for example. Give the
    // place back only when no session is left; else the record keeps it in view.
    const leftover = e instanceof AgentCliError ? e.leftover : "unclear";
    let free = leftover === "none";
    try {
      // The listing can lag behind a session that has just begun.
      for (let attempt = 0; attempt < 6 && !free; attempt++) {
        if (attempt > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
        const left = adapter.findByName(adapter.snapshot(), record);
        if (left === null) continue;
        adapter.stop(left);
        free = true;
      }
      free ||= leftover === "look";
    } catch {
      free = false;
    }
    if (free) withAgentsLock(ctx.agents, () => removeRecord(ctx.agents, run, record.worker));
    else console.error(`a session may be left; worker ${record.worker} stays on record until agent-stop ends it`);
    throw e;
  }
  withAgentsLock(ctx.agents, () =>
    updateRecord(ctx.agents, run, record.worker, (r) => {
      r.sessionId = sessionId;
    }),
  );
  stopIfEnded(ctx.agents, record, sessionId);
  print({ started: true, ...shown, cli_version: cliVersion, session_id: sessionId, warnings }, [
    `started worker ${record.worker} (run ${run})`,
    ...summary,
    `  cli: ${cliName} ${cliVersion} | level: ${shown.level} | model: ${shown.model} | effort: ${shown.effort}`,
    `  session: ${sessionId} "${record.name}"`,
    ...confirmed,
  ]);
  return 0;
});
