// claude-adapter.ts — Claude Code as a worker CLI.
//
// What this adapter relies on:
// - `claude --bg` starts a background session and prints "backgrounded · <id> · <name>".
// - A background worker in a git repo edits a hidden copy of the repo unless
//   the setting worktree.bgIsolation is "none".
// - The next message is `claude stop <id>`, then `claude --bg --resume <full id>
//   "<message>"` with no other flag. The session keeps its name, model,
//   permission mode, settings and disallowed tools. A resume while the session
//   still has a process, or with any other flag, starts a copy under a new ID.
// - `claude agents --json --all` lists sessions. A session the user has open
//   appears a second time, with the kind "interactive".
// - A killed worker has no process for a few seconds and then restarts by
//   itself; until then it is listed as "working" without a pid. `claude
//   stop` is harmless on a session without a process, and prevents that restart.
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AgentCliError, type AgentAdapter, type LiveWorker, type StartRequest } from "./adapter.ts";

const BIN = "claude";
const STOP_WAIT_MS = 15_000;
const CALL_TIMEOUT_MS = 90_000;
// The listing grows with every session ever started.
const MAX_OUTPUT = 64 * 1024 * 1024;

export interface ClaudeSession {
  id?: string;
  pid?: number | null;
  startedAt?: number;
  cwd?: string;
  kind?: string;
  sessionId?: string;
  name?: string;
  status?: string;
  state?: string;
  waitingFor?: string;
}

function run(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(BIN, args, { encoding: "utf8", cwd: opts.cwd, env: opts.env ?? process.env, stdio: ["ignore", "pipe", "pipe"], timeout: CALL_TIMEOUT_MS, maxBuffer: MAX_OUTPUT });
  if (r.error) {
    const code = (r.error as NodeJS.ErrnoException).code;
    throw new AgentCliError(`cannot run ${BIN}: ${r.error.message}`, code === "ENOENT" || code === "EACCES" ? "none" : "unclear");
  }
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

export function parseSessions(json: string): ClaudeSession[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    throw new AgentCliError(`claude agents --json did not print JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!Array.isArray(raw)) throw new AgentCliError("claude agents --json did not print a list");
  return raw.filter((e): e is ClaudeSession => typeof e === "object" && e !== null);
}

/** The state of one session from a listing. Pure: the table of states in one place. */
export function claudeLiveState(sessions: ClaudeSession[], sessionId: string): LiveWorker {
  const mine = sessions.filter((s) => s.sessionId === sessionId);
  if (mine.length === 0) return { state: "missing", detail: "not listed by claude agents", hasProcess: false };
  const background = mine.find((s) => s.kind !== "interactive");
  const hasProcess = typeof background?.pid === "number";
  if (mine.some((s) => s.kind === "interactive")) return { state: "with-user", detail: "open in an interactive session", hasProcess };
  const s = background!;
  const words = [s.status, s.state, s.waitingFor].filter((w) => w !== undefined && w !== "").join(", ");
  if (s.status === "busy") return { state: "working", detail: words, hasProcess };
  if (s.status === "waiting") {
    return { state: s.waitingFor === "permission prompt" ? "permission" : "asking", detail: words, hasProcess };
  }
  if (s.status === "idle") return { state: "idle", detail: words, hasProcess };
  // Killed, not stopped: the listing still says "working", and the session starts again by itself.
  if (!hasProcess && s.state === "working") return { state: "working", detail: "its process is gone and restarts by itself", hasProcess };
  if (!hasProcess) return { state: "stopped", detail: words, hasProcess };
  // A process with a status this adapter does not know: treat it as running, never as free to stop.
  return { state: "working", detail: words === "" ? "unknown status" : words, hasProcess };
}

/** "backgrounded · <id> · <name>" and, when the CLI started a copy, the note that says so. */
export function parseBackgrounded(output: string): { shortId: string; copyOf: string | null } | null {
  const m = /^backgrounded · ([0-9a-f]{6,})/m.exec(output);
  if (!m) return null;
  const copy = /session ([0-9a-f]{6,}) is already running[\s\S]*?started a copy|keeps its own saved options[\s\S]*?started a copy/.exec(output);
  return { shortId: m[1]!, copyOf: copy ? (copy[1] ?? "the session") : null };
}

function launchFailure(what: string, r: { stdout: string; stderr: string }, cwd: string): AgentCliError {
  const text = `${r.stderr}\n${r.stdout}`.trim();
  if (/not trusted/i.test(text)) {
    return new AgentCliError(`Claude Code does not trust ${cwd} yet. Open that folder once with \`claude\` in a terminal and accept the trust question, then start the worker again.`, "none");
  }
  return new AgentCliError(`${what} failed: ${text === "" ? "no output" : text}`);
}

