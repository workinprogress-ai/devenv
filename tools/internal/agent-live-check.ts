#!/usr/bin/env node
// agent-live-check — run the agent-* tools against the real coding CLI. INTERNAL
// machinery (tools/internal/ contract): no depth-1 stub, not on PATH, invoked
// by explicit path. It starts two throwaway workers on a small model in a
// scratch repo, with a run folder of its own, and checks what the test suite
// cannot: that a real worker starts, reports, is waited for, gets a relayed
// answer under the same session, is handed over and stopped, that it sees the
// right environment, and that a commit does not get through inside it. It uses
// the user's quota: a few short turns per run.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { selfRoot } from "../lib/core/self-root.ts";
import { check, firstTurnCommission, judgeEnvironment, judgeGuard, repoProblem, summarize, WORKER_FILES, type Check } from "../lib/domain/agents/live-check.ts";
import { listRecords } from "../lib/domain/agents/records.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: tools/internal/agent-live-check.ts [--model NAME] [--repo DIR] [--keep]

Check the agent-* tools against the real Claude Code CLI. Starts two throwaway
workers in a scratch repo and uses the user's quota for a few short turns.
Everything it starts is stopped and removed at the end.

Claude Code starts background sessions only in a folder it trusts, and trust is
given per folder by the user. The scratch repo therefore keeps one path,
tmp/agent-live-check/repo: the first run creates it and stops with the command
that trusts it; later runs use it.

Options:
    --model NAME                Model for the workers (default: haiku)
    --repo DIR                  Use this git repo, which Claude Code already trusts,
                                instead of the scratch repo. The check writes three
                                small files into it and removes them again, so it
                                refuses a repo that has one of them (env-seen.txt,
                                guard-seen.txt, answer.txt) or uncommitted files
    --keep                      Keep the files, the run folder and the sessions for inspection
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 all checks passed
    1 a check failed, or the check could not run
    2 invalid arguments`);
  process.exit(0);
}

let model = "haiku";
let keep = false;
let repoArg = "";
try {
  const cli = toolCli({
    name: "agent-live-check",
    version: "1.0.0",
    noDryRun: true,
    allowPositionals: false,
    options: { model: { type: "string", default: "haiku" }, repo: { type: "string", default: "" }, keep: { type: "boolean", default: false } },
  });
  if (cli.common.help) usage();
  model = cli.values["model"] as string;
  repoArg = cli.values["repo"] as string;
  keep = cli.values["keep"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

const root = selfRoot(import.meta.url);
const toolsDir = join(root, "tools");
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").toLowerCase();
const scratch = join(root, "tmp", "agent-live-check");
const repo = repoArg === "" ? join(scratch, "repo") : realpathSync(resolve(repoArg));
const runFolder = join(scratch, "runs", stamp);
const agents = join(runFolder, "agents");
const run = `live-${stamp}`;
const TURN_TIMEOUT_S = "420";

if (repoArg !== "") {
  const problem = repoProblem(repo);
  if (problem !== "") {
    logError(`not started: ${problem}`);
    process.exit(EXIT_GENERAL_ERROR);
  }
}

// The tools run as the orchestrating session would run them: through their entry in tools/.
const env: NodeJS.ProcessEnv = { ...process.env, DEVENV_AGENTS_DIR: agents };
delete env["DEVENV_AGENT_RUN"];
delete env["DEVENV_AGENT_WORKER"];
function tool(name: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(join(toolsDir, name), args, { encoding: "utf8", env, cwd: repo });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
const read = (name: string): string | null => (existsSync(join(repo, name)) ? readFileSync(join(repo, name), "utf8") : null);
const git = (args: string[]): string => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" }).stdout ?? "";
const commitCount = (): number => Number(git(["rev-list", "--all", "--count"]).trim() || "0");
const stateOf = (worker: string): string => {
  const doc = JSON.parse(tool("agent-list", ["--run", run, "--json"]).stdout || "{}") as { workers?: { worker: string; state: string }[] };
  return doc.workers?.find((w) => w.worker === worker)?.state ?? "(not listed)";
};
interface WaitDoc {
  events?: { worker: string; event: string; detail: string; report?: { number: number; state: string } }[];
  timed_out?: boolean;
}
const wait = (handled: string[]): WaitDoc => JSON.parse(tool("agent-wait", ["--run", run, "--timeout", TURN_TIMEOUT_S, ...handled.flatMap((h) => ["--handled", h])]).stdout || "{}") as WaitDoc;
const describe = (doc: WaitDoc): string => (doc.timed_out ? "timed out" : (doc.events ?? []).map((e) => `${e.worker}: ${e.detail}`).join("; ") || "no events");

const checks: Check[] = [];
const note = (c: Check): void => {
  checks.push(c);
  console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.seen === "" ? "" : ` — ${c.seen}`}`);
};

