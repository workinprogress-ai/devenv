// The run folder of orchestrated workers: records, reports and personal settings.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NO_LATER_FIELDS,
  AgentRecordError,
  agentsDir,
  canonicalRepo,
  listAllRecords,
  listRecords,
  normalizeTicket,
  readRecord,
  recordPath,
  releaseTicket,
  updateRecord,
  withAgentsLock,
  writeRecord,
  type WorkerRecord,
} from "../../lib/domain/agents/records.ts";
import {
  AgentReportError,
  formatReport,
  parseNote, parseQuestion,
  parseReport,
  readReportsAfter,
  validateReport,
  writeReport,
  type ReportInput, type ReportQuestion,
} from "../../lib/domain/agents/reports.ts";
import { AgentSettingsError, DEFAULT_AGENT_SETTINGS, parseAgentSettings, readAgentSettings, settingsPath } from "../../lib/domain/agents/settings.ts";

vi.setConfig({ testTimeout: 60_000 });

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agents-records-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function record(over: Partial<WorkerRecord> = {}): WorkerRecord {
  return {
    run: "run-a",
    worker: "w1",
    orchestrator: "orchestrator",
    ticket: "acme/app#1",
    skill: "devenv-plan",
    attended: true,
    changesCode: false,
    repo: "/repos/app",
    cli: "claude",
    cliVersion: "2.1.0",
    model: "",
    effort: "",
    sessionId: "",
    name: "run-a-w1",
    startedAt: "2026-01-01T00:00:00Z",
    ended: false,
    released: false,
    handledReports: 0,
    reportsAtSend: 0,
    shownReports: 0,
    shownSilence: "",
    handledSilence: "",
    heldSince: "",
    ...NO_LATER_FIELDS,
    ...over,
  };
}

