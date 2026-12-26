// The launch rules: what refuses a worker's start and what only warns.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeSessions, checkLaunch, openTickets, uncommittedFiles, warningToken, type LaunchFacts, type LaunchRequest } from "../../lib/domain/agents/launch-checks.ts";
import { NO_LATER_FIELDS, type WorkerRecord } from "../../lib/domain/agents/records.ts";

function rec(over: Partial<WorkerRecord> = {}): WorkerRecord {
  return {
    run: "run-a", worker: "w1", orchestrator: "o", ticket: "acme/app#1", skill: "devenv-plan", attended: true, changesCode: false,
    repo: "/repos/app", cli: "claude", cliVersion: "1", model: "", effort: "", sessionId: "s-1", name: "n", startedAt: "t",
    ended: false, released: false, handledReports: 0, reportsAtSend: 0, shownReports: 0, shownSilence: "", handledSilence: "", heldSince: "", ...NO_LATER_FIELDS, ...over,
  };
}
const req = (over: Partial<LaunchRequest> = {}): LaunchRequest => ({
  run: "run-a", worker: "w2", ticket: "acme/app#2", skill: "devenv-plan", repo: "/repos/app", attended: true, changesCode: false, loweredToDocuments: false, limit: 6, ...over,
});
const facts = (over: Partial<LaunchFacts> = {}): LaunchFacts => ({ records: [], callerWorker: "", callerSessionId: "", approval: null, scope: null, prerequisites: [], uncommitted: [], otherSessions: [], ...over });

