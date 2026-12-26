// The overview of a run: plan progress, the models in use, and the live screen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claudeLogPath } from "../../lib/domain/agents/claude-adapter.ts";
import { followScreen, modelLines, planProgress, waitingQueue, type WorkerRow } from "../../lib/domain/agents/overview.ts";
import { agentFixture, RUN, type AgentFixture } from "./harness/agent-fixture.ts";

vi.setConfig({ testTimeout: 60_000 });

const NOW = Date.parse("2026-01-01T12:00:00Z");
const row = (worker: string, over: Partial<WorkerRow> = {}): WorkerRow => ({
  run: "r", worker, ticket: "acme/app#1", skill: "devenv-plan", kind: "attended, documents", state: "working", detail: "", reports_new: 0, reports_total: 0, reports_open: [], last_report_state: "",
  held_since: "", released: false, session_id: "s", name: `r-${worker}`, open: `open ${worker}`, model: "", effort: "", next_model: "", next_effort: "", last_active: "2026-01-01T11:57:00Z", plan_progress: null, waiting: null, asks_again: false, notes: [], ...over,
});
const waiting = (since: string): Partial<WorkerRow> => ({ state: "idle", waiting: { since: `2026-01-01T${since}:00Z`, why: "question, 1 question" } });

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
    expect(waitingQueue(rows, left).map((q) => [q.row.worker, q.seen])).toEqual([["early", false], ["late", false], ["left", true]]);
    // A question that came after the user left is a new one.
    expect(waitingQueue([row("w", waiting("11:50"))], () => Date.parse("2026-01-01T11:00:00Z"))[0]!.seen).toBe(false);
  });
});

describe("followScreen", () => {
  const size = { columns: 100, rows: 40 };

  it("puts the workers that wait for the user first, the longest waiting on top, with their command", () => {
    const rows = [row("busy", { plan_progress: { phase: "3", done: 4, total: 9 } }), row("late", waiting("11:50")), row("over", { state: "ended" }), row("early", waiting("11:00")), row("mine", { state: "with-user" })];
    const screen = followScreen(rows, size, NOW, "footer");
    const order = ["NEEDS YOU (2)", "early", "open early", "late", "open late", "RUNNING (2)", "busy", "mine", "OTHER (1)", "over", "MODELS", "footer"].map((t) => screen.indexOf(t));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
    expect(screen).toContain("question, 1 question, waiting 1 h 00 min  active 3 min ago");
    expect(screen).toContain("phase 3, 4/9 tasks");
    expect(screen).not.toContain("open busy");
  });

  it("fits the window and never cuts a command off", () => {
    const rows = Array.from({ length: 9 }, (_, i) => row(`worker-${i}`, waiting("11:00")));
    const narrow = followScreen(rows, { columns: 12, rows: 60 }, NOW, "a long footer line");
    for (const line of narrow.split("\n")) expect(line.length).toBeLessThanOrEqual(12);
    expect(narrow).toContain("    open wor\n    ker-0");
    const low = followScreen(rows, { columns: 80, rows: 10 }, NOW, "footer").split("\n");
    expect(low).toHaveLength(10);
    expect(low.join("\n")).toMatch(/more lines; make the window taller[\s\S]*MODELS[\s\S]*footer$/);
  });

  it("says when there are no workers", () => {
    expect(followScreen([], size, NOW, "footer")).toContain("no workers");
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
    f.tool("agent-report", ["--state", "user-present"], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: "plan-41" });
    const waiting = (): unknown => (JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: { waiting: unknown }[] }).workers[0]!.waiting;
    expect(waiting()).toBeNull();
    f.stub.patch(f.record("plan-41").sessionId, (x) => { x.status = "waiting"; x.waitingFor = "input needed"; });
    expect(waiting()).toMatchObject({ why: "a question dialog is open" });
  });

  it("shows the model in use, from the log before the record, and the plan's progress as JSON", () => {
    f.start("acme/app#41", ["--model", "small", "--effort", "high"]);
    f.start("acme/app#42");
    expect(f.tool("agent-list", []).stdout).toMatch(/\nMODELS\n {2}\(CLI default\): plan-42\n {2}small, effort high: plan-41\n$/);
    const { sessionId } = f.record("plan-42");
    const log = claudeLogPath(sessionId, f.repo, f.stub.env());
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, `${JSON.stringify({ type: "assistant", timestamp: "2026-01-01T00:00:00Z", effort: "medium", message: { model: "big" } })}\n`);
    const plan = join(f.dir, "plan.md");
    writeFileSync(plan, "### Phase 1 — A\n\n- [x] **1.1 [S] a**\n- [ ] **1.2 [S] b**\n");
    writeFileSync(join(f.agents, RUN, "workers", "plan-42.json"), JSON.stringify({ ...f.record("plan-42"), plan }));
    const json = JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: WorkerRow[] };
    expect(json.workers[0]).toMatchObject({ model: "small", effort: "high", last_active: "", plan_progress: null, waiting: null });
    expect(json.workers[1]).toMatchObject({ model: "big", effort: "medium", plan_progress: { phase: "1", done: 1, total: 2 } });
    expect(Date.parse(json.workers[1]!.last_active)).toBeGreaterThan(Date.now() - 60_000);
  });

  it("keeps the live view up to date and restores the screen on Ctrl+C", async () => {
    f.start("acme/app#41");
    const view = f.terminal("agent-list", ["--run", RUN, "--follow"]);
    await view.until(/RUNNING \(1\)[\s\S]*plan-41/);
    f.tool("agent-report", ["--state", "question", "--question", "quick: x?"], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: "plan-41" });
    await view.until(/NEEDS YOU \(1\)[\s\S]*DEVENV_AGENTS_DIR=/);
    view.type("\x03");
    const { status, raw } = await view.ended();
    expect(status).toBe(0);
    expect(raw.startsWith("\x1b[?1049h")).toBe(true);
    expect(raw.trimEnd().endsWith("\x1b[?25h\x1b[?1049l")).toBe(true);
  });

  it("refuses the live view to an agent and without a terminal", () => {
    expect(f.tool("agent-list", ["--follow"])).toMatchObject({ status: 3 });
    const r = f.tool("agent-list", ["--follow"], { CLAUDECODE: undefined, CLAUDE_CODE_SESSION_ID: undefined });
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/needs a terminal/);
    expect(f.tool("agent-list", ["--follow", "--json"]).status).toBe(2);
  });
});
