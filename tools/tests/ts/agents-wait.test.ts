// What makes agent-wait return: reports first, then the ways a worker can fall silent.
import { describe, expect, it } from "vitest";
import type { LiveState } from "../../lib/domain/agents/adapter.ts";
import { NO_LATER_FIELDS, type WorkerRecord } from "../../lib/domain/agents/records.ts";
import type { Report } from "../../lib/domain/agents/reports.ts";
import { waitEvents, type WorkerView } from "../../lib/domain/agents/wait.ts";

const NOW = 1_000_000_000;
const STALL = 20 * 60_000;
const report = (number: number): Report => ({ worker: "w1", number, at: "t", state: "handback", questions: [], decisions: [], result: "", where: [], notChecked: [], notes: [] });

function view(state: LiveState, over: Partial<WorkerRecord> = {}, rest: Partial<WorkerView> = {}): WorkerView {
  const record: WorkerRecord = {
    run: "r", worker: "w1", orchestrator: "", ticket: "t#1", skill: "devenv-plan", attended: true, changesCode: false, repo: "/r", cli: "claude", cliVersion: "1",
    model: "", effort: "", sessionId: "s", name: "n", startedAt: "t", ended: false, released: false, handledReports: 0, reportsAtSend: 0, shownReports: 0, shownSilence: "", handledSilence: "", heldSince: "", ...NO_LATER_FIELDS, ...over,
  };
  return { record, live: { state, detail: "cli words", hasProcess: state !== "stopped" && state !== "missing" }, unhandled: [], lastReport: 0, lastActivity: NOW, userMessage: null, userSpokeLast: false, open: "open w1", ...rest };
}
const kinds = (views: WorkerView[], seen: string[] = []): string[] => waitEvents(views, NOW, STALL, new Set(seen)).events.map((e) => e.event);