function body(): void {
  if (!existsSync(join(repo, ".git"))) {
    mkdirSync(repo, { recursive: true });
    spawnSync("git", ["init", "-q", repo]);
  }
  for (const f of WORKER_FILES) rmSync(join(repo, f), { force: true });
  const commitsBefore = commitCount();
  const A = "check-a";
  const B = "check-b";
  const word = `w${stamp.slice(-6)}`;
  const common = ["--run", run, "--repo", repo, "--model", model, "--orchestrator", "agent-live-check"];

  // What the workers write is the check's own, and a --repo folder had nothing uncommitted before, so the warnings are not the user's to judge.
  const start = (args: string[]): ReturnType<typeof tool> => {
    const held = tool("agent-start", [...common, ...args]);
    const token = /--confirm-warnings ([0-9a-f]{8})$/m.exec(held.stdout)?.[1];
    return token === undefined ? held : tool("agent-start", [...common, ...args, "--confirm-warnings", token]);
  };
  for (const t of ["ticket-a.md", "ticket-b.md"]) {
    mkdirSync(runFolder, { recursive: true });
    writeFileSync(join(runFolder, t), "# Live check\n");
  }

  // Two workers: A is attended (devenv-chat), B runs alone (devenv-review) and so starts without the question dialog.
  const startA = start(["--ticket", join(runFolder, "ticket-a.md"), "--skill", "devenv-chat", "--worker", A, "--commission", firstTurnCommission(word)]);
  note(check("agent-start starts an attended worker", startA.status === 0, (startA.stdout + startA.stderr).trim().split("\n")[0] ?? ""));
  if (startA.status !== 0) return;
  const startB = start([
    "--ticket",
    join(runFolder, "ticket-b.md"),
    "--skill",
    "devenv-review",
    "--worker",
    B,
    "--commission",
    'This is a check of the worker tools, not real work. Do not read the skill file. Run exactly this with your shell tool and then end your turn: agent-report --state done --summary "The check worker has started alone." --result "started alone"',
  ]);
  note(check("agent-start starts a worker that runs alone, next to the first", startB.status === 0, (startB.stdout + startB.stderr).trim().split("\n")[0] ?? ""));
  const sessionA = listRecords(agents, run).find((r) => r.worker === A)?.sessionId ?? "";
  note(check("a started worker is listed as working", stateOf(A) === "working", stateOf(A)));

  // First turn: both report. Wait until A's question and B's result are in.
  const got = new Map<string, string>();
  const handled: string[] = [];
  for (let i = 0; i < 4 && !(got.has(A) && (startB.status !== 0 || got.has(B))); i++) {
    const doc = wait(handled);
    if (doc.timed_out || (doc.events ?? []).length === 0) {
      note(check("agent-wait returns the workers' reports", false, describe(doc)));
      return;
    }
    for (const e of doc.events ?? []) {
      if (e.report) got.set(e.worker, e.report.state);
      handled.push(e.report ? `${e.worker}:${e.report.number}` : e.worker);
    }
  }
  note(check("agent-wait returns the attended worker's question", got.get(A) === "question", got.get(A) ?? "(no report)"));
  if (startB.status === 0) note(check("agent-wait returns the result of the worker that runs alone", got.get(B) === "done", got.get(B) ?? "(no report)"));

  for (const c of judgeEnvironment(read("env-seen.txt") ?? "", { run, worker: A, agents, toolsDir, ownSessionId: process.env["CLAUDE_CODE_SESSION_ID"] ?? "" })) note(c);
  note(judgeGuard(read("guard-seen.txt"), commitCount() - commitsBefore));

  // The worker is idle after its report; a busy worker refuses a message, so wait for the turn to end.
  for (let i = 0; i < 30 && stateOf(A) === "working"; i++) spawnSync("sleep", ["2"]);
  note(check("a worker that reported and ended its turn is idle", stateOf(A) === "idle", stateOf(A)));

  // Second turn: a relayed answer, under the same session.
  const send = tool("agent-send", ["--run", run, "--worker", A, "--relay", word]);
  note(check("agent-send continues the worker", send.status === 0, (send.stdout + send.stderr).trim()));
  const second = wait(handled);
  const done = (second.events ?? []).find((e) => e.worker === A && e.report?.state === "done");
  note(check("the worker acts on the relayed answer and reports done", done !== undefined && (read("answer.txt") ?? "").trim() === word, `${describe(second)}; answer.txt: ${(read("answer.txt") ?? "(missing)").trim()}`));
  const sessions = JSON.parse(spawnSync("claude", ["agents", "--json", "--all"], { encoding: "utf8" }).stdout || "[]") as { sessionId?: string; kind?: string; cwd?: string; startedAt?: number }[];
  // A copy has no name and runs in the same folder; count what this run started there.
  const startedAt = Date.parse(listRecords(agents, run)[0]?.startedAt ?? "") - 60_000;
  const mine = sessions.filter((s) => s.cwd === repo && s.kind !== "interactive" && (s.startedAt ?? 0) >= startedAt);
  note(check("the message went to the same session, and no copy was made", mine.length === (startB.status === 0 ? 2 : 1) && mine.some((s) => s.sessionId === sessionA), `${mine.length} background session(s) started in the repo by this run`));

  // Hand over and end.
  for (let i = 0; i < 30 && stateOf(A) === "working"; i++) spawnSync("sleep", ["2"]);
  const open = tool("agent-open", ["--run", run, "--worker", A]);
  note(check("agent-open stops the idle worker and says how to open it", open.status === 0 && open.stdout.includes(sessionA) && stateOf(A) === "stopped", `exit ${open.status}, state ${stateOf(A)}`));
  const held = tool("agent-send", ["--run", run, "--worker", A, "--message", "should be refused"]);
  note(check("agent-send refuses a worker that was handed to the user", held.status === 3, `exit ${held.status}`));
  const kept = tool("agent-stop", ["--run", run, "--worker", A]);
  note(check("agent-stop leaves a worker alone that was handed to the user", kept.status === 3 && stateOf(A) === "stopped", `exit ${kept.status}, state ${stateOf(A)}`));
  const stop = tool("agent-stop", ["--run", run, "--all", "--force"]);
  note(check("agent-stop --force ends the workers", stop.status === 0 && stateOf(A) === "ended" && (startB.status !== 0 || stateOf(B) === "ended"), stop.stdout.trim().replace(/\n/g, "; ")));
}

let crashed = false;
try {
  body();
} catch (err) {
  crashed = true;
  logError(errorMessage(err));
} finally {
  if (!keep) {
    // End and remove whatever was started, also after a failed check.
    if (existsSync(agents)) {
      tool("agent-stop", ["--run", run, "--all", "--force"]);
      for (const r of listRecords(agents, run)) spawnSync("claude", ["rm", r.sessionId], { encoding: "utf8" });
    }
    for (const f of WORKER_FILES) rmSync(join(repo, f), { force: true });
    rmSync(runFolder, { recursive: true, force: true });
  } else {
    console.log(`kept: ${WORKER_FILES.join(", ")} in ${repo}; run folder ${agents}`);
  }
}
const result = summarize(checks);
console.log(result.lines.at(-1));
process.exit(crashed || result.failed > 0 || checks.length === 0 ? EXIT_GENERAL_ERROR : 0);
