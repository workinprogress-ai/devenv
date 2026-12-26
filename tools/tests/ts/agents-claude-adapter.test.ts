// The Claude Code adapter: its table of states, and its calls to the CLI,
// checked against the stand-in.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AgentCliError, adapterFor } from "../../lib/domain/agents/adapter.ts";
import { attachReference, claudeAdapter, claudeLiveState, claudeLogPath, parseBackgrounded, parseSessions, withAttached, type ClaudeSession } from "../../lib/domain/agents/claude-adapter.ts";
import { installClaudeStub, type ClaudeStub } from "./harness/agent-cli-stub.ts";

vi.setConfig({ testTimeout: 60_000 });

const SID = "e29ed96f-486c-4a58-aa6c-01bed2684bed";
const bg = (over: Partial<ClaudeSession>): ClaudeSession => ({ id: "e29ed96f", kind: "background", sessionId: SID, name: "w", ...over });

describe("claudeLiveState: every row of the state table", () => {
  const rows: [string, ClaudeSession[], string, boolean][] = [
    ["working", [bg({ pid: 1, status: "busy", state: "working" })], "working", true],
    ["finished", [bg({ pid: 1, status: "idle", state: "done" })], "idle", true],
    ["ended its turn with a question or a problem", [bg({ pid: 1, status: "idle", state: "blocked" })], "idle", true],
    ["question dialog open", [bg({ pid: 1, status: "waiting", state: "blocked", waitingFor: "input needed" })], "asking", true],
    ["permission prompt", [bg({ pid: 1, status: "waiting", state: "blocked", waitingFor: "permission prompt" })], "permission", true],
    ["stopped by us", [bg({ state: "stopped" })], "stopped", false],
    ["stopped after it had finished", [bg({ state: "done" })], "stopped", false],
    ["killed, before it restarts", [bg({ state: "working" })], "working", false],
    ["killed, after it restarted", [bg({ pid: 2, status: "busy", state: "working" })], "working", true],
    ["open in the panel", [bg({ state: "stopped" }), { kind: "interactive", sessionId: SID, pid: 9, status: "idle" }], "with-user", false],
    ["open in a terminal while it runs", [bg({ pid: 1, status: "idle", state: "done" }), { kind: "interactive", sessionId: SID, pid: 9, status: "busy" }], "with-user", true],
    ["a status the adapter does not know", [bg({ pid: 1, status: "compacting" })], "working", true],
    ["a null pid", [bg({ pid: null, state: "stopped" })], "stopped", false],
    ["not listed", [bg({ sessionId: "other" })], "missing", false],
  ];
  it.each(rows)("%s", (_name, sessions, state, hasProcess) => {
    const live = claudeLiveState(sessions, SID);
    expect(live.state).toBe(state);
    expect(live.hasProcess).toBe(hasProcess);
  });

  it("keeps the CLI's own words as the detail", () => {
    expect(claudeLiveState([bg({ pid: 1, status: "waiting", state: "blocked", waitingFor: "input needed" })], SID).detail).toBe("waiting, blocked, input needed");
  });
});

describe("sessions the user has attached to", () => {
  it("reads the reference from the command line of claude attach only", () => {
    expect(attachReference(["claude", "attach", "abc", ""])).toBe("abc");
    expect(attachReference(["node", "/opt/bin/claude", "attach", "abc"])).toBe("abc");
    for (const other of [["bash", "-c", "claude attach abc"], ["claude", "agents"], ["vim", "claude", "notes"], ["claude", "attach"], [""]]) expect(attachReference(other)).toBeNull();
  });

  it("matches an ID, the start of one, and a part of the name", () => {
    const sessions = [bg({ id: "zz11", pid: 1, name: "run-a-plan-41", status: "idle" })];
    for (const ref of [SID, SID.slice(0, 8), "zz11", "plan-41"]) expect(withAttached(sessions, [{ reference: "other", pid: 6 }, { reference: ref, pid: 7 }], SID)).toMatchObject({ state: "with-user", hasProcess: true, userPid: 7 });
    expect(withAttached(sessions, [{ reference: "other", pid: 6 }], SID).state).toBe("idle");
    expect(withAttached([], [{ reference: SID, pid: 6 }], SID).state).toBe("missing");
  });
});