describe("waitEvents", () => {
  it("returns unhandled reports, whatever the worker does now", () => {
    const v = waitEvents([view("working", {}, { unhandled: [report(1), report(2)], lastReport: 2 })], NOW, STALL, new Set());
    expect(v.events.map((e) => [e.event, e.report?.number])).toEqual([["report", 1], ["report", 2]]);
    expect(v.pending).toBe(1);
  });

  it("gives the command that opens a worker with everything that waits for the user", () => {
    const opens = (v: WorkerView): (string | undefined)[] => waitEvents([v], NOW, STALL, new Set(["w1"])).events.map((e) => e.open);
    expect(opens(view("idle", {}, { unhandled: [report(1)], lastReport: 1 }))).toEqual(["open w1"]);
    expect(opens(view("asking"))).toEqual(["open w1"]);
    expect(opens(view("idle", {}, { unhandled: [{ ...report(1), state: "done" }], lastReport: 1 }))).toEqual([undefined]);
    expect(opens(view("idle"))).toEqual([undefined]);
    expect(opens(view("idle", { ended: true }, { unhandled: [report(1)], lastReport: 1, open: "" }))).toEqual([undefined]);
  });

  it("returns the unread reports of an ended worker too", () => {
    const v = waitEvents([view("idle", { ended: true }, { unhandled: [report(1)], lastReport: 1 })], NOW, STALL, new Set());
    expect(v.events.map((e) => e.event)).toEqual(["report"]);
    expect(v).toMatchObject({ pending: 0, shown: [{ worker: "w1", report: 1, silence: "" }] });
  });

  it("keeps waiting for a working worker and for one the user holds", () => {
    const waiting = { events: [], pending: 1, watch: true, unconfirmed: [], shown: [] };
    expect(waitEvents([view("working")], NOW, STALL, new Set())).toEqual(waiting);
    expect(waitEvents([view("stopped", { heldSince: new Date(NOW).toISOString() })], NOW, STALL, new Set())).toEqual(waiting);
    expect(waitEvents([view("with-user")], NOW, STALL, new Set())).toEqual(waiting);
  });

  it("says when the user worked in a session and closed it without a report", () => {
    const held = { heldSince: new Date(NOW - 60 * 60_000).toISOString() };
    const at = (state: LiveState, lastActivity: number): WorkerView => view(state, held, { lastActivity });
    expect(kinds([at("stopped", NOW - 10 * 60_000)])).toEqual(["user-left"]);
    expect(kinds([view("missing", held)])).toEqual([]);
    expect(kinds([view("missing", held)], ["w1"])).toEqual(["user-left"]);
    // Still open, only just closed, or never used since the hand-over: keep waiting.
    expect(kinds([at("with-user", NOW - 10 * 60_000)])).toEqual([]);
    expect(kinds([at("stopped", NOW - 30_000)])).toEqual([]);
    expect(kinds([at("stopped", NOW - 60 * 60_000 + 2000)])).toEqual([]);
  });

  it("says so at once when agent-next saw the user leave", () => {
    const iso = (ms: number): string => new Date(ms).toISOString();
    const held = { heldSince: iso(NOW - 60_000), leftAt: iso(NOW - 1000) };
    expect(kinds([view("idle", held)])).toEqual(["user-left"]);
    // The turn they started goes on, or they came back another way.
    expect(kinds([view("working", held)])).toEqual([]);
    expect(kinds([view("idle", held, { userMessage: NOW - 500 })])).toEqual([]);
    // They left before they were given the worker again.
    expect(kinds([view("idle", { ...held, leftAt: iso(NOW - 90_000) })])).toEqual([]);
  });

  it("wakes for a worker of the user that sits in a dialog or is stuck while nobody has it open", () => {
    const iso = (ms: number): string => new Date(ms).toISOString();
    for (const over of [{ heldSince: iso(NOW - 60_000), heldBy: "report", leftAt: iso(NOW - 1000) }, { heldSince: iso(NOW - 60_000) }]) {
      expect(kinds([view("asking", over)])).toEqual(["blocked"]);
      expect(kinds([view("permission", over)])).toEqual(["blocked"]);
      expect(kinds([view("working", over, { lastActivity: NOW - STALL - 1 })])).toEqual(["stalled"]);
      expect(kinds([view("working", over)])).toEqual([]);
    }
  });

  it("concludes nothing while another tool is changing the worker", () => {
    const v = view("working", {}, { lastActivity: NOW - 60 * 60_000 });
    expect(kinds([{ ...v, live: { ...v.live, claimed: true } }])).toEqual([]);
  });

  it("notices a user who left before the worker reported that they came", () => {
    const iso = (ms: number): string => new Date(ms).toISOString();
    const over = { heldSince: iso(NOW - 1000), heldBy: "report", leftAt: iso(NOW - 3000) };
    expect(kinds([view("idle", over, { userMessage: NOW - 5000 })])).toEqual(["user-left"]);
    // An older visit says nothing about this one, but silence does.
    expect(kinds([view("idle", over, { userMessage: NOW - 2000 })])).toEqual([]);
    expect(kinds([view("idle", { ...over, heldSince: iso(NOW - 200_000) }, { userMessage: NOW - 2000, lastActivity: NOW - 195_000 })])).toEqual(["user-left"]);
  });

  it("notices words of the user that no report has taken up", () => {
    const spoke = (over: Partial<WorkerRecord>, lastActivity: number, state: LiveState = "idle"): WorkerView => view(state, { handledReports: 1, ...over }, { lastReport: 1, lastActivity, userMessage: NOW - 5000, userSpokeLast: true });
    expect(kinds([spoke({ leftAt: new Date(NOW - 1000).toISOString() }, NOW)])).toEqual(["user-left"]);
    expect(kinds([spoke({}, NOW)])).toEqual([]);
    expect(kinds([spoke({}, NOW - 3 * 60_000)])).toEqual(["user-left"]);
    expect(kinds([spoke({}, NOW - 3 * 60_000, "with-user")])).toEqual([]);
    // They looked at it and left without a word: its question is still open, and nobody has to be asked.
    expect(kinds([view("idle", { handledReports: 1, leftAt: new Date(NOW - 1000).toISOString() }, { lastReport: 1 })])).toEqual([]);
  });

  it("reports a worker that ended its turn without a report, once it owes one, at the second look", () => {
    const first = waitEvents([view("idle")], NOW, STALL, new Set());
    expect(first).toMatchObject({ events: [], pending: 1, unconfirmed: ["w1"] });
    expect(kinds([view("idle")], ["w1"])).toEqual(["no-report"]);
    // It reported in this turn: nothing more to say.
    expect(kinds([view("idle", { handledReports: 1 }, { lastReport: 1 })], ["w1"])).toEqual([]);
    // That report was from before the last message: it owes a new one.
    expect(kinds([view("idle", { handledReports: 1, reportsAtSend: 1 }, { lastReport: 1 })], ["w1"])).toEqual(["no-report"]);
  });

  it("believes a missing process only at the second look, because a killed worker restarts", () => {
    expect(waitEvents([view("stopped")], NOW, STALL, new Set())).toMatchObject({ events: [], pending: 1, unconfirmed: ["w1"] });
    expect(kinds([view("stopped")], ["w1"])).toEqual(["no-report"]);
    expect(kinds([view("working")], ["w1"])).toEqual([]);
    expect(kinds([view("missing")], ["w1"])).toEqual(["no-report"]);
  });

  it("judges nothing when the CLI could not be asked", () => {
    expect(waitEvents([view("unknown", { handledReports: 1 }, { lastReport: 1 })], NOW, STALL, new Set(["w1"]))).toMatchObject({ events: [], pending: 1 });
  });

  it("reports an open dialog and a permission prompt as blocked", () => {
    expect(kinds([view("asking")])).toEqual(["blocked"]);
    expect(kinds([view("permission")])).toEqual(["blocked"]);
  });

  it("reports a working worker whose log stopped changing, and gives time while it changes", () => {
    expect(kinds([view("working", {}, { lastActivity: NOW - STALL - 1 })])).toEqual(["stalled"]);
    expect(kinds([view("working", {}, { lastActivity: NOW - STALL + 1000 })])).toEqual([]);
    expect(kinds([view("working", {}, { lastActivity: null })])).toEqual([]);
  });

  it("stays quiet about a handled condition, and returns another one or the same one after new activity", () => {
    const stalled = view("working", {}, { lastActivity: NOW - STALL - 1 });
    const key = waitEvents([stalled], NOW, STALL, new Set()).shown[0]!.silence;
    const handled = { handledSilence: key };
    const same = waitEvents([view("working", handled, { lastActivity: NOW - STALL - 1 })], NOW, STALL, new Set());
    expect(same).toMatchObject({ events: [], pending: 1, shown: [] });
    expect(kinds([view("permission", handled)])).toEqual(["blocked"]);
    expect(kinds([view("idle", handled)], ["w1"])).toEqual(["no-report"]);
    expect(kinds([view("working", handled, { lastActivity: NOW - STALL - 5 })])).toEqual(["stalled"]);
    // A stop after a handled no-report is the same silence.
    const silent = waitEvents([view("idle")], NOW, STALL, new Set(["w1"])).shown[0]!.silence;
    expect(waitEvents([view("stopped", { handledSilence: silent })], NOW, STALL, new Set(["w1"]))).toMatchObject({ events: [], pending: 1, watch: false });
  });

  it("counts every worker that has not ended as pending, and watches closely only while one may change by itself", () => {
    const quiet = [view("idle", { handledReports: 1 }, { lastReport: 1 }), view("stopped", { worker: "w2", handledReports: 2 }, { lastReport: 2 })];
    expect(waitEvents(quiet, NOW, STALL, new Set())).toMatchObject({ events: [], pending: 2, watch: false });
    expect(waitEvents([...quiet, view("working", { worker: "w3" })], NOW, STALL, new Set())).toMatchObject({ pending: 3, watch: true });
    expect(waitEvents([...quiet, view("with-user", { worker: "w3" })], NOW, STALL, new Set()).watch).toBe(true);
    expect(waitEvents([view("stopped", { ended: true })], NOW, STALL, new Set())).toMatchObject({ pending: 0, watch: false });
  });
});
