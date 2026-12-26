// harness/agent-cli-stub.ts — a stand-in for the `claude` CLI, for tests of the
// agent adapter and the agent-* tools. It answers the handful of calls the
// adapter makes, with the output shapes of the real CLI, and keeps its sessions
// in a JSON file that a test can read and change. Every call is logged with its
// arguments, folder and the environment variables the tools care about.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface StubSession {
  id: string;
  sessionId: string;
  name: string;
  cwd: string;
  kind: "background" | "interactive";
  startedAt?: number;
  pid?: number;
  status?: string;
  state?: string;
  waitingFor?: string;
  /** What the stub recorded, not printed by `agents --json`. */
  launchArgs?: string[];
  messages?: string[];
}

export interface StubCall {
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface ClaudeStub {
  /** Put this first on PATH. */
  binDir: string;
  sessions(): StubSession[];
  /** Change one session, found by its session ID. */
  patch(sessionId: string, change: (s: StubSession) => void): void;
  /** Add a session the stub did not start itself, such as the user's own open window. */
  add(session: StubSession): void;
  /** Take the sessions of a kind off the list, such as the window that the user has closed. */
  remove(kind: StubSession["kind"]): void;
  calls(): StubCall[];
  /** Make the next start fail the way an untrusted folder does. */
  setUntrusted(on: boolean): void;
  /** Take the background service away, as after an hour without work: `stop` fails until a session is resumed. */
  setServiceGone(on: boolean): void;
  /** Make continuing a session with other options fail. */
  setCopyFails(on: boolean): void;
  /** Make continuing a session with other options work, but print something nobody can read. With `dead`, the copy ends at once. */
  setCopyUnreadable(on: boolean, dead?: boolean): void;
  /** Make `claude agents` fail, as during an update. */
  setListingFails(on: boolean): void;
  /** Environment entries that put the stand-in first on PATH and keep session logs inside the test folder. */
  env(extra?: Record<string, string>): Record<string, string>;
}

const SCRIPT = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname;
const stateFile = path.join(dir, "state.json");
const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
const args = process.argv.slice(2);
const env = {};
for (const [k, v] of Object.entries(process.env)) if (/^(DEVENV_|CLAUDE|PATH$)/.test(k)) env[k] = v;
fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ args, cwd: process.cwd(), env }) + "\n");
const hints = (id) => "  claude agents             list sessions\n  claude attach " + id + "    open in this terminal\n";
const newId = () => { state.counter += 1; return (0xa0000000 + state.counter).toString(16); };
const find = (ref) => state.sessions.find((s) => s.kind === "background" && (s.sessionId === ref || s.id === ref || s.sessionId.startsWith(ref)));