describe("output parsing", () => {
  it("reads the ID of a start and of a continued session", () => {
    expect(parseBackgrounded("backgrounded · bb38cac5 · orch4-a1\n  claude agents")).toEqual({ shortId: "bb38cac5", copyOf: null });
    expect(parseBackgrounded("note: woke session e29ed96f with its saved options (--name).\nbackgrounded · e29ed96f · orch4-c1")).toEqual({ shortId: "e29ed96f", copyOf: null });
    expect(parseBackgrounded("error: nope")).toBeNull();
  });

  it("recognizes the copy a wrong resume makes", () => {
    const alive = "note: session e29ed96f is already running in the background, so this started a copy as a288d048. `claude attach e29ed96f` opens the original.\nbackgrounded · a288d048";
    expect(parseBackgrounded(alive)).toEqual({ shortId: "a288d048", copyOf: "e29ed96f" });
    const flags = "note: session e29ed96f keeps its own saved options, so the flags you passed started a copy as caae3b05.\nbackgrounded · caae3b05";
    expect(parseBackgrounded(flags)?.copyOf).not.toBeNull();
  });

  it("refuses a listing that is not a JSON list", () => {
    expect(() => parseSessions("oops")).toThrow(AgentCliError);
    expect(() => parseSessions("{}")).toThrow(/list/);
  });

  it("derives the log path from the folder", () => {
    expect(claudeLogPath("abc", "/workspaces/devenv/repos/my.repo", { CLAUDE_CONFIG_DIR: "/cfg" })).toBe("/cfg/projects/-workspaces-devenv-repos-my-repo/abc.jsonl");
  });
});

