// agent-next and agent-open --terminal in a real terminal: which worker opens, and
// the claim that keeps other tools away while the user has it open.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { agentFixture, RUN, type AgentFixture } from "./harness/agent-fixture.ts";

vi.setConfig({ testTimeout: 60_000 });

let f: AgentFixture;
beforeEach(() => {
  f = agentFixture();
});
afterEach(() => f.remove());

/** A worker whose turn is over with a question. */
const asks = (number: number): string => {
  const worker = `plan-app-${number}`;
  f.start(`acme/app#${number}`);
  f.tool("agent-report", ["--state", "question", "--question", "quick: A or B?", "--summary", "It went well."], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: worker });
  f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "idle"; s.state = "blocked"; });
  return worker;
};
const stateOf = (worker: string): string => (JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: { worker: string; state: string }[] }).workers.find((w) => w.worker === worker)!.state;
const look = (args: string[] = []): { events: { worker: string; event: string }[] } => JSON.parse(f.tool("agent-wait", ["--run", RUN, "--interval", "0.2", "--timeout", "1", ...args]).stdout);
const LEAVE = "\x1a";
const only = (worker: string): string[] => ["--run", RUN, "--worker", worker, "--terminal"];

describe("agent-next", () => {
  it("opens the one that has waited longest and ends; one left without an answer comes last", async () => {
    asks(41);
    asks(42);
    for (const worker of ["plan-app-41", "plan-app-42", "plan-app-41"]) {
      const t = f.terminal("agent-next", ["--run", RUN]);
      await t.until(new RegExp(`${worker} \\(acme/app#\\d+, /devenv-plan\\)\\. Leave with Ctrl\\+Z[\\s\\S]*attached`));
      t.type(LEAVE);
      expect((await t.ended()).status).toBe(0);
      expect(f.record(worker)).toMatchObject({ claim: "", leftAt: expect.stringMatching(/^2/) as string });
    }
  });

  it("gives two terminals two workers, and frees the worker of a terminal that was closed", async () => {
    asks(41);
    asks(42);
    const one = f.terminal("agent-next", ["--run", RUN]);
    await one.until(/plan-app-41 \(acme[\s\S]*attached/);
    const two = f.terminal("agent-next", ["--run", RUN]);
    await two.until(/plan-app-42 \(acme[\s\S]*attached/);
    // Closing the terminal hangs up on everything in it.
    one.kill("SIGKILL");
    await one.ended();
    await vi.waitFor(() => expect(stateOf("plan-app-41")).toBe("idle"), { timeout: 10_000, interval: 300 });
    two.type(LEAVE);
    await two.ended();
  });

  it("says so when nobody waits, passes over workers that are busy, and refuses agents", async () => {
    f.start("acme/app#43");
    const t = await f.terminal("agent-next", []).ended();
    expect([t.status, t.raw.trim()]).toEqual([0, "Nobody waits for you."]);
    expect(f.tool("agent-next", ["--run", RUN]).status).toBe(3);
    for (const gone of [["--stay"], ["--worker", "plan-app-43"]]) expect((await f.terminal("agent-next", ["--run", RUN, ...gone]).ended()).status).toBe(2);
  });

  it("hands one worker over to VS Code and ends, passing by one that a dialog keeps", async () => {
    asks(41);
    asks(42);
    f.stub.patch(f.record("plan-app-41").sessionId, (s) => { s.status = "waiting"; s.waitingFor = "input needed"; });
    const { status, raw } = await f.terminal("agent-next", ["--run", RUN, "--vscode"]).ended();
    expect(status).toBe(0);
    expect(raw).toMatch(/plan-app-42 \(acme\/app#42, \/devenv-plan\):[\s\S]*not opened in a tab[\s\S]*choose "run-a-plan-app-42"/);
    expect([f.record("plan-app-41").heldSince, f.record("plan-app-42").heldSince === ""]).toEqual(["", false]);
    expect(f.record("plan-app-42").claim).toBe("");
    expect(f.stub.sessions().find((s) => s.name === "run-a-plan-app-42")!.pid).toBeUndefined();
    const refused = await f.terminal("agent-next", ["--run", RUN, "--vscode"]).ended();
    expect([refused.status, refused.raw]).toEqual([3, expect.stringMatching(/None of the workers that wait/)]);

    // The tool has ended, so agent-wait notes the session, and that it is gone.
    const rec = f.record("plan-app-42");
    const tab = spawn("sleep", ["60"]);
    f.stub.add({ id: "", sessionId: rec.sessionId, name: rec.name, cwd: f.repo, kind: "interactive", pid: tab.pid!, status: "idle" });
    look(["--handled", "plan-app-41", "--handled", "plan-app-42"]);
    look(["--handled", "plan-app-41", "--handled", "plan-app-42"]);
    expect(f.record("plan-app-42").userProcess).toMatch(new RegExp(`^${tab.pid} `));
    await new Promise((resolve) => { tab.once("close", resolve); tab.kill(); });
    f.stub.remove("interactive");
    // It takes two looks that agree; the wait ends as soon as it has them.
    expect(look(["--timeout", "20"]).events).toMatchObject([{ worker: "plan-app-42", event: "user-left" }]);
  });
});

describe("agent-open --terminal", () => {
  it("lets the orchestrator go on with a finished worker as soon as the user has left it", async () => {
    const worker = asks(41);
    f.tool("agent-report", ["--state", "done", "--result", "Finished.", "--summary", "It went well."], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: worker });
    const t = f.terminal("agent-open", only(worker));
    await t.until(/attached/);
    look();
    const stop = f.tool("agent-stop", ["--run", RUN, "--worker", worker]);
    expect([stop.status, stop.stderr]).toEqual([3, expect.stringMatching(/open in a terminal\. Leave with Ctrl\+Z|the user has worker plan-app-41 open/)]);
    expect(look(["--handled", worker]).events).toEqual([]);
    t.type(LEAVE);
    await t.ended();
    expect(look().events).toMatchObject([{ worker, event: "user-left", detail: expect.stringMatching(/its report 2 still says/) as string }]);
    expect(f.tool("agent-stop", ["--run", RUN, "--worker", worker]).status).toBe(0);
  });

  it("notices a session that the user opened without a tool", async () => {
    const worker = asks(41);
    look();
    const leave = await f.attach(f.record(worker).sessionId);
    look(["--handled", worker]);
    expect(f.record(worker)).toMatchObject({ userSince: expect.stringMatching(/^2/) as string, userProcess: expect.stringMatching(/^\d+ /) as string });
    expect(f.tool("agent-stop", ["--run", RUN, "--worker", worker]).stderr).toMatch(/open in a terminal\. Leave with Ctrl\+Z/);
    await leave();
    expect(look().events).toMatchObject([{ worker, event: "user-left" }]);
  });

  it("keeps the orchestrator's tools and other terminals away while a worker is open", async () => {
    const worker = asks(41);
    const t = f.terminal("agent-open", only(worker));
    await t.until(/attached/);
    expect(stateOf(worker)).toBe("with-user");
    for (const [tool, args] of [["agent-send", ["--message", "x"]], ["agent-open", []], ["agent-stop", []], ["agent-model", ["--model", "x"]]] as const) {
      expect([tool, f.tool(tool, ["--run", RUN, "--worker", worker, ...args]).status]).toEqual([tool, 3]);
    }
    const second = await f.terminal("agent-open", only(worker)).ended();
    expect(second.status).toBe(3);
    expect(second.raw).toMatch(/is open in another terminal/);
    t.type(LEAVE);
    expect((await t.ended()).status).toBe(0);
    expect(f.tool("agent-send", ["--run", RUN, "--worker", worker, "--message", "x"]).status).toBe(0);
  });

  it("says so when a worker cannot be opened, and refuses agents", async () => {
    const worker = asks(41);
    const t = f.terminal("agent-open", only(worker));
    await t.until(/attached/);
    t.type("x");
    const failed = await t.ended();
    expect(failed.status).toBe(1);
    expect(failed.raw).toMatch(/exit code 7 for worker plan-app-41/);
    f.tool("agent-stop", ["--run", RUN, "--all"]);
    expect((await f.terminal("agent-open", only(worker)).ended()).raw).toMatch(/was ended with agent-stop/);
    expect(f.tool("agent-open", only(worker)).status).toBe(3);
    expect(f.tool("agent-open", [...only(worker), "--vscode"]).status).toBe(2);
  });

  it("tells the orchestrator at once when the user has typed something and leaves", async () => {
    const worker = asks(41);
    expect(look()).toMatchObject({ events: [{ event: "report" }] });
    const t = f.terminal("agent-open", only(worker));
    await t.until(/attached/);
    t.type("a");
    await t.until(/typed/);
    expect(look(["--handled", `${worker}:1`]).events).toEqual([]);
    // The worker works on what they wrote.
    f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "busy"; s.state = "working"; });
    expect(look().events).toMatchObject([{ worker, event: "user-active" }]);
    expect(look(["--handled", worker]).events).toEqual([]);
    f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "idle"; });
    t.type(LEAVE);
    await t.ended();
    expect(look()).toMatchObject({ events: [{ worker, event: "user-left" }] });
  });
});
