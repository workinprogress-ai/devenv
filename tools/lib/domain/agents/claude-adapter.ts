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
// - A session the user has opened with `claude attach` looks like any other in
//   that listing. The process `claude attach <reference>` is the sign. A session
//   opened from inside the `claude agents` view leaves no sign that names it.
// - A killed worker has no process for a few seconds and then restarts by
//   itself; until then it is listed as "working" without a pid, and `claude
//   stop` prevents that restart.
// - Claude Code ends the process of a worker that was idle for about an hour, and
//   its background service exits when no worker is left. `claude stop` and
//   `claude rm` then fail with "No session matching" or "couldn't confirm"; a
//   resume starts the service again and continues the session under its own ID.
// - Trust is `projects[<folder>].hasTrustDialogAccepted` in .claude.json, for the
//   exact folder. Every Claude Code process changes that file under the lock
//   folder .claude.json.lock: read again, change, replace through a rename.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { bashQuote } from "../../core/shell-quote.ts";
import { AgentCliError, type AgentAdapter, type LiveWorker, type ModelInUse, type SessionOptions, type StartRequest } from "./adapter.ts";

const BIN = "claude";
const STOP_WAIT_MS = 15_000;
const CALL_TIMEOUT_MS = 90_000;
/** Claude Code holds its settings lock for milliseconds, and takes over one that a crash left behind. */
const LOCK_WAIT_MS = 10_000;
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

const vscodeLink = (sessionId: string): string => `vscode://anthropic.claude-code/open?session=${encodeURIComponent(sessionId)}`;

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
  const interactive = mine.filter((s) => s.kind === "interactive");
  if (interactive.length > 0) {
    const pid = interactive.find((s) => typeof s.pid === "number")?.pid;
    return { state: "with-user", detail: "open in an interactive session", hasProcess, ...(typeof pid === "number" ? { userPid: pid } : {}), ...(mine.some((s) => s.status === "busy") ? { inTurn: true as const } : {}) };
  }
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

/** What `claude attach <reference>` was called with; null for any other command line. */
export function attachReference(cmdline: string[]): string | null {
  // The CLI can also run as a script, behind its interpreter.
  const at = cmdline.slice(0, 2).findIndex((a) => basename(a) === BIN);
  return at !== -1 && cmdline[at + 1] === "attach" ? (cmdline[at + 2] ?? null) : null;
}

export interface Attached {
  reference: string;
  pid: number;
}

/** All running `claude attach` calls that use this configuration folder. */
function attachedNow(): Attached[] {
  if (!existsSync("/proc")) return [];
  const read = (pid: string, file: string): string[] | null => {
    try {
      return readFileSync(`/proc/${pid}/${file}`, "utf8").split("\0");
    } catch {
      return null;
    }
  };
  const config = `CLAUDE_CONFIG_DIR=${process.env["CLAUDE_CONFIG_DIR"] ?? ""}`;
  return readdirSync("/proc").flatMap((pid) => {
    if (!/^\d+$/.test(pid)) return [];
    const reference = attachReference(read(pid, "cmdline") ?? []);
    if (reference === null || reference === "") return [];
    const env = read(pid, "environ");
    // An environment that cannot be read counts as this one: better to hold a message back than to disturb the user.
    if (env !== null && (env.find((e) => e.startsWith("CLAUDE_CONFIG_DIR=")) ?? "CLAUDE_CONFIG_DIR=") !== config) return [];
    return [{ reference, pid: Number(pid) }];
  });
}

/** Like claudeLiveState, with the sessions that the user has attached to. A reference is an ID, the start of one, or a part of the name. */
export function withAttached(sessions: ClaudeSession[], attached: Attached[], sessionId: string): LiveWorker {
  const live = claudeLiveState(sessions, sessionId);
  if (live.state === "missing" || live.state === "with-user") return live;
  const mine = sessions.filter((s) => s.sessionId === sessionId);
  const own = attached.find(({ reference: ref }) => sessionId.startsWith(ref) || mine.some((s) => s.id === ref || (s.name ?? "").includes(ref)));
  return own === undefined ? live : { ...live, state: "with-user", detail: `open in a terminal of the user (${live.detail})`, userPid: own.pid, inTerminal: true, ...(live.state === "working" ? { inTurn: true as const } : {}) };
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
    return new AgentCliError(`Claude Code does not trust ${cwd} yet. The user trusts it in a terminal with: agent-trust ${bashQuote(cwd)}. Then start the worker again.`, "none");
  }
  return new AgentCliError(`${what} failed: ${text === "" ? "no output" : text}`);
}

