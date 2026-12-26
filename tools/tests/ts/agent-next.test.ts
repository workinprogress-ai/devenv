// agent-next in a real terminal: the queue, the preview, and the claim that keeps
// other tools away while the user has a worker open.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentFixture, RUN, type AgentFixture } from "./harness/agent-fixture.ts";

vi.setConfig({ testTimeout: 60_000 });

let f: AgentFixture;
beforeEach(() => {
  f = agentFixture();
});
afterEach(() => f.remove());

/** A worker whose turn is over with a question. */
const asks = (number: number): string => {
  const worker = `plan-${number}`;
  f.start(`acme/app#${number}`);
  f.tool("agent-report", ["--state", "question", "--question", "quick: A or B?"], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: worker });
  f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "idle"; s.state = "blocked"; });
  return worker;
};
const stateOf = (worker: string): string => (JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: { worker: string; state: string }[] }).workers.find((w) => w.worker === worker)!.state;
const LEAVE = "\x1a";

describe("agent-next", () => {
  it("opens the one that waits longest, then the next, and does not reopen one by itself", async () => {
    asks(41);
    asks(42);
    const t = f.terminal("agent-next", ["--run", RUN]);
    await t.until(/Next: plan-41 \(acme\/app#41\), question, 1 question, waiting/);
    // Without a key it opens after the preview.
    await t.until(/plan-41 \(acme\/app#41, \/devenv-plan\)\. Leave with Ctrl\+Z[\s\S]*attached/);
    t.type(LEAVE);
    await t.until(/Next: plan-42/);
    expect(f.record("plan-41").leftAt).not.toBe("");
    t.type("\r");
    await t.until(/attached/);
    t.type("a");
    await t.until(/typed/);
    t.type(LEAVE);
    // 42 is answered, although its worker has not said so yet; 41 is only offered.
    await t.until(/1 left without an answer: plan-41\. Enter opens plan-41 again/);
    t.type("\r");
    await t.until(/attached/);
    t.type(LEAVE);
    await t.until(/1 left without an answer/);
    t.type("q");
    expect((await t.ended()).status).toBe(0);
    expect(f.record("plan-41").claim).toBe("");
  });

  it("keeps the orchestrator's tools and other terminals away while a worker is open", async () => {
    const worker = asks(41);
    const t = f.terminal("agent-next", ["--run", RUN, "--worker", worker]);
    await t.until(/attached/);
    expect(stateOf(worker)).toBe("with-user");
    for (const [tool, args] of [["agent-send", ["--message", "x"]], ["agent-open", []], ["agent-stop", []], ["agent-model", ["--model", "x"]]] as const) {
      expect([tool, f.tool(tool, ["--run", RUN, "--worker", worker, ...args]).status]).toEqual([tool, 3]);
    }
    const second = await f.terminal("agent-next", ["--run", RUN, "--worker", worker]).ended();
    expect(second.status).toBe(3);
    expect(second.raw).toMatch(/is open in another terminal/);
    t.type(LEAVE);
    expect((await t.ended()).status).toBe(0);
    expect(f.tool("agent-send", ["--run", RUN, "--worker", worker, "--message", "x"]).status).toBe(0);
  });

  it("gives two terminals two workers, and frees the worker of a terminal that was closed", async () => {
    asks(41);
    asks(42);
    const one = f.terminal("agent-next", ["--run", RUN]);
    await one.until(/plan-41 \(acme[\s\S]*attached/);
    const two = f.terminal("agent-next", ["--run", RUN]);
    await two.until(/Next: plan-42/);
    two.type("q");
    await two.ended();
    // Closing the terminal hangs up on everything in it.
    one.kill("SIGKILL");
    await one.ended();
    await vi.waitFor(() => expect(stateOf("plan-41")).toBe("idle"), { timeout: 10_000, interval: 300 });
  });

  it("skips, waits when nobody needs the user, and notices the next one", async () => {
    f.start("acme/app#43");
    const t = f.terminal("agent-next", []);
    await t.until(/Nobody needs you\. 1 worker on record/);
    asks(41);
    await t.until(/Next: plan-41/);
    t.type("s");
    await t.until(/1 left without an answer/);
    t.type("\x03");
    expect((await t.ended()).status).toBe(0);
    expect(f.record("plan-41").leftAt).toBe("");
  });

  it("says so when a worker cannot be opened, and refuses agents", async () => {
    const worker = asks(41);
    const t = f.terminal("agent-next", ["--run", RUN, "--worker", worker]);
    await t.until(/attached/);
    t.type("x");
    const failed = await t.ended();
    expect(failed.status).toBe(1);
    expect(failed.raw).toMatch(/exit code 7 for worker plan-41/);
    f.tool("agent-stop", ["--run", RUN, "--all"]);
    expect((await f.terminal("agent-next", ["--run", RUN, "--worker", worker]).ended()).raw).toMatch(/was ended with agent-stop/);
    expect(f.tool("agent-next", ["--run", RUN]).status).toBe(3);
    expect((await f.terminal("agent-next", ["--worker", worker]).ended()).status).toBe(2);
  });

  it("tells the orchestrator at once when the user has typed something and leaves", async () => {
    const worker = asks(41);
    const look = (args: string[] = []): { events: { event: string }[] } => JSON.parse(f.tool("agent-wait", ["--run", RUN, "--interval", "0.2", "--timeout", "1", ...args]).stdout);
    expect(look()).toMatchObject({ events: [{ event: "report" }] });
    const t = f.terminal("agent-next", ["--run", RUN, "--worker", worker]);
    await t.until(/attached/);
    t.type("a");
    await t.until(/typed/);
    expect(look(["--handled", `${worker}:1`]).events).toEqual([]);
    t.type(LEAVE);
    await t.ended();
    expect(look()).toMatchObject({ events: [{ worker, event: "user-left" }] });
  });

  it("hands one worker over to VS Code and ends, passing by one that a dialog keeps", async () => {
    asks(41);
    asks(42);
    f.stub.patch(f.record("plan-41").sessionId, (s) => { s.status = "waiting"; s.waitingFor = "input needed"; });
    const { status, raw } = await f.terminal("agent-next", ["--run", RUN, "--vscode"]).ended();
    expect(status).toBe(0);
    expect(raw).toMatch(/plan-42 \(acme\/app#42, \/devenv-plan\):[\s\S]*choose "run-a-plan-42"/);
    expect([f.record("plan-41").heldSince, f.record("plan-42").heldSince === ""]).toEqual(["", false]);
    expect(f.record("plan-42").claim).toBe("");
    expect(f.stub.sessions().find((s) => s.name === "run-a-plan-42")!.pid).toBeUndefined();
    const refused = await f.terminal("agent-next", ["--run", RUN, "--vscode"]).ended();
    expect([refused.status, refused.raw]).toEqual([3, expect.stringMatching(/None of the workers that wait/)]);
    for (const args of [["--stay"], ["--run", RUN, "--worker", "plan-41", "--vscode", "--stay"]]) expect((await f.terminal("agent-next", args).ended()).status).toBe(2);
  });

  it("stays with --stay, takes the next one only on Enter, and marks an open one that asks again", async () => {
    asks(41);
    asks(42);
    const t = f.terminal("agent-next", ["--run", RUN, "--vscode", "--stay"]);
    await t.until(/Waiting:\s+plan-41 .*\s+plan-42 [\s\S]*Enter opens plan-41/);
    t.type("\r");
    await t.until(/open\?session=[\s\S]*Waiting:\s+plan-42 [\s\S]*Open:\s+1 +plan-41 \(acme\/app#41\) +no tab open/);
    expect(f.record("plan-42").heldSince).toBe("");
    // The user opens the tab, and the worker reports a question from it.
    const rec = f.record("plan-41");
    f.stub.add({ id: "", sessionId: rec.sessionId, name: rec.name, cwd: f.repo, kind: "interactive", pid: 5, status: "idle" });
    f.tool("agent-report", ["--state", "question", "--question", "quick: C?"], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: "plan-41" });
    await t.until(/1 +plan-41 \(acme\/app#41\) +<- needs you again/);
    t.type("1");
    await vi.waitFor(() => expect(readFileSync(join(f.stub.binDir, "code.calls"), "utf8")).toBe(`${f.repo}\n${f.repo}\n`), { timeout: 10_000 });
    t.type("q");
    expect((await t.ended()).status).toBe(0);
  });
});