describe("worker records", () => {
  it("reads a record from before a field was added", () => {
    writeRecord(dir, record({ plan: "/p.md" }));
    const before = Object.fromEntries(Object.entries(record()).filter(([k]) => !(k in NO_LATER_FIELDS)));
    writeFileSync(recordPath(dir, "run-a", "w1"), JSON.stringify(before));
    expect(readRecord(dir, "run-a", "w1")).toEqual(record());
    writeFileSync(recordPath(dir, "run-a", "w1"), JSON.stringify({ ...before, plan: 1 }));
    expect(() => readRecord(dir, "run-a", "w1")).toThrow(/"plan"/);
  });

  it("uses DEVENV_AGENTS_DIR when set, else .runtime/agents under the root", () => {
    expect(agentsDir("/root", {})).toBe("/root/.runtime/agents");
    expect(agentsDir("/root", { DEVENV_AGENTS_DIR: "/elsewhere" })).toBe("/elsewhere");
  });

  it("round-trips a record and lists records of all runs", () => {
    writeRecord(dir, record());
    writeRecord(dir, record({ run: "run-b", worker: "w9", ticket: "acme/app#2" }));
    expect(readRecord(dir, "run-a", "w1")).toEqual(record());
    expect(readRecord(dir, "run-a", "nope")).toBeNull();
    expect(listRecords(dir, "run-a").map((r) => r.worker)).toEqual(["w1"]);
    expect(listAllRecords(dir).map((r) => `${r.run}/${r.worker}`)).toEqual(["run-a/w1", "run-b/w9"]);
  });

  it("leaves no temporary file behind", () => {
    writeRecord(dir, record());
    expect(readdirSync(join(dir, "run-a", "workers"))).toEqual(["w1.json"]);
  });

  it("refuses names that are not safe file names", () => {
    expect(() => writeRecord(dir, record({ worker: "../x" }))).toThrow(AgentRecordError);
    expect(() => writeRecord(dir, record({ run: "" }))).toThrow(/run name/);
  });

  it("fails loudly on a damaged record instead of skipping it", () => {
    writeRecord(dir, record());
    writeFileSync(recordPath(dir, "run-a", "w1"), "{not json");
    expect(() => listAllRecords(dir)).toThrow(/not valid JSON/);
    writeFileSync(recordPath(dir, "run-a", "w1"), JSON.stringify({ ...record(), released: "no" }));
    expect(() => listAllRecords(dir)).toThrow(/"released"/);
  });

  it("updates one record and releases the ended workers of a ticket in every run", () => {
    writeRecord(dir, record());
    writeRecord(dir, record({ worker: "w2" }));
    writeRecord(dir, record({ worker: "w3", ticket: "acme/app#2" }));
    expect(updateRecord(dir, "run-a", "w1", (r) => { r.ended = true; }).ended).toBe(true);
    expect(() => updateRecord(dir, "run-a", "zz", () => {})).toThrow(/no worker "zz"/);
    writeRecord(dir, record({ run: "run-b", ended: true }));
    // w2 has not ended, so it keeps its place; the other run's ended worker is released too.
    expect(releaseTicket(dir, "acme/app#1")).toBe(2);
    expect(listAllRecords(dir).map((r) => `${r.run}/${r.worker} ${r.released}`)).toEqual(["run-a/w1 true", "run-a/w2 false", "run-a/w3 false", "run-b/w1 true"]);
  });

  it("gives one ticket and one repo one spelling", () => {
    expect(normalizeTicket(" Acme/App#41 ")).toBe("acme/app#41");
    const file = join(dir, "t.md");
    writeFileSync(file, "x");
    symlinkSync(file, join(dir, "link.md"));
    expect(normalizeTicket(join(dir, "link.md"))).toBe(realpathSync(file));
    expect(normalizeTicket(`${dir}/./t.md`)).toBe(realpathSync(file));
    expect(normalizeTicket("acme/app#041")).toBe("acme/app#41");
    for (const odd of ["acme/app/#41", "./app#41"]) expect(normalizeTicket(odd)).toMatch(/^\//);
    expect(() => normalizeTicket("https://github.com/acme/app/issues/41")).toThrow(/not owner\/repo#N/);
    expect(() => normalizeTicket("acme/app#41\nagenda: x")).toThrow(AgentRecordError);
    const repo = join(dir, "repo");
    mkdirSync(join(repo, "src"), { recursive: true });
    spawnSync("git", ["init", "-q", repo]);
    expect(canonicalRepo(join(repo, "src"))).toBe(realpathSync(repo));
    expect(canonicalRepo(dir)).toBe(realpathSync(dir));
  });

  it("runs under the lock and frees it afterwards, also when fn throws", () => {
    expect(withAgentsLock(dir, () => 7)).toBe(7);
    expect(() => withAgentsLock(dir, () => { throw new Error("boom"); })).toThrow("boom");
    expect(withAgentsLock(dir, () => "again")).toBe("again");
  });

  it("serializes check-then-record between processes: one of many starters wins", async () => {
    const lib = join(__dirname, "../../lib/domain/agents/records.ts");
    const script = `
      import { withAgentsLock, listAllRecords, writeRecord } from ${JSON.stringify(lib)};
      const [dir, worker] = process.argv.slice(2);
      const rec = ${JSON.stringify(record())};
      withAgentsLock(dir, () => {
        if (listAllRecords(dir).length > 0) { console.log("refused"); return; }
        const until = Date.now() + 150; while (Date.now() < until) {}
        writeRecord(dir, { ...rec, worker });
        console.log("started");
      });`;
    const file = join(dir, "starter.ts");
    writeFileSync(file, script);
    const agents = join(dir, "agents");
    mkdirSync(agents);
    const outs = await Promise.all(
      [1, 2, 3, 4, 5].map(
        (n) =>
          new Promise<string>((resolve) => {
            let out = "";
            const p = spawn("node", [file, agents, `w${n}`]);
            p.stdout.on("data", (d: Buffer) => (out += d.toString()));
            p.stderr.on("data", (d: Buffer) => (out += d.toString()));
            p.on("close", () => resolve(out.trim()));
          }),
      ),
    );
    expect(outs.filter((o) => o === "started")).toHaveLength(1);
    expect(outs.filter((o) => o === "refused")).toHaveLength(4);
    expect(listAllRecords(agents)).toHaveLength(1);
  });
});

const input = (over: Partial<ReportInput> = {}): ReportInput => ({ state: "handback", summary: "It went well.", questions: [], decisions: [], result: "", where: [], notChecked: [], notes: [], ...over });

describe("worker reports", () => {
  it("reads question kinds and rejects anything else", () => {
    expect(parseQuestion("quick: which port?")).toEqual({ kind: "quick", text: "which port?" });
    expect(parseQuestion("discuss: the data\n  model")).toEqual({ kind: "discuss", text: "the data model" });
    expect(typeof parseQuestion("which port?")).toBe("string");
  });

  it("keeps an approval on one line, whatever line breaks its text has", () => {
    const q = parseQuestion("approve: the\u2028plan\rand\u2029more | /r/a.md") as ReportQuestion;
    const text = formatReport({ ...input({ questions: [{ ...q, fingerprint: "sha256-1" }] }), worker: "w", number: 1, at: "t" });
    expect(parseReport(text, 1, "x").questions).toEqual([{ kind: "approve", text: "the plan and more", file: "/r/a.md", fingerprint: "sha256-1" }]);
  });

  it("reads a note whose words hold bars, and rejects one without its three parts", () => {
    expect(parseNote("user: acme/app#7 | use a | b, not c | the API\n  changes")).toEqual({ source: "user", ticket: "acme/app#7", text: "use a | b, not c", effect: "the API changes" });
    expect(parseNote("finding: acme/app#7 | x | y")).toMatchObject({ source: "finding" });
    for (const bad of ["acme/app#7 | x | y", "user: acme/app#7 | x", "user: acme/app#7 | | y"]) expect(typeof parseNote(bad)).toBe("string");
  });

  it("requires what each state needs", () => {
    expect(validateReport(input({ state: "question" }))).toHaveLength(1);
    expect(validateReport(input({ state: "done" }))).toHaveLength(1);
    expect(validateReport(input({ state: "done", result: "x", questions: [{ kind: "quick", text: "q" }] }))).toHaveLength(1);
    expect(validateReport(input({ state: "done", result: "x" }))).toEqual([]);
    expect(validateReport(input({ state: "user-present", summary: "" }))).toEqual([]);
    for (const state of ["question", "handback", "done"] as const) expect(validateReport(input({ state, summary: " ", result: "x" })).join()).toMatch(new RegExp(`"${state}" report needs --summary`));
  });

  it("round-trips a full report through its file format", () => {
    const full = {
      ...input({
        state: "question",
        summary: "The draft stands.\n\n## One choice is open",
        questions: [{ kind: "quick", text: "A or B?" }, { kind: "discuss", text: "the schema" }],
        decisions: ["kept the old name"],
        result: "Draft written.\n\nSecond paragraph.",
        where: [".local-artifacts/Plan-issue-1-001.md"],
        notChecked: ["the migration"],
      }),
      worker: "w1",
      number: 3,
      at: "2026-01-01T00:00:00.000Z",
    };
    expect(parseReport(formatReport(full), 3, "x")).toEqual(full);
    const bare = { ...input({ state: "user-present", summary: "" }), worker: "w1", number: 1, at: "2026-01-01T00:00:00.000Z" };
    expect(parseReport(formatReport(bare), 1, "x")).toEqual(bare);
    // A report from before there were summaries.
    expect(parseReport(formatReport({ ...full, summary: "" }), 3, "x").summary).toBe("");
  });

  it("keeps a result that looks like the format itself", () => {
    const result = "Plan written.\n\n## Summary\n- three phases\n## Questions\n- should we rename it?\n\\## kept\n<!-- /agent-report -->\n## Where\n- nowhere";
    writeReport(dir, "run-a", "w1", input({ state: "done", result, where: ["plan.md"] }));
    expect(readReportsAfter(dir, "run-a", "w1", 0)[0]).toMatchObject({ result, where: ["plan.md"], questions: [] });
  });

  it("leaves nothing but numbered reports behind", () => {
    writeReport(dir, "run-a", "w1", input());
    expect(readdirSync(join(dir, "run-a", "reports", "w1"))).toEqual(["001.md"]);
  });

  it("rejects a file without a report block", () => {
    expect(() => parseReport("hello", 1, "f.md")).toThrow(AgentReportError);
  });

  it("numbers reports in order and reads those after a given number", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    expect(writeReport(dir, "run-a", "w1", input(), now).number).toBe(1);
    expect(writeReport(dir, "run-a", "w1", input({ state: "done", result: "ok" }), now).number).toBe(2);
    expect(readReportsAfter(dir, "run-a", "w1", 0).map((r) => r.state)).toEqual(["handback", "done"]);
    expect(readReportsAfter(dir, "run-a", "w1", 1).map((r) => r.number)).toEqual([2]);
    expect(readReportsAfter(dir, "run-a", "other", 0)).toEqual([]);
    expect(() => writeReport(dir, "run-a", "w1", input({ state: "question" }))).toThrow(/needs at least one/);
  });
});

describe("personal settings", () => {
  it("falls back to the defaults when there is no file", () => {
    expect(readAgentSettings(dir)).toEqual(DEFAULT_AGENT_SETTINGS);
  });

  it("reads a partial file over the defaults", () => {
    mkdirSync(join(dir, ".runtime", "config"), { recursive: true });
    writeFileSync(settingsPath(dir), JSON.stringify({ limit: 2, levels: { claude: { standard: { model: "small" } } } }));
    expect(readAgentSettings(dir)).toEqual({ ...DEFAULT_AGENT_SETTINGS, limit: 2, levels: { claude: { standard: { model: "small", effort: "" } } } });
  });

  it("names the field in every refusal", () => {
    expect(() => parseAgentSettings("[]", "f")).toThrow(AgentSettingsError);
    expect(() => parseAgentSettings('{"limit":0}', "f")).toThrow(/limit/);
    for (const cli of ["vim", "copilot"]) expect(() => parseAgentSettings(JSON.stringify({ cli }), "f")).toThrow(/cli/);
    expect(() => parseAgentSettings('{"speed":1}', "f")).toThrow(/speed/);
    expect(() => parseAgentSettings("{", "f")).toThrow(/not valid JSON/);
    expect(() => parseAgentSettings('{"model":"small"}', "f")).toThrow(/agent-config set claude\.standard\.model=small$/);
    for (const levels of [[], { vim: {} }, { claude: { huge: {} } }, { claude: { standard: { effort: "low" } } }, { claude: { standard: { model: "" } } }, { claude: { standard: { model: "a", speed: 1 } } }]) {
      expect(() => parseAgentSettings(JSON.stringify({ levels }), "f"), JSON.stringify(levels)).toThrow(AgentSettingsError);
    }
  });
});
