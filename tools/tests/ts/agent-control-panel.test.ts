// agent-control-panel: what it shows and does, decided without a terminal, and
// the tool itself in a real one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startLooking } from "../../lib/domain/agents/look.ts";
import type { WorkerRow } from "../../lib/domain/agents/overview.ts";
import { askAgain, newPanel, panelView, press, withRows, workerText, type PanelState } from "../../lib/domain/agents/panel.ts";
import type { Report } from "../../lib/domain/agents/reports.ts";
import { agentFixture, RUN, type AgentFixture } from "./harness/agent-fixture.ts";
import { vscodeStub } from "./harness/vscode-stub.ts";

vi.setConfig({ testTimeout: 60_000 });

const NOW = Date.parse("2026-01-01T12:00:00Z");
const row = (worker: string, over: Partial<WorkerRow> = {}): WorkerRow => ({
  run: "r", worker, ticket: "acme/app#1", skill: "devenv-plan", kind: "attended, documents", state: "working", detail: "", reports_new: 0, reports_total: 0, reports_open: [], last_report_state: "", last_report: 0,
  held_since: "", opened_in: "", released: false, session_id: "s", name: `r-${worker}`, open: "", model: "", effort: "", level: "", next_model: "", next_effort: "", last_active: "2026-01-01T11:57:00Z", plan_progress: null, waiting: null, asks_again: false, notes: [], ...over,
});
const waiting = (since: string): Partial<WorkerRow> => ({ state: "idle", waiting: { since: `2026-01-01T${since}:00Z`, why: "A or B?" } });
const place = { scroll: 0, page: 10, now: NOW, asked: null };

/** Type into the panel; text goes in one character at a time. */
const typed = (state: PanelState, rows: WorkerRow[], ...keys: string[]): { state: PanelState; action: unknown } => typedFor(null, state, rows, ...keys);
function typedFor(asked: Report | null, state: PanelState, rows: WorkerRow[], ...keys: string[]): { state: PanelState; action: unknown } {
  let out: { state: PanelState; action: unknown } = { state, action: null };
  for (const k of keys) out = press(out.state, rows, k.length === 1 ? { name: "text", text: k } : { name: k, text: "" }, { ...place, asked });
  return out;
}
const lines = (state: PanelState, rows: WorkerRow[]): string[] => panelView(state, rows, [], "t", NOW).list.map((l) => l.text);

describe("the list", () => {
  it("puts the workers that wait for the user first, the longest waiting on top", () => {
    const rows = [row("busy", { plan_progress: { phase: "3", done: 4, total: 9 } }), row("late", waiting("11:50")), row("over", { state: "ended" }), row("early", waiting("11:00")), row("mine", { state: "with-user", opened_in: "vscode" })];
    const view = panelView(withRows(newPanel(), rows), rows, [], "t", NOW);
    expect(view.list.map((l) => l.text)).toEqual([
      "NEEDS YOU (2)",
      "1  early  acme/app#1  waiting 1 h 00 min: A or B?  active 3 min ago",
      "2  late   acme/app#1  waiting 10 min: A or B?  active 3 min ago",
      "RUNNING (2)",
      "3  busy   acme/app#1  working  phase 3, 4/9 tasks  active 3 min ago",
      "4  mine   acme/app#1  open in VS Code  active 3 min ago",
      "OTHER (1)",
      "5  over   acme/app#1  ended",
      "MODELS",
      "(CLI default): busy, late, early, mine",
    ]);
    expect(view.selected).toBe(1);
    expect(panelView(newPanel(), [], [], "t", NOW)).toMatchObject({ selected: -1, list: [{ text: "no workers" }], keys: "q: quit" });
  });

  it("keeps the numbers and the highlight when the order changes", () => {
    const before = [row("a", waiting("11:00")), row("b", waiting("11:10")), row("c")];
    const { state } = typed(withRows(newPanel(), before), before, "down");
    expect(state.selected).toBe("r/b");
    const after = [row("d", waiting("10:00")), row("a"), row("b", waiting("11:10")), row("c", waiting("10:30"))];
    const next = withRows({ ...state, scroll: 4 }, after);
    expect(next).toMatchObject({ selected: "r/b", scroll: 4 });
    expect(lines(next, after).filter((l) => /^\d/.test(l)).map((l) => l.slice(0, 4))).toEqual(["4  d", "3  c", "2  b", "1  a"]);
    // A worker that is gone leaves the highlight to the first one, and its number to nobody.
    const gone = withRows(next, [row("e"), row("c")]);
    expect(gone).toMatchObject({ selected: "r/e", scroll: 0 });
    expect(gone.numbers.get("r/e")).toBe(5);
  });
});