/** Folder of a session's log: the config folder, then the working folder with every non-alphanumeric character as a dash. */
export function claudeLogPath(sessionId: string, cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const config = env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude");
  return join(config, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${sessionId}.jsonl`);
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** A log can grow to many megabytes, and one entry can hold a whole request. */
const LOG_CHUNK = 256 * 1024;
const LOG_LOOKBACK = 8 * 1024 * 1024;

/** The complete lines at the end of a file, newest first, back to `limit` bytes. */
function* linesFromEnd(path: string, limit: number): Generator<string> {
  const fd = openSync(path, "r");
  try {
    let at = fstatSync(fd).size;
    const stopAt = Math.max(0, at - limit);
    let rest = Buffer.alloc(0);
    while (at > stopAt) {
      const size = Math.min(LOG_CHUNK, at - stopAt);
      const chunk = Buffer.alloc(size);
      at -= size;
      readSync(fd, chunk, 0, size, at);
      let text = Buffer.concat([chunk, rest]);
      for (let nl = text.lastIndexOf(10); nl !== -1; nl = text.lastIndexOf(10)) {
        yield text.subarray(nl + 1).toString("utf8");
        text = text.subarray(0, nl);
      }
      rest = text;
    }
    if (at === 0) yield rest.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** The entries of a session log with one of the types, newest first. */
function* entriesFromEnd(path: string, type: string): Generator<Json> {
  if (!existsSync(path)) return;
  for (const line of linesFromEnd(path, LOG_LOOKBACK)) {
    if (!line.includes(`"${type}"`)) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a line that is still being written
    }
    if (isObject(entry) && entry["type"] === type && entry["isSidechain"] !== true && isObject(entry["message"])) yield entry;
  }
}

/** What the CLI or the agent-* tools put into a session in the user's place. */
const NOT_TYPED = /^\s*(\[Request interrupted by user|<[a-z-]+>|\[orchestrator\]|\[user, relayed|\[worker finding\]|DEVENV WORKER BRIEF)/;

/** Time of the last message the user typed. Tool results, commands of the CLI and the tools' own messages do not count. */
export function userMessageFromLog(path: string): number | null {
  for (const entry of entriesFromEnd(path, "user")) {
    if (entry["isMeta"] === true || entry["isCompactSummary"] === true) continue;
    const content = (entry["message"] as Json)["content"];
    const texts = typeof content === "string" ? [content] : Array.isArray(content) ? content.filter(isObject).filter((c) => c["type"] === "text").map((c) => String(c["text"])) : [];
    if (texts.some((t) => t.trim() !== "" && !NOT_TYPED.test(t))) return Date.parse(String(entry["timestamp"])) || null;
  }
  return null;
}

/** The model of the last answer in a session log. Answers that the CLI wrote itself, such as an error, name no real model. */
export function modelFromLog(path: string): ModelInUse | null {
  for (const entry of entriesFromEnd(path, "assistant")) {
    const model = (entry["message"] as Json)["model"];
    if (typeof model !== "string" || model === "" || model.startsWith("<")) continue;
    return { model, effort: typeof entry["effort"] === "string" ? entry["effort"] : "", at: Date.parse(String(entry["timestamp"])) || 0 };
  }
  return null;
}

/** Claude Code's settings file, where the user's trust in folders is recorded. */
export function claudeSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  const path = join(env["CLAUDE_CONFIG_DIR"] ?? homedir(), ".claude.json");
  return existsSync(path) ? realpathSync(path) : path;
}

function readSettings(path: string): Json {
  if (!existsSync(path)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new AgentCliError(`cannot read ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isObject(raw) || (raw["projects"] !== undefined && !isObject(raw["projects"]))) throw new AgentCliError(`${path} does not have the expected content`);
  return raw;
}