describe("checkLaunch refusals", () => {
  it("lets a first worker start", () => {
    expect(checkLaunch(req(), facts())).toEqual({ refusals: [], warnings: [], subjects: [] });
  });

  it("refuses a start from inside a worker, by environment or by session ID", () => {
    expect(checkLaunch(req(), facts({ callerWorker: "w1" })).refusals[0]).toMatch(/worker cannot start workers/);
    expect(checkLaunch(req(), facts({ records: [rec({ ended: true, released: true })], callerSessionId: "s-1" })).refusals[0]).toMatch(/worker cannot start workers/);
    expect(checkLaunch(req(), facts({ records: [rec({ ended: true, released: true })], callerSessionId: "s-other" })).refusals).toEqual([]);
  });

  it("refuses a worker name that the run already has", () => {
    expect(checkLaunch(req({ worker: "w1", ticket: "acme/app#1" }), facts({ records: [rec({ ended: true })] })).refusals[0]).toMatch(/already has a worker "w1"/);
  });

  it("refuses a delegate run without a matching approval", () => {
    const d = req({ skill: "devenv-delegate", changesCode: true, attended: false });
    expect(checkLaunch(d, facts()).refusals[0]).toMatch(/none was checked/);
    expect(checkLaunch(d, facts({ approval: { ok: false, reason: "the plan changed" } })).refusals[0]).toMatch(/the plan changed/);
    expect(checkLaunch(d, facts({ approval: { ok: true, agenda: "1 gate", fingerprint: "ap1-x", targetRepos: ["acme/app"] } })).refusals).toEqual([]);
  });

  it("refuses a second active worker for a ticket, in any run", () => {
    const r = checkLaunch(req({ ticket: "acme/app#1" }), facts({ records: [rec({ run: "run-b" })] }));
    expect(r.refusals[0]).toMatch(/already has an active worker \("w1" in run "run-b"\)/);
    expect(checkLaunch(req({ ticket: "acme/app#1" }), facts({ records: [rec({ ended: true })] })).refusals).toEqual([]);
  });

  it("refuses a second code-changing worker in a repo until the first ticket is released, across runs", () => {
    const holder = rec({ run: "run-b", changesCode: true, ended: true });
    const code = req({ changesCode: true });
    expect(checkLaunch(code, facts({ records: [holder] })).refusals[0]).toMatch(/occupied by ticket acme\/app#1/);
    expect(checkLaunch(code, facts({ records: [{ ...holder, released: true }] })).refusals).toEqual([]);
    expect(checkLaunch(req({ changesCode: true, repo: "/repos/other" }), facts({ records: [holder] })).refusals).toEqual([]);
    // The same ticket's next code worker (its commit worker) is not blocked by its own ticket.
    expect(checkLaunch(req({ changesCode: true, ticket: "acme/app#1" }), facts({ records: [holder] })).refusals).toEqual([]);
  });

  it("counts tickets against the limit, never the next worker of a started ticket", () => {
    const records = [rec({ worker: "a", ticket: "t1", ended: true }), rec({ worker: "b", ticket: "t2", repo: "/repos/b" })];
    expect(checkLaunch(req({ ticket: "t3", limit: 2 }), facts({ records })).refusals[0]).toMatch(/2 tickets are in work and the limit is 2/);
    expect(checkLaunch(req({ ticket: "t1", limit: 2 }), facts({ records })).refusals).toEqual([]);
    expect(checkLaunch(req({ ticket: "t3", limit: 3 }), facts({ records })).refusals).toEqual([]);
    expect(openTickets([...records, rec({ worker: "c", ticket: "t9", released: true })])).toEqual(new Set(["t1", "t2"]));
  });
});

describe("checkLaunch warnings", () => {
  it("passes on what the approved plan says about the start", () => {
    const v = checkLaunch(req(), facts({ scope: { refusals: ["other repo"], warnings: ["no remote"] } }));
    expect(v).toEqual({ refusals: ["other repo"], warnings: ["no remote"], subjects: ["no remote"] });
  });

  it("holds a start back for each prerequisite that is open, and says what it is for", () => {
    const p = (over: object): LaunchFacts["prerequisites"][number] => ({ text: "acme/lib#12 is released", check: "release-list acme/lib", for: "phase 2", met: "", ticked: false, open: true, ...over });
    const one = checkLaunch(req(), facts({ prerequisites: [p({}), p({ text: "the cluster runs", met: "it answered", ticked: true, open: false })] }));
    expect(one.refusals).toEqual([]);
    expect(one.warnings).toEqual(["the plan needs something that is not marked as met: acme/lib#12 is released (for phase 2; check: release-list acme/lib)"]);
    const ticked = checkLaunch(req(), facts({ prerequisites: [p({ check: "", for: "", ticked: true })] }));
    expect(ticked.warnings[0]).toMatch(/is released; it is ticked, but does not say how it was checked$/);
    // Another one that opens later needs a new yes.
    expect(checkLaunch(req(), facts({ prerequisites: [p({}), p({ text: "access" })] })).subjects).not.toEqual(one.subjects);
  });

  it("keeps the subject of a warning when only its details change", () => {
    const subjects = (over: Partial<LaunchFacts>): string[] => checkLaunch(req(), facts(over)).subjects;
    expect(subjects({ uncommitted: ["a"] })).toEqual(subjects({ uncommitted: ["a", "b"] }));
    expect(subjects({ otherSessions: ["session-state-x.md: status: active — phase 1"] })).toEqual(subjects({ otherSessions: ["session-state-x.md: status: active — phase 2"] }));
    expect(subjects({ otherSessions: ["session-state-y.md: status: active"] })).not.toEqual(subjects({ otherSessions: ["session-state-x.md: status: active"] }));
  });

  it("warns when a skill that can change code is started for documents only", () => {
    expect(checkLaunch(req({ loweredToDocuments: true }), facts()).warnings[0]).toMatch(/writes documents only/);
  });

  it("names one set of warnings for one start with its token", () => {
    const base = warningToken(req(), ["a", "b"]);
    expect(base).toMatch(/^[0-9a-f]{8}$/);
    expect(warningToken(req(), ["a", "b"])).toBe(base);
    expect(warningToken(req(), ["a", "c"])).not.toBe(base);
    for (const other of [{ run: "run-b" }, { worker: "w3" }, { ticket: "acme/app#3" }]) expect(warningToken(req(other), ["a", "b"]), JSON.stringify(other)).not.toBe(base);
  });

  it("warns a code worker about documents workers that are active in the repo", () => {
    const code = req({ changesCode: true });
    const writer = rec({ skill: "devenv-groom" });
    const v = checkLaunch(code, facts({ records: [writer] }));
    expect(v.refusals).toEqual([]);
    expect(v.warnings).toEqual(["documents are being written in /repos/app for ticket acme/app#1; this worker would change code next to them"]);
    expect(checkLaunch(code, facts({ records: [{ ...writer, ended: true }] })).warnings).toEqual([]);
    expect(checkLaunch(code, facts({ records: [{ ...writer, repo: "/repos/other" }] })).warnings).toEqual([]);
    expect(checkLaunch(req(), facts({ records: [writer] })).warnings).toEqual([]);
  });

  it("warns when the uncommitted files could not be checked", () => {
    const v = checkLaunch(req(), facts({ uncommitted: { problem: "dubious ownership" } }));
    expect(v.warnings).toEqual(["could not check /repos/app for uncommitted files: dubious ownership"]);
    expect(v.subjects).not.toEqual(checkLaunch(req(), facts({ uncommitted: ["a"] })).subjects);
  });

  it("warns about uncommitted files, other sessions, and documents next to code", () => {
    const many = ["a", "b", "c", "d", "e", "f", "g"];
    const v = checkLaunch(req(), facts({ uncommitted: many, otherSessions: ["session-state-x.md: status: active — pair"], records: [rec({ changesCode: true })] }));
    expect(v.refusals).toEqual([]);
    expect(v.warnings).toHaveLength(3);
    expect(v.warnings.join("\n")).toMatch(/7 uncommitted file\(s\): a, b, c, d, e, …/);
    expect(v.warnings.join("\n")).toMatch(/would write documents next to it/);
    expect(v.warnings.join("\n")).toMatch(/another session is active/);
  });
});

describe("fact gathering", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "launch-facts-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("lists uncommitted files of a repo and nothing for a plain folder", () => {
    expect(uncommittedFiles(dir)).toEqual([]);
    spawnSync("git", ["init", "-q", dir]);
    expect(uncommittedFiles(dir)).toEqual([]);
    writeFileSync(join(dir, "new file.txt"), "x");
    expect(uncommittedFiles(dir)).toEqual(['"new file.txt"']);
  });

  it("reports a git failure inside a repo instead of an empty list", () => {
    writeFileSync(join(dir, ".git"), "not a git file\n");
    mkdirSync(join(dir, "src"));
    for (const folder of [dir, join(dir, "src")]) expect(uncommittedFiles(folder)).toEqual({ problem: expect.stringMatching(/invalid gitfile/) });
  });

  it("lists more uncommitted files than one default output buffer holds", () => {
    spawnSync("git", ["init", "-q", dir]);
    const name = "x".repeat(200);
    for (let n = 0; n < 5500; n++) writeFileSync(join(dir, `${name}-${n}`), "");
    expect(uncommittedFiles(dir)).toHaveLength(5500);
  });

  it("reads active and waiting sessions from the session files, not exited ones", () => {
    expect(activeSessions(dir)).toEqual([]);
    mkdirSync(join(dir, ".local-artifacts"));
    writeFileSync(join(dir, ".local-artifacts", "session-state-Plan-001.md"), "## Delegate run\n\nstatus: active — delegate, phase 2\n\n## Pair\n\nstatus: exited\n");
    writeFileSync(join(dir, ".local-artifacts", "session-state-Plan-002.md"), "## Pair\n\nstatus: boundary-wait — phase 1\n");
    writeFileSync(join(dir, ".local-artifacts", "notes.md"), "status: active — not a session file\n");
    expect(activeSessions(dir)).toEqual(["session-state-Plan-001.md: status: active — delegate, phase 2", "session-state-Plan-002.md: status: boundary-wait — phase 1"]);
  });
});
