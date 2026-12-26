// The overview of a run: plan progress, the models in use, and the queue.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claudeLogPath } from "../../lib/domain/agents/claude-adapter.ts";
import { modelLines, planProgress, waitingQueue, waitsFor, type WorkerRow } from "../../lib/domain/agents/overview.ts";
import { agentFixture, RUN, type AgentFixture } from "./harness/agent-fixture.ts";

vi.setConfig({ testTimeout: 60_000 });

it("says in a few words what a worker waits for", () => {
  const file = { file: "/p.md", fingerprint: "f" };
  expect(waitsFor([])).toBe("ready for you");
  expect(waitsFor([{ kind: "quick", text: "A or B?" }])).toBe("A or B?");
  expect(waitsFor([{ kind: "discuss", text: "the schema" }, { kind: "quick", text: "x?" }])).toBe("discuss the schema (+1 more)");
  expect(waitsFor([{ kind: "approve", text: "the plan", ...file }])).toBe("approve the plan");
  expect(waitsFor([{ kind: "approve-agenda", text: "1 delegate | sync: auto", ...file }])).toBe("approve the agenda");
  expect(waitsFor([{ kind: "quick", text: "long ".repeat(30) }])).toMatch(/^long .{50,54}…$/);
});

const row = (worker: string, over: Partial<WorkerRow> = {}): WorkerRow => ({
  run: "r", worker, ticket: "acme/app#1", skill: "devenv-plan", kind: "attended, documents", state: "working", detail: "", reports_new: 0, reports_total: 0, reports_open: [], last_report_state: "", last_report: 0,
  held_since: "", opened_in: "", released: false, session_id: "s", name: `r-${worker}`, open: `open ${worker}`, model: "", effort: "", level: "", next_model: "", next_effort: "", last_active: "2026-01-01T11:57:00Z", plan_progress: null, waiting: null, asks_again: false, notes: [], ...over,
});
const waiting = (since: string): Partial<WorkerRow> => ({ state: "idle", waiting: { since: `2026-01-01T${since}:00Z`, why: "A or B?" } });

describe("planProgress", () => {
  it("counts ticks and names the first phase with an open task", () => {
    const plan = (second: string): string => `### Phase 1 — A\n\n- [x] **1.1 [S] a**\n\n### Phase 2 — B\n\n- [x] **2.1 [S] b**\n- [${second}] **2.2 [S] c**\n`;
    expect(planProgress(plan(" "))).toEqual({ phase: "2", done: 2, total: 3 });
    expect(planProgress(plan("x"))).toEqual({ phase: "", done: 3, total: 3 });
  });
});

describe("modelLines", () => {
  it("groups the workers that have not ended by model and effort", () => {
    const rows = [row("a", { model: "small" }), row("b"), row("c", { model: "small", effort: "high" }), row("d", { model: "small" }), row("e", { state: "ended", model: "big" })];
    expect(modelLines(rows)).toEqual(["(CLI default): b", "small: a, d", "small, effort high: c"]);
    expect(modelLines([row("a"), row("a", { run: "r2" })])).toEqual(["(CLI default): r/a, r2/a"]);
  });
});

describe("waitingQueue", () => {
  it("takes the longest waiting first, and those left without an answer after the rest", () => {
    const rows = [row("late", waiting("11:50")), row("early", waiting("11:00")), row("busy"), row("left", waiting("10:00"))];
    const left = (r: WorkerRow): number => (r.worker === "left" ? Date.parse("2026-01-01T11:55:00Z") : 0);
    expect(waitingQueue(rows, left).map((r) => r.worker)).toEqual(["early", "late", "left"]);
    // A question that came after the user left is a new one, and counts from when it came.
    expect(waitingQueue([row("later", waiting("11:58")), row("asked-again", waiting("11:50"))], () => Date.parse("2026-01-01T11:00:00Z")).map((r) => r.worker)).toEqual(["asked-again", "later"]);
  });
});

describe("agent-list", () => {
  let f: AgentFixture;
  beforeEach(() => {
    f = agentFixture();
  });
  afterEach(() => f.remove());

  it("counts a worker of the user that sits in a dialog as waiting, once nobody has it open", () => {
    f.start("acme/app#41");
    f.tool("agent-report", ["--state", "user-present"], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: "plan-app-41" });
    const waiting = (): unknown => (JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: { waiting: unknown }[] }).workers[0]!.waiting;
    expect(waiting()).toBeNull();
    f.stub.patch(f.record("plan-app-41").sessionId, (x) => { x.status = "waiting"; x.waitingFor = "input needed"; });
    expect(waiting()).toMatchObject({ why: "a question dialog is open" });
  });

  it("shows the model in use, from the log before the record, and the plan's progress as JSON", () => {
    f.start("acme/app#41", ["--model", "small", "--effort", "high"]);
    f.start("acme/app#42");
    expect(f.tool("agent-list", []).stdout).toMatch(/\nMODELS\n {2}\(CLI default\): plan-app-42\n {2}small, effort high: plan-app-41\n$/);
    const { sessionId } = f.record("plan-app-42");
    const log = claudeLogPath(sessionId, f.repo, f.stub.env());
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, `${JSON.stringify({ type: "assistant", timestamp: "2026-01-01T00:00:00Z", effort: "medium", message: { model: "big" } })}\n`);
    const plan = join(f.dir, "plan.md");
    writeFileSync(plan, "### Phase 1 — A\n\n- [x] **1.1 [S] a**\n- [ ] **1.2 [S] b**\n");
    writeFileSync(join(f.agents, RUN, "workers", "plan-app-42.json"), JSON.stringify({ ...f.record("plan-app-42"), plan }));
    const json = JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: WorkerRow[] };
    expect(json.workers[0]).toMatchObject({ model: "small", effort: "high", last_active: "", plan_progress: null, waiting: null });
    expect(json.workers[1]).toMatchObject({ model: "big", effort: "medium", plan_progress: { phase: "1", done: 1, total: 2 } });
    expect(Date.parse(json.workers[1]!.last_active)).toBeGreaterThan(Date.now() - 60_000);
  });
});