describe("the keys", () => {
  const rows = Array.from({ length: 12 }, (_, i) => row(`w${i + 1}`, i === 1 ? { state: "idle" } : {}));
  const start = withRows(newPanel(), rows);
  const at = (state: PanelState): number => state.numbers.get(state.selected)!;

  it("move the highlight, and stop at the ends", () => {
    expect(at(typed(start, rows, "up").state)).toBe(1);
    expect(at(typed(start, rows, "down", "down", "up").state)).toBe(2);
    expect(at(typed(start, rows, ...Array<string>(20).fill("down")).state)).toBe(12);
  });

  it("take a number with several digits, and start again when no worker has it", () => {
    expect(at(typed(start, rows, "1", "2").state)).toBe(12);
    expect(at(typed(start, rows, "1", "5").state)).toBe(5);
    const later = press(typed(start, rows, "1").state, rows, { name: "text", text: "2" }, { ...place, now: NOW + 5000 });
    expect(at(later.state)).toBe(2);
    const none = typed(start, rows, "0");
    expect([at(none.state), none.state.message]).toEqual([1, "There is no worker 0."]);
  });

  it("open the highlighted worker, and ask before a turn is cut off", () => {
    const idle = [...start.numbers].find(([id]) => id === "r/w2")![0];
    expect(typed({ ...start, selected: idle }, rows, "enter").action).toEqual({ do: "open", id: "r/w2" });
    expect(typed({ ...start, selected: idle }, rows, "v").action).toEqual({ do: "vscode", id: "r/w2", cutOff: false });
    const asked = typed(start, rows, "v");
    expect(asked.action).toBeNull();
    expect(panelView(asked.state, rows, [], "t", NOW).message).toMatch(/w1 is in the middle of a turn/);
    expect(typed(asked.state, rows, "y").action).toEqual({ do: "vscode", id: "r/w1", cutOff: true });
    const left = typed(asked.state, rows, "enter");
    expect([left.action, left.state.confirm]).toEqual([null, null]);
  });

  it("show and hide the ended workers of released tickets", () => {
    const some = [row("a"), row("kept", { state: "ended" }), row("gone", { state: "ended", released: true }), row("unread", { state: "ended", released: true, reports_new: 1 })];
    const hidden = withRows(newPanel(), some);
    const workers = (s: PanelState): string => lines(s, some).filter((l) => /^\d/.test(l)).map((l) => l.split(/ +/)[1]).join(" ");
    expect(workers(hidden)).toBe("a kept unread");
    expect(panelView(hidden, some, [], "t", NOW).keys).toMatch(/e: show 1 ended/);
    const shown = typed(hidden, some, "e").state;
    expect([workers(shown), shown.numbers.get("r/gone")]).toEqual(["a kept gone unread", 4]);
    expect(workers(typed(shown, some, "e").state)).toBe("a kept unread");
  });

  it("scroll the text from where it was drawn, and quit", () => {
    expect(press(start, rows, { name: "pagedown", text: "" }, { ...place, scroll: 5 }).state.scroll).toBe(14);
    expect(press(start, rows, { name: "pageup", text: "" }, { ...place, scroll: 5 }).state.scroll).toBe(0);
    expect(typed({ ...start, scroll: 9 }, rows, "down").state.scroll).toBe(0);
    expect(typed(start, rows, "q").action).toEqual({ do: "quit" });
    expect(typed(typed(start, rows, "v").state, rows, "interrupt").action).toEqual({ do: "quit" });
    expect(typed(newPanel(), [], "enter").action).toBeNull();
  });
});

