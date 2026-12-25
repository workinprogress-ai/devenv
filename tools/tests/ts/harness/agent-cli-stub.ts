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
  calls(): StubCall[];
  /** Make the next start fail the way an untrusted folder does. */
  setUntrusted(on: boolean): void;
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
  if (!s) { console.error("no session " + args[1]); process.exit(1); }
  delete s.pid; delete s.status; delete s.waitingFor;
  s.state = s.state === "done" ? "done" : "stopped";
  save();
  console.log("stopped " + s.id);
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
    calls: () => (existsSync(callsFile) ? readFileSync(callsFile, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as StubCall) : []),
    setUntrusted(on) {
      write({ ...read(), untrusted: on });
    },
    setListingFails(on) {
      write({ ...read(), listingFails: on });
    },
    env: (extra = {}) => ({ PATH: `${binDir}:${process.env["PATH"] ?? ""}`, CLAUDE_CONFIG_DIR: join(dir, "claude-config"), ...extra }),
  };
}
