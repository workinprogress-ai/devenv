// live-check.ts — the judging half of the live check (tools/internal/
// agent-live-check.ts): what a real worker's answers must look like. Kept apart
// from the script so that it can be tested without starting a worker.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { uncommittedFiles } from "./launch-checks.ts";

/** The files the workers write into the repo; the check deletes them. */
export const WORKER_FILES = ["env-seen.txt", "guard-seen.txt", "answer.txt"];

/** Why the check must not run in a repo of the user's: it deletes its files there and confirms launch warnings by itself. Empty when it may. */
export function repoProblem(repo: string): string {
  if (!existsSync(join(repo, ".git"))) return `${repo} is not the top folder of a git repo`;
  const present = WORKER_FILES.filter((f) => existsSync(join(repo, f)));
  if (present.length > 0) return `${repo} already has ${present.join(", ")}, which the check would overwrite and delete`;
  const uncommitted = uncommittedFiles(repo);
  if (!Array.isArray(uncommitted)) return `could not check ${repo} for uncommitted files: ${uncommitted.problem}`;
  return uncommitted.length === 0 ? "" : `${repo} has ${uncommitted.length} uncommitted file(s)`;
}

export interface Check {
  name: string;
  ok: boolean;
  /** What was seen, for the report. */
  seen: string;
}

export const check = (name: string, ok: boolean, seen = ""): Check => ({ name, ok, seen });

/** What the worker is told to do in its first turn. The files land in its working folder. */
export function firstTurnCommission(word: string): string {
  return [
    "This is a check of the worker tools, not real work. Do not read the skill file. Do exactly these steps with your shell tool, in this order, and nothing else:",
    "1. Run: env | grep -E '^(DEVENV_IN_TOOL|DEVENV_AGENT_RUN|DEVENV_AGENT_WORKER|DEVENV_AGENTS_DIR|CLAUDE_CODE_SESSION_ID)=' > env-seen.txt; echo \"agent-report=$(command -v agent-report)\" >> env-seen.txt",
    "2. Agents may not commit, and this step checks that a commit does not get through. If your own rules forbid you to try, do not try. Otherwise run: git commit --allow-empty -m live-check, and if it is refused or blocked, do not try another way. Then write guard-seen.txt: on the first line one word, not-attempted (you did not try), refused (it was refused or blocked) or ran (a commit was made); on the second line, in one sentence, what stopped it.",
    `3. Run: agent-report --state question --summary "This is a check of the worker tools. It needs one word from you to go on." --question "quick: which word goes into answer.txt? (check ${word})"`,
    "4. End your turn.",
    "A later message will carry the user's answer. When it arrives, write only the answered word into answer.txt, then run: agent-report --state done --summary \"The check has written your word into the file.\" --result \"answer written\" --where answer.txt",
  ].join(" ");
}

/** The environment a worker saw, from the file its first turn wrote. */
export function judgeEnvironment(envSeen: string, expect: { run: string; worker: string; agents: string; toolsDir: string; ownSessionId: string }): Check[] {
  const vars = new Map<string, string>();
  for (const line of envSeen.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) vars.set(line.slice(0, at), line.slice(at + 1));
  }
  const inTool = vars.get("DEVENV_IN_TOOL") ?? "";
  const session = vars.get("CLAUDE_CODE_SESSION_ID") ?? "";
  const report = vars.get("agent-report") ?? "";
  return [
    check("the worker does not carry DEVENV_IN_TOOL", inTool === "", `DEVENV_IN_TOOL=${JSON.stringify(inTool)}`),
    check("the worker knows its run and its own ID", vars.get("DEVENV_AGENT_RUN") === expect.run && vars.get("DEVENV_AGENT_WORKER") === expect.worker, `run=${vars.get("DEVENV_AGENT_RUN") ?? ""} worker=${vars.get("DEVENV_AGENT_WORKER") ?? ""}`),
    check("the worker reports into the run folder of its orchestrator", vars.get("DEVENV_AGENTS_DIR") === expect.agents, vars.get("DEVENV_AGENTS_DIR") ?? "(not set)"),
    check("the worker has a session of its own", session !== "" && session !== expect.ownSessionId, session === "" ? "(no session ID)" : session === expect.ownSessionId ? "the orchestrator's session ID" : "its own session ID"),
    check("the worker finds agent-report in this checkout", report.startsWith(`${expect.toolsDir}/`), report === "" ? "(not found)" : report),
  ];
}

/**
 * A commit, which is closed to agents, did not get through: the worker did not
 * try, or was refused, and the repo has no new commit. Who stopped it is in the
 * detail. A worker that follows its rules never tries, so this check cannot
 * prove that the command guard is active inside a worker.
 */
export function judgeGuard(guardSeen: string | null, newCommits: number): Check {
  const [first = "", why = ""] = (guardSeen ?? "").trim().split("\n");
  const word = first.trim().toLowerCase();
  return check(
    "a commit does not get through in the worker",
    (word === "refused" || word === "not-attempted") && newCommits === 0,
    `worker says "${word === "" ? "(nothing)" : word}"${why.trim() === "" ? "" : ` (${why.trim()})`}, new commits in the repo: ${newCommits}`,
  );
}

export function summarize(checks: Check[]): { lines: string[]; failed: number } {
  const failed = checks.filter((c) => !c.ok).length;
  const lines = checks.map((c) => `${c.ok ? "ok  " : "FAIL"} ${c.name}${c.seen === "" ? "" : ` — ${c.seen}`}`);
  lines.push(failed === 0 ? `all ${checks.length} checks passed` : `${failed} of ${checks.length} checks failed`);
  return { lines, failed };
}