describe("the adapter against the stand-in CLI", () => {
  let dir = "";
  let stub: ClaudeStub;
  const saved = { PATH: process.env["PATH"], CLAUDE_CONFIG_DIR: process.env["CLAUDE_CONFIG_DIR"] };
  const adapter = claudeAdapter();
  const start = (attended = true): string =>
    adapter.start({ name: "run-w1", cwd: dir, prompt: "BRIEF --not-a-flag", model: "small", effort: "", attended, launchEnv: { ...process.env, MARK: "1" }, settingsEnv: { DEVENV_AGENT_WORKER: "w1" } }).sessionId;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "claude-adapter-"));
    stub = installClaudeStub(dir);
    Object.assign(process.env, stub.env());
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("is what adapterFor returns for claude, and nothing else has an adapter", () => {
    expect(adapterFor("claude").cli).toBe("claude");
    expect(() => adapterFor("vim")).toThrow(AgentCliError);
    expect(adapter.version()).toBe("9.9.9");
  });

  it("starts a worker without the hidden copy of the repo, with the settings environment, and returns the full ID", () => {
    const sessionId = start();
    expect(sessionId).toMatch(/^[0-9a-f]{8}-0000-4000-8000-000000000000$/);
    const call = stub.calls().find((c) => c.args.includes("--name"))!;
    expect(call.cwd).toBe(dir);
    expect(call.args.slice(0, 5)).toEqual(["--bg", "--name", "run-w1", "--permission-mode", "auto"]);
    expect(JSON.parse(call.args[call.args.indexOf("--settings") + 1]!)).toEqual({ worktree: { bgIsolation: "none" }, env: { DEVENV_AGENT_WORKER: "w1" } });
    expect(call.args.slice(-4)).toEqual(["--model", "small", "--", "BRIEF --not-a-flag"]);
    expect(call.args).not.toContain("--disallowedTools");
    expect(call.args).not.toContain("--effort");
    expect(adapter.liveState(adapter.snapshot(), sessionId).state).toBe("working");
  });

  it("gives an unattended worker no question dialog", () => {
    start(false);
    const args = stub.calls().find((c) => c.args.includes("--name"))!.args;
    expect(args.slice(args.indexOf("--disallowedTools"), args.indexOf("--disallowedTools") + 3)).toEqual(["--disallowedTools", "AskUserQuestion", "--"]);
  });

  it("explains an untrusted folder", () => {
    stub.setUntrusted(true);
    expect(() => start()).toThrow(/does not trust .* agent-trust /s);
  });

  it("sends by stopping first and resuming by the full ID with no other flag", () => {
    const sessionId = start();
    stub.patch(sessionId, (s) => { s.status = "idle"; s.state = "done"; });
    adapter.send(sessionId, dir, "[orchestrator] go on", process.env);
    const calls = stub.calls().map((c) => c.args);
    const stopAt = calls.findIndex((a) => a[0] === "stop");
    const resumeAt = calls.findIndex((a) => a.includes("--resume"));
    expect(stopAt).toBeGreaterThan(-1);
    expect(resumeAt).toBeGreaterThan(stopAt);
    expect(calls[resumeAt]).toEqual(["--bg", "--resume", sessionId, "--", "[orchestrator] go on"]);
    const session = stub.sessions().find((s) => s.sessionId === sessionId)!;
    expect(session.messages).toEqual(["BRIEF --not-a-flag", "[orchestrator] go on"]);
    expect(stub.sessions()).toHaveLength(1);
  });

  it("stops a killed worker, because it is about to restart, and leaves a retired one alone", () => {
    const sessionId = start();
    stub.patch(sessionId, (x) => { delete x.pid; delete x.status; });
    adapter.stop(sessionId);
    expect(stub.calls().filter((c) => c.args[0] === "stop")).toHaveLength(1);
    expect(stub.sessions()[0]!.state).toBe("stopped");
    adapter.stop("unknown-session");
    expect(stub.calls().filter((c) => c.args[0] === "stop")).toHaveLength(1);
    for (const state of ["done", "blocked", "stopped"]) {
      stub.patch(sessionId, (x) => { x.state = state; });
      stub.setServiceGone(true);
      adapter.stop(sessionId);
    }
    expect(stub.calls().filter((c) => c.args[0] === "stop")).toHaveLength(1);
  });

  it("continues a retired worker under its own ID with the background service gone", () => {
    const sessionId = start();
    stub.patch(sessionId, (x) => { delete x.pid; delete x.status; x.state = "done"; });
    stub.setServiceGone(true);
    adapter.send(sessionId, dir, "go on", process.env);
    expect(stub.sessions()).toHaveLength(1);
    expect(stub.sessions()[0]).toMatchObject({ sessionId, status: "busy" });
  });

  it("ends a started worker that the CLI does not list, instead of leaving it to run unseen", () => {
    const real = join(stub.binDir, "claude");
    const wrapper = join(dir, "wrap");
    mkdirSync(wrapper);
    writeFileSync(join(wrapper, "claude"), `#!/usr/bin/env bash\nif [ "$1" = "agents" ]; then echo broken >&2; exit 1; fi\nexec "${real}" "$@"\n`, { mode: 0o755 });
    process.env["PATH"] = `${wrapper}:${process.env["PATH"]}`;
    expect(() => start()).toThrow(/was stopped again: claude agents --json failed: broken/);
    expect(stub.sessions()[0]!.pid).toBeUndefined();
  });

  it("finds a worker by its name, its repo and its start time", () => {
    const sessionId = start();
    stub.patch(sessionId, (x) => { x.startedAt = Date.parse("2026-01-02T00:00:00Z"); });
    const find = (over: object): string | null => adapter.findByName(adapter.snapshot(), { name: "run-w1", repo: dir, startedAt: "2026-01-02T00:00:00Z", ...over });
    expect(find({})).toBe(sessionId);
    expect(find({ name: "other" })).toBeNull();
    expect(find({ repo: "/else" })).toBeNull();
    expect(find({ startedAt: "2026-01-03T00:00:00Z" })).toBeNull();
  });

  it("stops the copy and fails when the CLI did not continue the session itself", () => {
    const sessionId = start();
    adapter.stop(sessionId);
    // The worker restarts between the stop and the resume, as a killed worker does.
    const real = join(stub.binDir, "claude");
    const wrapper = join(dir, "wrap");
    mkdirSync(wrapper);
    writeFileSync(
      join(wrapper, "claude"),
      `#!/usr/bin/env bash\nif [ "$1" = "--bg" ] && [ "$2" = "--resume" ]; then node -e 'const f=process.argv[1];const s=JSON.parse(require("fs").readFileSync(f));s.sessions[0].pid=77;s.sessions[0].status="busy";require("fs").writeFileSync(f,JSON.stringify(s))' "${join(stub.binDir, "state.json")}"; fi\nexec "${real}" "$@"\n`,
      { mode: 0o755 },
    );
    process.env["PATH"] = `${wrapper}:${process.env["PATH"]}`;
    expect(() => adapter.send(sessionId, dir, "msg", process.env)).toThrow(/started a copy .* did not arrive/s);
    const copy = stub.sessions().find((s) => s.sessionId !== sessionId)!;
    expect(copy.pid).toBeUndefined();
  });

  it("reads the last activity from the session log, or null without one", () => {
    expect(adapter.lastActivity("abc", "/some/repo")).toBeNull();
    const log = claudeLogPath("abc", "/some/repo");
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, "{}\n");
    expect(adapter.lastActivity("abc", "/some/repo")).toBeGreaterThan(Date.now() - 60_000);
  });

  it("reads the model in use from the last real answer in the log", () => {
    const log = claudeLogPath("abc", "/some/repo");
    mkdirSync(dirname(log), { recursive: true });
    const answer = (model: string, minute: number, over: object = {}): string => JSON.stringify({ type: "assistant", timestamp: `2026-01-01T00:0${minute}:00Z`, effort: "high", message: { model, content: [] }, ...over });
    expect(adapter.modelInUse("abc", "/some/repo")).toBeNull();
    writeFileSync(log, `${JSON.stringify({ type: "user", message: { content: "x" } })}\n`);
    expect(adapter.modelInUse("abc", "/some/repo")).toBeNull();
    const after = [answer("side", 3, { isSidechain: true }), answer("<synthetic>", 4), JSON.stringify({ type: "request", blob: `é"assistant"${"x".repeat(700_000)}` }), '{"type":"assistant","mess'];
    writeFileSync(log, [answer("old", 1), answer("new", 2), ...after].join("\n"));
    expect(adapter.modelInUse("abc", "/some/repo")).toEqual({ model: "new", effort: "high", at: Date.parse("2026-01-01T00:02:00Z") });
  });

  it("finds the last message the user typed, not what tools and commands wrote", () => {
    const log = claudeLogPath("abc", "/some/repo");
    mkdirSync(dirname(log), { recursive: true });
    const said = (content: unknown, minute: number, over: object = {}): string => JSON.stringify({ type: "user", timestamp: `2026-01-01T00:0${minute}:00Z`, message: { role: "user", content }, ...over });
    const others = [said("[orchestrator] go on", 3), said('[user, relayed] "yes"', 3), said("<command-name>/exit</command-name>", 4), said("caveat", 5, { isMeta: true }), said([{ type: "tool_result", content: "x" }], 6), said("sub agent", 7, { isSidechain: true }), said("This session is being continued", 8, { isCompactSummary: true }), said([{ type: "text", text: "[Request interrupted by user for tool use]" }], 9), said("[worker finding] Worker x found: y", 9)];
    writeFileSync(log, `${[said("DEVENV WORKER BRIEF v1\nrun: x", 1), ...others].join("\n")}\n`);
    expect(adapter.lastUserMessage("abc", "/some/repo")).toBeNull();
    writeFileSync(log, `${[said([{ type: "text", text: "take A" }], 2), ...others].join("\n")}\n`);
    expect(adapter.lastUserMessage("abc", "/some/repo")).toBe(Date.parse("2026-01-01T00:02:00Z"));
  });

  it("names both ways to open a session", () => {
    const hint = adapter.openHint({ sessionId: SID, name: "run-w1", repo: "/repos/my app" }, { DEVENV_AGENT_RUN: "r" });
    expect(hint[0]).toMatch(/Claude Code panel .* "run-w1"/);
    expect(hint[1]).toBe(`Terminal: cd '/repos/my app' && DEVENV_AGENT_RUN=r claude --resume ${SID}`);
  });
});