/** Folder of a session's log: the config folder, then the working folder with every non-alphanumeric character as a dash. */
export function claudeLogPath(sessionId: string, cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const config = env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude");
  return join(config, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${sessionId}.jsonl`);
}

export function claudeAdapter(): AgentAdapter {
  const list = (): ClaudeSession[] => {
    const r = run(["agents", "--json", "--all"]);
    if (r.status !== 0) throw new AgentCliError(`claude agents --json failed: ${r.stderr.trim()}`);
    return parseSessions(r.stdout);
  };

  const stop = (sessionId: string): void => {
    if (claudeLiveState(list(), sessionId).state === "missing") return;
    const r = run(["stop", sessionId]);
    if (r.status !== 0) throw new AgentCliError(`claude stop ${sessionId} failed: ${`${r.stderr}${r.stdout}`.trim()}`);
    const deadline = Date.now() + STOP_WAIT_MS;
    while (claudeLiveState(list(), sessionId).hasProcess) {
      if (Date.now() >= deadline) throw new AgentCliError(`session ${sessionId} still has a process ${STOP_WAIT_MS / 1000} s after claude stop`);
      sleep(300);
    }
  };

  return {
    cli: "claude",

    version(): string {
      const r = run(["--version"]);
      if (r.status !== 0) throw new AgentCliError(`claude --version failed: ${r.stderr.trim()}`);
      return r.stdout.trim().split(/\s+/)[0] ?? "";
    },

    start(req: StartRequest): { sessionId: string } {
      const settings = { worktree: { bgIsolation: "none" }, env: req.settingsEnv };
      const args = ["--bg", "--name", req.name, "--permission-mode", "auto", "--settings", JSON.stringify(settings)];
      if (req.model !== "") args.push("--model", req.model);
      if (req.effort !== "") args.push("--effort", req.effort);
      if (!req.attended) args.push("--disallowedTools", "AskUserQuestion");
      // "--" ends the options: --disallowedTools takes a list and would swallow the prompt.
      args.push("--", req.prompt);
      const r = run(args, { cwd: req.cwd, env: req.launchEnv });
      const started = r.status === 0 ? parseBackgrounded(r.stdout) : null;
      if (started === null) throw launchFailure("starting the worker", r, req.cwd);
      let why = "claude agents does not list it";
      for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt > 0) sleep(500);
        try {
          const session = list().find((s) => s.kind !== "interactive" && (s.id === started.shortId || s.sessionId?.startsWith(started.shortId)));
          if (session?.sessionId !== undefined) return { sessionId: session.sessionId };
        } catch (e) {
          why = e instanceof Error ? e.message : String(e);
        }
      }
      // A worker whose session ID is not known cannot be followed. End it instead of leaving it to run unseen.
      const ended = run(["stop", started.shortId]);
      if (ended.status !== 0) throw new AgentCliError(`the worker started as ${started.shortId}, its session ID is not known (${why}), and stopping it failed: ${`${ended.stderr}${ended.stdout}`.trim()}`, "unclear");
      throw new AgentCliError(`the worker started as ${started.shortId} and was stopped again: ${why}`, "none");
    },

    snapshot(): unknown {
      return list();
    },

    liveState(snapshot: unknown, sessionId: string): LiveWorker {
      return claudeLiveState(snapshot as ClaudeSession[], sessionId);
    },

    findByName(snapshot: unknown, worker: { name: string; repo: string; startedAt: string }): string | null {
      const since = Date.parse(worker.startedAt) - 5000;
      const found = (snapshot as ClaudeSession[]).find((s) => s.kind !== "interactive" && s.name === worker.name && s.cwd === worker.repo && (s.startedAt ?? 0) >= since);
      return found?.sessionId ?? null;
    },

    send(sessionId: string, cwd: string, message: string, launchEnv: NodeJS.ProcessEnv): void {
      stop(sessionId);
      const r = run(["--bg", "--resume", sessionId, "--", message], { cwd, env: launchEnv });
      const resumed = r.status === 0 ? parseBackgrounded(r.stdout) : null;
      if (resumed === null) throw launchFailure("continuing the worker", r, cwd);
      if (resumed.copyOf !== null || !sessionId.startsWith(resumed.shortId)) {
        // The message went to a copy, which nobody tracks. End it; the worker itself is untouched.
        run(["stop", resumed.shortId]);
        throw new AgentCliError(`claude started a copy (${resumed.shortId}) instead of continuing ${sessionId}; the copy was stopped and the message did not arrive`);
      }
    },

    stop,

    openHint(worker: { sessionId: string; name: string; repo: string }): string[] {
      return [
        `VS Code: open the Claude Code panel in a window on ${worker.repo}, open the session list and choose "${worker.name}".`,
        `Terminal: cd ${worker.repo} && claude --resume ${worker.sessionId}`,
      ];
    },

    lastActivity(sessionId: string, cwd: string): number | null {
      const path = claudeLogPath(sessionId, cwd);
      return existsSync(path) ? statSync(path).mtimeMs : null;
    },
  };
}