function untrustedFolders(folders: string[]): string[] {
  const projects = (readSettings(claudeSettingsPath())["projects"] ?? {}) as Json;
  return folders.filter((f) => {
    const project = projects[f];
    return !isObject(project) || project["hasTrustDialogAccepted"] !== true;
  });
}

function trustFolders(folders: string[]): void {
  const path = claudeSettingsPath();
  const lock = `${path}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (Date.now() >= deadline) throw new AgentCliError(`${lock} has been held for ${LOCK_WAIT_MS / 1000} s; try again in a moment`);
      sleep(20);
    }
  }
  const draft = `${path}.tmp.${process.pid}.agent-trust`;
  try {
    const settings = readSettings(path);
    const projects = (settings["projects"] ??= {}) as Json;
    for (const f of folders) projects[f] = { ...(isObject(projects[f]) ? projects[f] : {}), hasTrustDialogAccepted: true };
    writeFileSync(draft, JSON.stringify(settings, null, 2), { mode: existsSync(path) ? statSync(path).mode & 0o777 : 0o600 });
    renameSync(draft, path);
  } finally {
    rmSync(draft, { force: true });
    rmdirSync(lock);
  }
}

interface ClaudeSnapshot {
  sessions: ClaudeSession[];
  attached: Attached[];
}

export function claudeAdapter(): AgentAdapter {
  const list = (): ClaudeSession[] => {
    const r = run(["agents", "--json", "--all"]);
    if (r.status !== 0) throw new AgentCliError(`claude agents --json failed: ${r.stderr.trim()}`);
    return parseSessions(r.stdout);
  };

  const stop = (sessionId: string): void => {
    const live = claudeLiveState(list(), sessionId);
    // Nothing to stop. A killed worker still counts as working here, because it would restart.
    if (live.state === "missing" || live.state === "stopped") return;
    const r = run(["stop", sessionId]);
    if (r.status !== 0) throw new AgentCliError(`claude stop ${sessionId} failed: ${`${r.stderr}${r.stdout}`.trim()}`);
    const deadline = Date.now() + STOP_WAIT_MS;
    while (claudeLiveState(list(), sessionId).hasProcess) {
      if (Date.now() >= deadline) throw new AgentCliError(`session ${sessionId} still has a process ${STOP_WAIT_MS / 1000} s after claude stop`);
      sleep(300);
    }
  };

  const sessionArgs = (o: SessionOptions): string[] => [
    ...["--name", o.name, "--permission-mode", "auto"],
    ...["--settings", JSON.stringify({ worktree: { bgIsolation: "none" }, env: o.settingsEnv })],
    ...(o.model === "" ? [] : ["--model", o.model]),
    ...(o.effort === "" ? [] : ["--effort", o.effort]),
    ...(o.attended ? [] : ["--disallowedTools", "AskUserQuestion"]),
  ];

  /** Steps before a launch: when one fails, no message has gone out and no session has begun. */
  const prepare = <T>(steps: () => T): T => {
    try {
      return steps();
    } catch (e) {
      throw e instanceof AgentCliError ? new AgentCliError(e.message, "none") : e;
    }
  };

  /** Start a background session and find out its full ID. */
  const launch = (what: string, args: string[], o: SessionOptions): { sessionId: string } => {
    const r = run(args, { cwd: o.cwd, env: o.launchEnv });
    const started = r.status === 0 ? parseBackgrounded(r.stdout) : null;
    if (started === null) throw launchFailure(what, r, o.cwd);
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
  };

  return {
    cli: "claude",

    version(): string {
      const r = run(["--version"]);
      if (r.status !== 0) throw new AgentCliError(`claude --version failed: ${r.stderr.trim()}`);
      return r.stdout.trim().split(/\s+/)[0] ?? "";
    },

    start(req: StartRequest): { sessionId: string } {
      // "--" ends the options: --disallowedTools takes a list and would swallow the prompt.
      return launch("starting the worker", ["--bg", ...sessionArgs(req), "--", req.prompt], req);
    },

    changeModel(sessionId: string, req: StartRequest): { sessionId: string } {
      const before = prepare(() => {
        const ids = new Set(list().map((s) => s.sessionId));
        stop(sessionId);
        return ids;
      });
      // Any option makes this a copy with the whole conversation, under a new ID and with
      // none of the old options. The message has to go with it: a copy made without one is
      // not saved, and its first message can end up in yet another copy.
      try {
        return launch("changing the model", ["--bg", "--resume", sessionId, ...sessionArgs(req), "--", req.prompt], req);
      } catch (e) {
        if (!(e instanceof AgentCliError) || e.leftover === "none") throw e;
        // The copy can run although the call failed. It has the message, so it is the worker from now on.
        for (let attempt = 0; attempt < 5; attempt++) {
          if (attempt > 0) sleep(500);
          let copy: ClaudeSession | undefined;
          try {
            copy = list().find((s) => s.kind !== "interactive" && s.name === req.name && s.sessionId !== undefined && !before.has(s.sessionId));
          } catch {
            throw new AgentCliError(e.message, "unclear");
          }
          if (copy?.sessionId !== undefined && copy.pid !== undefined) return { sessionId: copy.sessionId };
          if (copy?.sessionId !== undefined && attempt === 4) {
            // It ended at once, so nobody works on the message there. The old session goes on.
            stop(copy.sessionId);
            run(["rm", copy.sessionId]);
          }
        }
        throw new AgentCliError(e.message, e.leftover === "look" ? "none" : "unclear");
      }
    },

    forget: (sessionId: string): void => void run(["rm", sessionId]),

    snapshot(): ClaudeSnapshot {
      return { sessions: list(), attached: attachedNow() };
    },

    liveState(snapshot: unknown, sessionId: string): LiveWorker {
      const { sessions, attached } = snapshot as ClaudeSnapshot;
      return withAttached(sessions, attached, sessionId);
    },

    findByName(snapshot: unknown, worker: { name: string; repo: string; startedAt: string }): string | null {
      const since = Date.parse(worker.startedAt) - 5000;
      const found = (snapshot as ClaudeSnapshot).sessions.find((s) => s.kind !== "interactive" && s.name === worker.name && s.cwd === worker.repo && (s.startedAt ?? 0) >= since);
      return found?.sessionId ?? null;
    },

    send(sessionId: string, cwd: string, message: string, launchEnv: NodeJS.ProcessEnv): void {
      prepare(() => stop(sessionId));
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

    attach(sessionId: string, cwd: string): number {
      const r = spawnSync(BIN, ["attach", sessionId], { cwd, stdio: "inherit" });
      if (r.error) throw new AgentCliError(`cannot run ${BIN} attach: ${r.error.message}`);
      return r.status ?? 1;
    },

    leaveHint: "Leave with Ctrl+Z; the worker stays as it is. (/exit shows Claude Code's own list of agents first.)",

    openHint(worker: { sessionId: string; name: string; repo: string }, env: Record<string, string>): string[] {
      // A session that is resumed in a terminal does not get the settings environment of its start.
      const vars = Object.entries(env).map(([k, v]) => `${k}=${bashQuote(v)} `).join("");
      return [
        `VS Code: open the Claude Code panel in a window on ${worker.repo}, open the session list and choose "${worker.name}".`,
        `Terminal: cd ${bashQuote(worker.repo)} && ${vars}claude --resume ${worker.sessionId}`,
      ];
    },

    vscodeHint: (worker): string[] => [
      `In that window, open the Claude Code session list and choose "${worker.name}".`,
      // In a window on another folder the extension finds no such session and starts an empty one.
      `Or, with that window in front, open: ${vscodeLink(worker.sessionId)}`,
    ],

    vscodeLink: (sessionId, window) => `${vscodeLink(sessionId)}&windowId=${window}`,

    vscodeLeaveHint: "Closing the tab ends a turn that is still running.",

    untrusted: untrustedFolders,

    trust: trustFolders,

    lastActivity(sessionId: string, cwd: string): number | null {
      const path = claudeLogPath(sessionId, cwd);
      return existsSync(path) ? statSync(path).mtimeMs : null;
    },

    lastUserMessage: (sessionId: string, cwd: string): number | null => userMessageFromLog(claudeLogPath(sessionId, cwd)),

    modelInUse: (sessionId: string, cwd: string): ModelInUse | null => modelFromLog(claudeLogPath(sessionId, cwd)),
  };
}