const report: Report = { worker: "a", number: 3, at: "2026-01-01T11:50:00Z", state: "question", summary: "", questions: [{ kind: "quick", text: "A or B?" }, { kind: "discuss", text: "Which way?" }, { kind: "approve", text: "the plan", file: "/repo/plan.md", fingerprint: "f" }], decisions: ["kept the name"], result: "Two of three.", where: ["doc.md", "/x/y.md", "https://example.com/1", "acme/app#2"], notChecked: ["the build"], notes: [] };

describe("answering and approving", () => {
  const rows = [row("a", waiting("11:50"))];
  const start = withRows(newPanel(), rows);
  const asks = (...questions: Report["questions"]): Report => ({ ...report, questions });
  const quick = { kind: "quick", text: "A or B?" } as const;
  const file = { kind: "approve", text: "the plan", file: "/repo/plan.md", fingerprint: "f" } as const;
  const message = (state: PanelState, asked: Report): string => panelView(state, rows, [], "t", NOW, asked).message;
  const keys = (asked: Report | null): string => panelView(start, rows, [], "t", NOW, asked).keys;

  it("shows its keys only when they apply", () => {
    expect(keys(null)).not.toMatch(/answer|approve/);
    expect(keys(asks(quick))).toMatch(/a: answer {3}PgUp/);
    expect(keys(asks(quick, file))).toMatch(/a: answer {3}p: approve/);
    expect(typed(start, rows, "a", "p")).toMatchObject({ action: null, state: { input: null, confirm: null } });
    expect(typedFor(asks(quick), start, rows, "p").state.confirm).toBeNull();
  });

  it("sends the words as typed, on Enter only, and never an empty line", () => {
    const line = typedFor(asks(quick), start, rows, "a", ..."Quit, y").state;
    expect(panelView(line, rows, [], "t", NOW, asks(quick))).toMatchObject({ input: { label: "Answer to question 1 of a: ", value: "Quit, y" }, keys: expect.stringMatching(/^Enter: send/) as string });
    const pasted = press(line, rows, { name: "paste", text: "\nmore\r\n" }, place);
    expect(pasted.action).toBeNull();
    expect(typed(pasted.state, rows, "enter").action).toEqual({ do: "answer", id: "r/a", report: 3, question: 1, words: "Quit, y\nmore\n", seen: 3 });
    // The text stays until it has been sent.
    expect(typed(line, rows, "enter").state.input?.value).toBe("Quit, y");
    expect(typed(line, rows, "escape").state.input).toBeNull();
    expect(typedFor(asks(quick), start, rows, "a", " ", "enter").action).toBeNull();
    // A new list leaves the line alone, unless its worker is gone.
    expect(withRows(line, [row("b", waiting("10:00")), ...rows]).input?.value).toBe("Quit, y");
    expect(withRows(line, [row("b")]).input).toBeNull();
  });

  it("lets the user pick a question, or answer all in one text", () => {
    const two = asks(quick, file, { kind: "quick", text: "C?" });
    const pick = typedFor(two, start, rows, "a").state;
    expect(message(pick, two)).toMatch(/Press its number \(1, 3\), a for all/);
    expect(typedFor(two, pick, rows, "3").state.input).toMatchObject({ question: 3 });
    expect(typedFor(two, pick, rows, "a").state.input).toMatchObject({ question: null });
    expect(typedFor(two, pick, rows, "2").state).toMatchObject({ input: null, pick: null });
    // Another report came meanwhile, so the numbers may mean something else.
    expect(typedFor({ ...two, number: 4 }, pick, rows, "3").state).toMatchObject({ input: null, pick: null });
    expect(typedFor(asks(file), start, rows, "a").state.input).toMatchObject({ question: null });
  });

  it("offers to open the worker for a question that needs a discussion", () => {
    const discuss = asks({ kind: "discuss", text: "Which way?" });
    const offered = typedFor(discuss, start, rows, "a").state;
    expect(message(offered, discuss)).toMatch(/y to open it here, a to answer/);
    expect(typedFor(discuss, offered, rows, "y").action).toEqual({ do: "open", id: "r/a" });
    expect(typedFor(discuss, offered, rows, "a").state.input).toMatchObject({ question: 1 });
  });

  it("approves only with a second key, after naming the file", () => {
    const shown = typedFor(asks(quick, file), start, rows, "p").state;
    expect(message(shown, asks(quick, file))).toBe("Approve the plan (/repo/plan.md)? Press y to approve, any other key to go back.");
    expect(typed(shown, rows, "y").action).toEqual({ do: "approve", id: "r/a", report: 3, question: 2, seen: 3 });
    expect(typed(shown, rows, "enter")).toMatchObject({ action: null, state: { confirm: null } });
    const both = asks(file, { ...file, text: "the agenda" });
    expect(message(typedFor(both, start, rows, "p", "a").state, both)).toMatch(/Approve the plan .*, and the agenda /);
  });

  it("asks again when the worker has reported since, and keeps the text", () => {
    const line = typedFor(asks(quick), start, rows, "a", "x", "enter");
    const again = askAgain(line.state, "a", line.action as Parameters<typeof askAgain>[2], 5);
    expect(message(again, asks(quick))).toMatch(/a has reported again since you began/);
    expect(typed(again, rows, "enter")).toMatchObject({ action: null, state: { confirm: null, input: { value: "x" } } });
    expect(typed(again, rows, "y").action).toMatchObject({ do: "answer", words: "x", seen: 5 });
  });
});