if (args[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
if (args[0] === "agents") {
  if (!args.includes("--json") || !args.includes("--all")) { console.error("claude stub: agents needs --json --all"); process.exit(64); }
  if (state.listingFails) { console.error("listing unavailable"); process.exit(1); }
  console.log(JSON.stringify(state.sessions.map(({ launchArgs, messages, ...s }) => s), null, 2));
  process.exit(0);
}
if (args[0] === "stop") {
  const s = find(args[1]);
  if (state.serviceGone) { console.error("No session matching '" + args[1] + "'. Run 'claude agents' to list running sessions."); process.exit(1); }
  if (!s) { console.error("no session " + args[1]); process.exit(1); }
  delete s.pid; delete s.status; delete s.waitingFor;
  s.state = s.state === "done" ? "done" : "stopped";
  save();
  console.log("stopped " + s.id);
  process.exit(0);
}
if (args[0] === "attach") {
  // Stays open like the real one, until its input ends or it is ended.
  if (!find(args[1])) { console.error("No session matching '" + args[1] + "'."); process.exit(1); }
  process.stdin.on("end", () => process.exit(0));
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  console.log("attached " + args[1]);
  process.stdin.on("data", (d) => {
    // "a": the user types an answer, which is all that reaches the log. Ctrl+Z leaves; "x" fails.
    const s = find(args[1]);
    if (String(d).includes("a")) {
      const log = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", s.cwd.replace(/[^A-Za-z0-9]/g, "-"), s.sessionId + ".jsonl");
      fs.mkdirSync(path.dirname(log), { recursive: true });
      fs.appendFileSync(log, JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { role: "user", content: "my answer" } }) + "\n");
      console.log("typed");
    }
    if (String(d).includes("x")) process.exit(7);
    if (String(d).includes("\x1a")) process.exit(0);
  });
  setTimeout(() => process.exit(9), 60000);
  return;
}
if (args[0] === "rm") {
  if (!find(args[1])) { console.error("No session matching '" + args[1] + "'."); process.exit(1); }
  state.sessions = state.sessions.filter((s) => s !== find(args[1]));
  save();
  process.exit(0);
}
if (args.includes("--bg") && args.includes("--resume") && args.includes("--name")) {
  // Options with a resume: a copy with the conversation, under a new ID.
  const s = find(args[args.indexOf("--resume") + 1]);
  if (!s) { console.error("No conversation found"); process.exit(1); }
  if (state.copyFails) { console.error("model not available"); process.exit(1); }
  const sep = args.indexOf("--");
  if (sep === -1) { console.error("claude stub: a copy without a message is not saved"); process.exit(64); }
  const id = newId();
  const name = args[args.indexOf("--name") + 1];
  state.sessions.push({ id, sessionId: id + "-0000-4000-8000-000000000000", name, cwd: process.cwd(), kind: "background", startedAt: Date.now(), pid: 1000 + state.counter, status: "busy", state: "working", launchArgs: args.slice(0, sep), messages: [...s.messages, args[sep + 1]] });
  save();
  if (state.copyDead) { const c = state.sessions.at(-1); delete c.pid; delete c.status; c.state = "stopped"; save(); }
  if (state.copyUnreadable) { console.log("ok"); process.exit(0); }
  console.log("note: background session " + s.id + " keeps its own saved options, so the flags you passed started a copy as " + id + ".");
  console.log("backgrounded · " + id + " · " + name + "\n" + hints(id));
  process.exit(0);
}
if (args.includes("--bg")) {
  const sep = args.indexOf("--");
  const prompt = sep === -1 ? args[args.length - 1] : args[sep + 1];
  const options = sep === -1 ? args.slice(0, -1) : args.slice(0, sep);
  const resumeAt = options.indexOf("--resume");
  if (resumeAt !== -1) {
    const s = find(options[resumeAt + 1]);
    if (!s) { console.error("No conversation found with session ID " + options[resumeAt + 1]); process.exit(1); }
    const extra = options.filter((o, i) => o !== "--bg" && i !== resumeAt && i !== resumeAt + 1);
    if (s.pid !== undefined || extra.length > 0) {
      const id = newId();
      state.sessions.push({ id, sessionId: id + "-0000-4000-8000-000000000000", name: "", cwd: process.cwd(), kind: "background", startedAt: Date.now(), pid: 1000 + state.counter, status: "busy", state: "working", messages: [prompt] });
      save();
      console.log("note: session " + s.id + " is already running in the background, so this started a copy as " + id + ".");
      console.log("backgrounded · " + id + "\n" + hints(id));
      process.exit(0);
    }
    state.serviceGone = false;
    s.pid = 1000 + (state.counter += 1); s.status = "busy"; s.state = "working";
    s.messages.push(prompt);
    save();
    console.log("note: woke session " + s.id + " with its saved options (--name, --permission-mode, --model).");
    console.log("backgrounded · " + s.id + " · " + s.name + "\n" + hints(s.id));
    process.exit(0);
  }
  if (state.untrusted) { console.error("Workspace not trusted: " + process.cwd()); process.exit(1); }
  const id = newId();
  const name = options[options.indexOf("--name") + 1];
  state.sessions.push({ id, sessionId: id + "-0000-4000-8000-000000000000", name, cwd: process.cwd(), kind: "background", startedAt: Date.now(), pid: 1000 + state.counter, status: "busy", state: "working", launchArgs: options, messages: [prompt] });
  save();
  console.log("backgrounded · " + id + " · " + name + "\n" + hints(id));
  process.exit(0);
}
console.error("claude stub: unexpected call " + JSON.stringify(args));
process.exit(64);
`;

/** Write the stand-in into `dir`/bin and return handles to its state. */
export function installClaudeStub(dir: string): ClaudeStub {
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  const stateFile = join(binDir, "state.json");
  const callsFile = join(binDir, "calls.jsonl");
  const read = (): { counter: number; untrusted: boolean; sessions: StubSession[] } => JSON.parse(readFileSync(stateFile, "utf8"));
  const write = (s: unknown): void => writeFileSync(stateFile, JSON.stringify(s, null, 2));
  write({ counter: 0, untrusted: false, sessions: [] });
  writeFileSync(join(binDir, "claude"), SCRIPT, { mode: 0o755 });
  // Never the real command: it would open windows on the developer's screen.
  writeFileSync(join(binDir, "code"), '#!/bin/sh\necho "$@" >> "$0.calls"\n', { mode: 0o755 });
  return {
    binDir,
    sessions: () => read().sessions,
    patch(sessionId, change) {
      const s = read();
      const found = s.sessions.find((x) => x.sessionId === sessionId && x.kind === "background");
      if (!found) throw new Error(`stub has no session ${sessionId}`);
      change(found);
      write(s);
    },
    add(session) {
      const s = read();
      s.sessions.push(session);
      write(s);
    },
    remove(kind) {
      const s = read();
      write({ ...s, sessions: s.sessions.filter((x) => x.kind !== kind) });
    },
    calls: () => (existsSync(callsFile) ? readFileSync(callsFile, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as StubCall) : []),
    setUntrusted(on) {
      write({ ...read(), untrusted: on });
    },
    setServiceGone(on) {
      write({ ...read(), serviceGone: on });
    },
    setCopyFails(on) {
      write({ ...read(), copyFails: on });
    },
    setCopyUnreadable(on, dead = false) {
      write({ ...read(), copyUnreadable: on, copyDead: dead });
    },
    setListingFails(on) {
      write({ ...read(), listingFails: on });
    },
    env: (extra = {}) => ({ PATH: `${binDir}:${process.env["PATH"] ?? ""}`, CLAUDE_CONFIG_DIR: join(dir, "claude-config"), ...extra }),
  };
}