describe("the text about a worker", () => {

  it("has everything that the worker reported, with documents that can be opened from here", () => {
    const text = workerText(row("a", { notes: ["a note"] }), [report], "/repo", ["Open it."], NOW).map((l) => l.text).join("\n");
    for (const part of ["Report 3: question, 10 min ago", "1. A or B?", "2. Which way? (to discuss in the session)", "3. Approve the plan\n   /repo/plan.md", "- kept the name", "Two of three.", "- the build", "- /repo/doc.md", "- /x/y.md", "- https://example.com/1", "- acme/app#2", "a note", "- Open it."]) expect(text).toContain(part);
    // What the worker wrote for the user comes before the questions.
    const lines = workerText(row("a"), [{ ...report, summary: "The build is red." }], "/repo", [], NOW).map((l) => l.text);
    expect(lines.indexOf("The build is red.")).toBe(lines.indexOf("Report 3: question, 10 min ago") + 1);
    expect(lines.indexOf("Questions")).toBeGreaterThan(lines.indexOf("The build is red."));
    const found = workerText(row("a"), [report], "/repo", [], NOW, [{ source: "finding", ticket: "acme/web", text: "the export drops a row", effect: "does not block" }]);
    expect(found.at(-1)!.text).toBe("- acme/web: the export drops a row (does not block)");
    expect(workerText(row("a"), [], "/repo", [], NOW).at(-1)!.text).toBe("It has not reported yet.");
  });
});

describe("agent-control-panel", () => {
  let f: AgentFixture;
  beforeEach(() => {
    f = agentFixture();
  });
  afterEach(() => f.remove());
  const LEAVE = "\x1a";
  const asks = (number: number, question = "quick: A or B?"): string => {
    const worker = `plan-app-${number}`;
    if (!f.stub.sessions().some((s) => s.name === `run-a-${worker}`)) f.start(`acme/app#${number}`);
    f.tool("agent-report", ["--state", "question", "--question", question, "--summary", "It went well."], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: worker });
    f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "idle"; s.state = "blocked"; });
    return worker;
  };

  it("follows the run, opens a worker in the terminal, and comes back when the user leaves it", async () => {
    asks(41, "quick: \x1b[2JA or B?");
    f.start("acme/app#42");
    const t = f.terminal("agent-control-panel", ["--run", RUN]);
    await t.shows(/NEEDS YOU \(1\)\n❯ 1 {2}plan-app-41 .*\nRUNNING \(1\)\n {2}2 {2}plan-app-42 [\s\S]*1\. A or B\?[\s\S]*Enter: open here/);
    t.type("\r");
    await t.until(/plan-app-41 \(acme\/app#41, \/devenv-plan\)\. Leave with Ctrl\+Z[\s\S]*attached/);
    t.type(LEAVE);
    await t.shows(/❯ 1 {2}plan-app-41/);
    await vi.waitFor(() => expect(f.record("plan-app-41")).toMatchObject({ claim: "", leftAt: expect.stringMatching(/^2/) as string }));
    // Any state can be opened; one that fails to open is reported, and the panel goes on.
    t.type("2");
    await t.shows(/❯ 2 {2}plan-app-42/);
    t.type("\r");
    await t.until(/attached/);
    t.type("x");
    await t.shows(/exit code 7 for worker plan-app-42/);
    t.type("q");
    const { status, raw } = await t.ended();
    expect(status).toBe(0);
    expect(raw).toMatch(/\x1b\[\?1049l\s*$/);
    // It gave the terminal away twice, and left each time what it had entered.
    expect([raw.split("\x1b[?1049h").length, raw.split("\x1b[?2004l").length, raw.split("\x1b[?25h\x1b[0m").length]).toEqual([4, 4, 4]);
  });

  it("puts the terminal in order when it is told to stop, and keeps a worker of the user away from others", async () => {
    const worker = asks(41);
    const t = f.terminal("agent-control-panel", ["--run", RUN]);
    await t.shows(/❯ 1 {2}plan-app-41/);
    t.type("\r");
    await t.until(/attached/);
    expect(f.tool("agent-send", ["--run", RUN, "--worker", worker, "--message", "x"]).stderr).toMatch(/the user has worker plan-app-41 open with agent-control-panel/);
    expect(f.tool("agent-model", ["--run", RUN, "--worker", worker, "--model", "x"]).status).toBe(3);
    t.type("a");
    await t.until(/typed/);
    t.type(LEAVE);
    // The user has answered there, so nobody waits for them any more.
    await t.shows(/OTHER \(1\)\n❯ 1 {2}plan-app-41/);
    f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "busy"; s.state = "working"; });
    await t.shows(/RUNNING \(1\)\n❯ 1 {2}plan-app-41 .*working/);
    t.type("\x03");
    const { status, raw } = await t.ended();
    expect(status).toBe(0);
    expect(raw).toMatch(/\x1b\[\?1049l\s*$/);
  });

  it("opens VS Code only after asking when a turn runs, and notes when the user has left", async () => {
    f.start("acme/app#41");
    const t = f.terminal("agent-control-panel", ["--run", RUN]);
    await t.shows(/❯ 1 {2}plan-app-41 .*working/);
    t.type("v");
    await t.shows(/plan-app-41 is in the middle of a turn/);
    expect(f.stub.sessions()[0]!.pid).toBeDefined();
    t.type("y");
    await t.shows(/ready for VS Code, not open there[\s\S]*In VS Code[\s\S]*choose "run-a-plan-app-41"/);
    expect(f.stub.sessions()[0]!.pid).toBeUndefined();
    expect(readFileSync(join(f.stub.binDir, "code.calls"), "utf8")).toBe(`${f.repo}\n`);
    expect(f.record("plan-app-41")).toMatchObject({ openedIn: "vscode", leftAt: "" });

    const rec = f.record("plan-app-41");
    const tab = spawn("sleep", ["60"]);
    f.stub.add({ id: "", sessionId: rec.sessionId, name: rec.name, cwd: f.repo, kind: "interactive", pid: tab.pid!, status: "idle" });
    await t.shows(/plan-app-41 .*open in VS Code/);
    expect(f.record("plan-app-41").userProcess).toMatch(new RegExp(`^${tab.pid} `));
    await new Promise((resolve) => { tab.once("close", resolve); tab.kill(); });
    f.stub.remove("interactive");
    await t.shows(/ready for VS Code, not open there/);
    expect(f.record("plan-app-41")).toMatchObject({ userProcess: "", leftAt: expect.stringMatching(/^2/) as string });
    t.type("q");
    await t.ended();
    const wait = JSON.parse(f.tool("agent-wait", ["--run", RUN, "--interval", "0.2", "--timeout", "2"]).stdout) as unknown;
    expect(wait).toMatchObject({ events: [{ worker: "plan-app-41", event: "user-left" }] });
  });

  it("stays usable while a VS Code window opens, and lets nobody else at that worker", async () => {
    asks(41);
    asks(42);
    const code = vscodeStub(f.dir, join(f.dir, "claude-config"));
    try {
      const other = join(f.dir, "other");
      mkdirSync(other);
      await code.window(other);
      code.titles([3, code.title(other)], [7, code.title(f.repo)]);
      const t = f.terminal("agent-control-panel", ["--run", RUN]);
      await t.shows(/❯ 1 {2}plan-app-41/);
      t.type("v");
      await vi.waitFor(() => expect(code.codeCalls()).toHaveLength(1), { timeout: 15_000 });
      await t.shows(/RUNNING \(1\)\n❯ 1 {2}plan-app-41 .*opening in VS Code/);
      t.type("\r");
      await t.shows(/plan-app-41 is being opened in VS Code; try again/);
      expect(f.tool("agent-send", ["--run", RUN, "--worker", "plan-app-41", "--message", "x", "--take-back"]).stderr).toMatch(/agent-control-panel is changing worker plan-app-41/);
      // Another worker can be opened here meanwhile, and the window gets its link while the user is in it.
      t.type("2");
      await t.shows(/❯ 2 {2}plan-app-42/);
      t.type("\r");
      await t.until(/attached/);
      expect(code.sent()).toEqual([]);
      await code.window(f.repo);
      await vi.waitFor(() => expect(code.sent()).toEqual([expect.stringMatching(/&windowId=7$/)]), { timeout: 15_000 });
      t.type(LEAVE);
      await t.shows(/opens the session in a tab/);
      expect(f.record("plan-app-41")).toMatchObject({ claim: "", openedIn: "vscode" });
      t.type("q");
      expect((await t.ended()).status).toBe(0);
    } finally {
      await code.close();
    }
  });

  const wait = (args: string[] = []): { events: { event: string; answer?: unknown }[] } => JSON.parse(f.tool("agent-wait", ["--run", RUN, "--interval", "0.2", "--timeout", "1", ...args]).stdout);
  const told = (): string => f.stub.sessions()[0]!.messages!.at(-1)!;

  it("sends an answer in the user's own words, and tells the orchestrator", async () => {
    const worker = asks(41);
    wait();
    const t = f.terminal("agent-control-panel", ["--run", RUN]);
    await t.shows(/a: answer/);
    t.type("a");
    await t.shows(/Answer to question 1 of plan-app-41: *\n/);
    // While the worker works, nothing can be sent. The text stays.
    f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "busy"; s.state = "working"; });
    f.tool("agent-report", ["--state", "note", "--note", "finding: acme/app#9 | x | y"], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: worker });
    t.type("B, \"as before\"\r");
    await t.shows(/worker plan-app-41 is working[\s\S]*Answer to question 1 of plan-app-41: B, "as before"/);
    f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "idle"; });
    t.type("\r");
    await t.shows(/Your answer was sent to plan-app-41/);
    expect(told()).toBe('[user, relayed] "B, "as before""\nThis answers question 1 of your report 1: A or B?');
    const events = wait(["--handled", `${worker}:1`]).events.filter((e) => e.event === "answered");
    expect(events).toMatchObject([{ answer: { report: 1, question: 1, words: 'B, "as before"', approved: [] } }]);
    expect(wait(["--handled", worker]).events).toEqual([]);
    t.type("q");
    await t.ended();
  });

  it("asks before it sends when a new report has come, and approves only an unchanged file", async () => {
    const worker = asks(41);
    const plan = join(f.repo, "plan.md");
    writeFileSync(plan, "one\n");
    const t = f.terminal("agent-control-panel", ["--run", RUN]);
    await t.shows(/a: answer/);
    t.type("a");
    t.type("B");
    asks(41, `approve: the plan | ${plan}`);
    t.type("\r");
    await t.shows(/Report 2: question[\s\S]*plan-app-41 has reported again since you began/);
    t.type("n");
    await t.shows(/Enter: send/);
    t.type("\x1b");
    await t.shows(/p: approve/);
    t.type("p");
    await t.shows(/Approve the plan \(.*plan\.md\)\? Press y/);
    appendFileSync(plan, "two\n");
    t.type("y");
    await t.shows(/is not what worker plan-app-41 asked about/);
    writeFileSync(plan, "one\n");
    t.type("p");
    await t.shows(/Press y to approve/);
    t.type("y");
    await t.shows(/Your approval was sent to plan-app-41\. Its earlier report 1 no longer waits/);
    expect(told()).toMatch(/^\[user, relayed approval\] In the control panel the user approves what you asked for in report 2:\n- approve: the plan \| /);
    expect(wait().events.find((e) => e.event === "answered")).toMatchObject({ answer: { report: 2, words: "", approved: [expect.stringMatching(/^approve: the plan/) as string] } });
    t.type("q");
    await t.ended();
    expect(f.record(worker).claim).toBe("");
  });

  it("sends nothing when a new report comes while it waits for the turn to end, and drops keys pressed meanwhile", async () => {
    const worker = asks(41);
    f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "busy"; s.state = "working"; });
    const t = f.terminal("agent-control-panel", ["--run", RUN]);
    await t.shows(/a: answer/);
    const before = f.stub.sessions()[0]!.messages;
    t.type("aB\r");
    await t.shows(/Sending to plan-app-41/);
    t.type("y");
    asks(41, "quick: C or D?");
    await t.shows(/plan-app-41 has reported again since you began/);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(f.stub.sessions()[0]!.messages).toEqual(before);
    expect(f.record(worker).reportsAtSend).toBe(0);
    t.type("y");
    await t.shows(/Your answer was sent to plan-app-41/);
    expect(told()).toMatch(/question 1 of your report 1: A or B/);
    t.type("q");
    await t.ended();
  });

  it("keeps looking when one look takes longer than the time between two", async () => {
    f.start("acme/app#41");
    const slow = join(f.dir, "slow");
    mkdirSync(slow);
    writeFileSync(join(slow, "claude"), `#!/bin/sh\nsleep 0.3\nexec "${f.stub.binDir}/claude" "$@"\n`, { mode: 0o755 });
    vi.stubEnv("PATH", `${slow}:${process.env["PATH"] ?? ""}`);
    let answers = 0;
    const looker = startLooking(f.agents, RUN, (l) => { if ("rows" in l && l.rows.length === 1) answers++; });
    const timer = setInterval(() => looker.ask(), 50);
    try {
      await vi.waitFor(() => expect(answers).toBeGreaterThan(2), { timeout: 15_000 });
    } finally {
      clearInterval(timer);
      looker.stop();
      vi.unstubAllEnvs();
    }
  });

  it("says when the list cannot be read, and refuses agents", async () => {
    f.start("acme/app#41");
    const t = f.terminal("agent-control-panel", ["--run", RUN]);
    await t.shows(/plan-app-41 .*working/);
    f.stub.setListingFails(true);
    await t.shows(/plan-app-41 .*unknown/);
    t.type("q");
    await t.ended();
    expect(f.tool("agent-control-panel", [])).toMatchObject({ status: 3 });
    const r = f.tool("agent-control-panel", [], { CLAUDECODE: undefined, CLAUDE_CODE_SESSION_ID: undefined });
    expect([r.status, r.stderr]).toEqual([3, expect.stringMatching(/needs a terminal/)]);
    expect(f.tool("agent-control-panel", ["--run", "a/b"]).status).not.toBe(0);
  });
});
