// The agent-* tools, run as processes against the stand-in CLI.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { planApproval } from "../../lib/domain/agents/approval.ts";
import { BRIEF_HEADER } from "../../lib/domain/agents/brief.ts";
import { claudeLogPath } from "../../lib/domain/agents/claude-adapter.ts";
import { readReportsAfter } from "../../lib/domain/agents/reports.ts";
import { agentFixture, RUN, type AgentFixture } from "./harness/agent-fixture.ts";
import { REPO_ROOT, toolScript } from "./harness/run-tool.ts";
import { vscodeStub } from "./harness/vscode-stub.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let f: AgentFixture;
beforeEach(() => {
  f = agentFixture();
});
afterEach(() => f.remove());

const T1 = "acme/app#41";
const W1 = "plan-app-41";
const idle = (worker: string, state = "done"): void => f.stub.patch(f.record(worker).sessionId, (s) => { s.status = "idle"; s.state = state; });
const SUMMARY = ["--summary", "It went well."];
const report = (worker: string, args: string[]): number => f.tool("agent-report", [...args, ...(args.includes("note") || args.includes("user-present") ? [] : SUMMARY)], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: worker }).status;
const wait = (args: string[] = []): { events: { worker: string; event: string; open?: string; report?: { number: number; state: string } }[]; pending: number; note?: string; timed_out?: boolean } =>
  // A wait goes on until the last worker has ended, so every test gives it a limit; a later --timeout replaces this one.
  JSON.parse(f.tool("agent-wait", ["--run", RUN, "--interval", "0.2", "--timeout", "20", ...args]).stdout);

/** The command for the user's own terminal; it names the run folder because this one is not the usual. */
const opens = (worker: string): string => `DEVENV_AGENTS_DIR=${f.agents} agent-open --run ${RUN} --worker ${worker} --terminal`;

describe("agent-start", () => {
  it("starts the worker with its brief and records it", () => {
    const r = f.start(T1, ["--orchestrator", "main", "--model", "small"]);
    expect(r.output).toMatch(/started worker plan-app-41 \(run run-a\)/);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/kind: attended, documents/);
    expect(r.stdout).toMatch(/cli: claude 9\.9\.9 \| level: \(none\) \| model: small \| effort: \(none\)/);
    const rec = f.record(W1);
    expect(rec).toMatchObject({ ticket: T1, skill: "devenv-plan", attended: true, changesCode: false, repo: f.repo, cli: "claude", cliVersion: "9.9.9", model: "small", name: "run-a-plan-app-41", ended: false, released: false, orchestrator: "main" });
    const session = f.stub.sessions()[0]!;
    expect(session.sessionId).toBe(rec.sessionId);
    expect(session.messages![0]).toMatch(new RegExp(`^${BRIEF_HEADER}\\nrun: run-a\\nworker: plan-app-41\\norchestrator: main\\nticket: acme/app#41\\n`));
    expect(session.messages![0]).toMatch(/saved in \.local-artifacts\/ before you report.*look in the file for answers on lines that start with ">>"/);
    expect(session.messages![0]).not.toMatch(/run-sheet:/);
  });

  it("keeps the launcher's and the orchestrator's variables away from the worker", () => {
    f.start(T1, [], { DEVENV_REPO: "acme/other" });
    const call = f.stub.calls().find((c) => c.args.includes("--name"))!;
    expect(call.env["DEVENV_IN_TOOL"]).toBeUndefined();
    expect(call.env["CLAUDE_CODE_SESSION_ID"]).toBeUndefined();
    expect(call.env["CLAUDE_CODE_MESSAGING_TOKEN"]).toBeUndefined();
    for (const name of ["DEVENV_AGENT_WORKER", "DEVENV_REPO", "DEVENV_AGENTS_DIR"]) expect(call.env[name]).toBeUndefined();
    const settings = JSON.parse(call.args[call.args.indexOf("--settings") + 1]!) as { env: Record<string, string> };
    expect(settings.env).toMatchObject({ DEVENV_IN_TOOL: "", DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: W1, DEVENV_AGENTS_DIR: f.agents });
    expect(settings.env["PATH"]!.split(":")).toContain(join(toolScript("x"), "..", ".."));
    expect(JSON.stringify(call)).not.toContain("orchestrator-token");
  });

  it("prints everything and starts nothing with --dry-run", () => {
    const r = f.start(T1, ["--dry-run"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/would start worker plan-app-41/);
    expect(r.stdout).toContain(BRIEF_HEADER);
    expect(f.stub.sessions()).toEqual([]);
    expect(f.tool("agent-list", []).stdout).toMatch(/no workers/);
  });

  it("refuses a start from inside a worker, by its environment or its session ID", () => {
    const r = f.start(T1, [], { DEVENV_AGENT_WORKER: "someone" });
    expect(r.status).toBe(3);
    expect(r.stdout).toMatch(/refused: a worker cannot start workers/);
    expect(f.start(T1).status).toBe(0);
    const bySession = f.start("acme/app#42", [], { CLAUDE_CODE_SESSION_ID: f.record(W1).sessionId });
    expect(bySession.status).toBe(3);
    expect(f.stub.sessions()).toHaveLength(1);
  });

  it("refuses a second active worker for the ticket and a new ticket over the limit", () => {
    expect(f.start(T1).status).toBe(0);
    const again = f.start(T1, ["--worker", "other", "--json"]);
    expect(again.status).toBe(3);
    expect((JSON.parse(again.stdout) as { refusals: string[] }).refusals[0]).toMatch(/already has an active worker/);
    for (const n of [2, 3, 4, 5, 6]) expect(f.start(`acme/app#${n}`).status).toBe(0);
    const seventh = f.start("acme/app#7");
    expect(seventh.status).toBe(3);
    expect(seventh.stdout).toMatch(/6 tickets are in work and the limit is 6/);
  });

  it("holds a start back on warnings until the user confirmed them", () => {
    writeFileSync(join(f.repo, "dirty.txt"), "x");
    const held = f.start(T1);
    expect(held.status).toBe(3);
    expect(held.stdout).toMatch(/warning: .* has 1 uncommitted file\(s\): dirty\.txt/);
    const token = /--confirm-warnings ([0-9a-f]{8})$/m.exec(held.stdout)![1]!;
    expect(f.start(T1, ["--confirm-warnings", "yes"]).status).toBe(3);
    // Another warning came up, so the old confirmation no longer covers them.
    mkdirSync(join(f.repo, ".local-artifacts"));
    writeFileSync(join(f.repo, ".local-artifacts", "session-state-x.md"), "status: active — pair\n");
    const changed = f.start(T1, ["--confirm-warnings", token, "--json"]);
    expect(changed.status).toBe(3);
    expect(f.stub.sessions()).toEqual([]);
    // One more file is the same warning.
    writeFileSync(join(f.repo, "dirty3.txt"), "x");
    const ok = f.start(T1, ["--confirm-warnings", (JSON.parse(changed.stdout) as { confirm_token: string }).confirm_token]);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/warning \(confirmed\)/);
  });

  it("takes a confirmation only for the start it was shown for", () => {
    writeFileSync(join(f.repo, "dirty.txt"), "x");
    const token = /--confirm-warnings ([0-9a-f]{8})$/m.exec(f.start(T1).stdout)![1]!;
    expect(f.start("acme/app#42", ["--confirm-warnings", token]).status).toBe(3);
    expect(f.start(T1, ["--run", "run-b", "--confirm-warnings", token]).status).toBe(3);
    expect(f.stub.sessions()).toEqual([]);
    expect(f.start(T1, ["--confirm-warnings", token]).status).toBe(0);
  });

  it.skipIf(process.getuid?.() === 0)("leaves no record when the folder for notes cannot be created", () => {
    chmodSync(f.repo, 0o555);
    try {
      const r = f.start(T1);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/EACCES/);
      expect(existsSync(recordFile())).toBe(false);
    } finally {
      chmodSync(f.repo, 0o755);
    }
    expect(f.start(T1).status).toBe(0);
  });

  it("refuses a plan written for the same issue number in another repo", () => {
    const plan = `<!-- DEVENV_ARTIFACT_V1\ndoc_id: dv1:acme/other:issue-41:plan:p\nartifact_type: plan\nissue_number: 41\ntarget_repos: acme/app\n-->\n# Plan\n\n## Phases\n\n### Phase 1 — Build\n\n- [ ] **1.1 [S] do it**\n`;
    const approval = planApproval(plan, "1 unattended");
    if (!approval.ok) throw new Error("fixture plan is not approvable");
    const planFile = join(f.dir, "Plan-001.md");
    writeFileSync(planFile, plan);
    writeFileSync(join(f.dir, "session-state-Plan-001.md"), `## plan — approved 2026-01-01T00:00:00Z\n\nagenda: 1 unattended\napproval: ${approval.fingerprint}\n`);
    const r = f.start(T1, ["--skill", "devenv-delegate", "--plan", planFile]);
    expect(r.status).toBe(3);
    expect(r.stdout).toMatch(/refused: the plan was written for acme\/other#41/);
  });

  it("lets exactly one of several simultaneous starts for a ticket through", async () => {
    const env = { ...process.env, ...f.stub.env({ DEVENV_AGENTS_DIR: f.agents }) };
    const starts = ["a", "b", "c"].map(
      (w) =>
        new Promise<number>((resolve) => {
          const p = spawn("node", [toolScript("agent-start"), "--run", RUN, "--ticket", T1, "--skill", "devenv-plan", "--repo", f.repo, "--commission", "x", "--worker", w], { env, stdio: "ignore" });
          p.on("close", (code) => resolve(code ?? -1));
        }),
    );
    expect((await Promise.all(starts)).sort()).toEqual([0, 3, 3]);
    expect(f.stub.sessions()).toHaveLength(1);
  });

  it("starts a delegate run only with a recorded approval that still matches the plan", () => {
    const plan = `<!-- DEVENV_ARTIFACT_V1\ndoc_id: p\nartifact_type: plan\ntarget_repos: acme/app\n-->\n# Plan\n\n## Phases\n\n### Phase 1 — Build\n\n- [ ] **1.1 [S] do it**\n`;
    mkdirSync(join(f.repo, ".local-artifacts"));
    writeFileSync(join(f.repo, ".git", "info", "exclude"), ".local-artifacts/\n");
    spawnSync("git", ["-C", f.repo, "remote", "add", "origin", "https://example.com/Acme/App.git"]);
    const planFile = join(f.repo, ".local-artifacts", "Plan-issue-41-001.md");
    writeFileSync(planFile, plan);
    const delegate = (extra: string[] = []): ReturnType<AgentFixture["tool"]> =>
      f.tool("agent-start", ["--run", RUN, "--ticket", T1, "--skill", "devenv-delegate", "--repo", f.repo, "--commission", "Execute the plan.", ...extra]);
    expect(delegate().status).toBe(2);
    const none = delegate(["--plan", planFile]);
    expect(none.status).toBe(3);
    expect(none.stdout).toMatch(/needs an approved agenda: no session file/);

    const approval = planApproval(plan, "1 unattended");
    if (!approval.ok) throw new Error("fixture plan is not approvable");
    const sessionFile = join(f.repo, ".local-artifacts", "session-state-Plan-issue-41-001.md");
    writeFileSync(sessionFile, `## plan — approved 2026-01-01T00:00:00Z\n\nagenda: 1 unattended\napproval: ${approval.fingerprint}\n`);
    writeFileSync(planFile, plan.replace("Build", "Build something else"));
    expect(delegate(["--plan", planFile]).stdout).toMatch(/the plan changed since the agenda was approved/);

    // An open prerequisite does not touch the approval; it holds the start back until the user has confirmed it.
    writeFileSync(planFile, plan.replace("## Phases", "## Prerequisites\n\n- [ ] acme/lib#12 is released — check: `false` — for: phase 1\n\n## Phases"));
    const held = delegate(["--plan", planFile]);
    expect(held.status).toBe(3);
    expect(held.stdout).toMatch(/warning: the plan needs something that is not marked as met: acme\/lib#12 is released \(for phase 1; check: `false`\)/);
    const token = /--confirm-warnings ([0-9a-f]{8})$/m.exec(held.stdout)![1]!;
    expect(delegate(["--plan", planFile, "--confirm-warnings", token, "--dry-run"]).status).toBe(0);
    // The plan of another skill is not judged.
    expect(f.start("acme/app#42", ["--skill", "devenv-pair", "--plan", planFile, "--dry-run"]).status).toBe(0);

    writeFileSync(planFile, plan.replace("- [ ] **1.1", "- [x] **1.1"));
    const ok = delegate(["--plan", planFile]);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/kind: unattended, code/);
    const session = f.stub.sessions()[0]!;
    expect(session.launchArgs).toContain("--disallowedTools");
    expect(session.messages![0]).toMatch(new RegExp(`^agenda: ${planFile.replace(/[.]/g, "\\.")} \\| approved: 1 unattended \\| approval: ${approval.fingerprint}$`, "m"));
  });

  it("judges a skill, a ticket and a repo by what they are, not by how they are spelled", () => {
    for (const skill of ["devenv-delegate/", "./devenv-delegate", "devenv-plan/../devenv-delegate"]) expect(f.start(T1, ["--skill", skill, "--worker", "w"]).status).toBe(2);
    mkdirSync(join(f.repo, "src"));
    expect(f.start(T1, ["--skill", "devenv-pair"]).status).toBe(0);
    expect(f.start("Acme/App#41", ["--worker", "again"]).stdout).toMatch(/already has an active worker/);
    const sub = f.start("acme/app#42", ["--skill", "devenv-pair", "--repo", join(f.repo, "src")]);
    expect(sub.stdout).toMatch(/refused: .* is occupied by ticket acme\/app#41/);
    expect(f.start("https://example.com/acme/app/issues/43").status).toBe(2);
    expect(f.start(join(f.dir, "no-such-ticket.md")).status).toBe(2);
    expect(f.stub.sessions()).toHaveLength(1);
  });

  /** A `claude` in front of the stand-in; $REAL is the stand-in. */
  const wrap = (body: string): Record<string, string> => {
    const wrapper = join(f.dir, "wrap");
    mkdirSync(wrapper, { recursive: true });
    writeFileSync(join(wrapper, "claude"), `#!/usr/bin/env bash\nREAL="${join(f.stub.binDir, "claude")}"\n${body}\nexec "$REAL" "$@"\n`, { mode: 0o755 });
    return { PATH: `${wrapper}:${f.stub.env()["PATH"]}` };
  };
  const recordFile = (): string => join(f.agents, RUN, "workers", `${W1}.json`);

  it("takes the kind the user chose, and warns before it counts a code skill as documents only", () => {
    expect(f.start(T1, ["--kind", "unattended"]).stdout).toMatch(/kind: unattended, documents \(chosen/);
    expect(f.record(W1)).toMatchObject({ attended: false, changesCode: false });
    expect(f.stub.sessions()[0]!.launchArgs).toContain("AskUserQuestion");
    const lowered = f.start("acme/app#42", ["--skill", "devenv-pair", "--changes", "documents"]);
    expect(lowered.status).toBe(3);
    expect(lowered.stdout).toMatch(/writes documents only/);
    expect(f.start("acme/app#43", ["--kind", "alone"]).status).toBe(2);
    expect(f.start("acme/app#43", ["--skill", "devenv-delegate", "--changes", "documents"]).stderr).toMatch(/always runs unattended/);
  });

  it("stops a worker that was ended while it was starting", () => {
    const r = f.start(T1, [], wrap(`if [ "$1" = "--bg" ]; then sed -i 's/"ended": false/"ended": true/' "${recordFile()}"; fi`));
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/was ended with agent-stop in the meantime/);
    expect(f.stub.sessions()[0]!.pid).toBeUndefined();
  });

  it("does not end a worker that is just being started", () => {
    f.start(T1);
    writeFileSync(recordFile(), JSON.stringify({ ...f.record(W1), sessionId: "", name: "not-listed-yet" }));
    const r = f.tool("agent-stop", ["--run", RUN, "--all"]);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/just being started/);
    expect(f.record(W1).ended).toBe(false);
  });

  it("finds and stops a session that a failed start left behind, also when the listing lags", () => {
    const env = wrap(`if [ "$1" = "--bg" ]; then "$REAL" "$@" >/dev/null; echo "cut off" >&2; exit 1; fi
n="${f.dir}/looks"; if [ "$1" = "agents" ] && [ "$(wc -l < "$n" 2>/dev/null || echo 0)" -lt 2 ]; then echo x >> "$n"; echo "[]"; exit 0; fi`);
    const r = f.start(T1, [], env);
    expect(r.status).toBe(1);
    expect(f.stub.sessions()[0]!.pid).toBeUndefined();
    expect(existsSync(recordFile())).toBe(false);
  });

  it("keeps the record when a session may be left", () => {
    const r = f.start(T1, [], wrap(`if [ "$1" = "agents" ]; then echo "[]"; exit 0; fi; if [ "$1" = "stop" ]; then echo "no" >&2; exit 1; fi`));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/stays on record until agent-stop ends it/);
    expect(f.record(W1).ended).toBe(false);
  });

  it("counts up the default worker ID when a ticket needs the same skill again", () => {
    f.start(T1);
    idle(W1);
    f.tool("agent-stop", ["--run", RUN, "--worker", W1]);
    expect(f.start(T1).stdout).toMatch(/started worker plan-app-41-2 /);
  });

  it("explains an untrusted folder and records nothing", () => {
    f.stub.setUntrusted(true);
    const r = f.start(T1);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/does not trust/);
    expect(f.tool("agent-list", []).stdout).toMatch(/no workers/);
  });

  it("rejects unknown skills, missing options and unsafe names as usage errors", () => {
    expect(f.tool("agent-start", ["--run", RUN]).status).toBe(2);
    expect(f.start(T1, ["--skill", "devenv-nope"]).status).toBe(2);
    expect(f.start(T1, ["--worker", "../x"]).status).toBe(2);
    expect(f.start(T1, ["--cli", "vim"]).status).toBe(2);
  });
});

describe("agent-report", () => {
  beforeEach(() => {
    expect(f.start(T1).status).toBe(0);
  });

  it("writes numbered reports under the worker's identity from the environment", () => {
    expect(report(W1, ["--state", "question", "--question", "quick: A or B?", "--decision", "kept the name", "--not-checked", "the migration"])).toBe(0);
    writeFileSync(join(f.repo, "plan.md"), "x");
    expect(report(W1, ["--state", "done", "--result", "Plan written.", "--where", "plan.md"])).toBe(0);
    const reports = readReportsAfter(f.agents, RUN, W1, 0);
    expect(reports.map((r) => [r.number, r.state])).toEqual([[1, "question"], [2, "done"]]);
    expect(reports[0]).toMatchObject({ questions: [{ kind: "quick", text: "A or B?" }], decisions: ["kept the name"], notChecked: ["the migration"] });
  });

  it("records each place in full, and refuses a file that does not exist", () => {
    mkdirSync(join(f.repo, "sub"));
    writeFileSync(join(f.repo, "sub", "draft.md"), "x");
    const places = ["sub/draft.md", "sub", f.repo, "https://example.com/issues/41#comment-1", "acme/app#41", "#41"];
    expect(report(W1, ["--state", "handback", ...places.flatMap((p) => ["--where", p])])).toBe(0);
    expect(readReportsAfter(f.agents, RUN, W1, 0)[0]!.where).toEqual([join(f.repo, "sub", "draft.md"), join(f.repo, "sub"), f.repo, ...places.slice(3)]);
    const r = f.tool("agent-report", ["--state", "handback", "--where", "missing.md", ...SUMMARY], { DEVENV_AGENT_RUN: RUN, DEVENV_AGENT_WORKER: W1 });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/missing\.md, which does not exist; save the file first/);
    expect(readReportsAfter(f.agents, RUN, W1, 0)).toHaveLength(1);
  });

  it("rejects a report that does not fit its state", () => {
    expect(report(W1, ["--state", "question"])).toBe(2);
    expect(report(W1, ["--state", "done"])).toBe(2);
    expect(report(W1, ["--state", "question", "--question", "A or B?"])).toBe(2);
    expect(report(W1, ["--state", "finished", "--result", "x"])).toBe(2);
    expect(readReportsAfter(f.agents, RUN, W1, 0)).toEqual([]);
  });

  it("finds the worker by run and ticket in a session the user opened themselves", () => {
    const r = f.tool("agent-report", ["--state", "user-present", "--run", RUN, "--ticket", T1]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/orchestrator now knows that the user is here/);
    expect(f.record(W1).heldSince).not.toBe("");
    expect(readReportsAfter(f.agents, RUN, W1, 0)[0]!.state).toBe("user-present");
  });

  it("refuses a worker or ticket the run does not have, and a session without identity", () => {
    expect(report("ghost", ["--state", "handback"])).toBe(3);
    expect(f.tool("agent-report", ["--state", "handback", "--run", RUN, "--ticket", "acme/app#99", ...SUMMARY]).status).toBe(3);
    expect(f.tool("agent-report", ["--state", "handback", ...SUMMARY]).status).toBe(2);
  });
});

describe("agent-list", () => {
  it("shows state, new reports, a held worker and a changed CLI version", () => {
    f.start(T1);
    f.start("acme/app#42");
    idle(W1);
    report(W1, ["--state", "handback"]);
    wait();
    f.tool("agent-open", ["--run", RUN, "--worker", W1]);
    report("plan-app-42", ["--state", "question", "--question", "quick: x?"]);
    writeFileSync(join(f.agents, RUN, "workers", "plan-app-42.json"), JSON.stringify({ ...f.record("plan-app-42"), cliVersion: "1.0.0" }));
    const out = f.tool("agent-list", ["--run", RUN]).stdout;
    expect(out).toMatch(/^RUN +WORKER +TICKET +SKILL +KIND +STATE +REPORTS +NOTES$/m);
    expect(out).toMatch(/plan-app-41 +acme\/app#41 +devenv-plan +attended, documents +stopped +0\/1 +open report 1; held by the user for \d+ s/);
    expect(out).toMatch(/plan-app-42 .* working +1\/1 +open report 1; claude is now 9\.9\.9, started with 1\.0\.0/);
    const json = JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { runs: string[]; workers: { worker: string; state: string }[] };
    expect(json.runs).toEqual([RUN]);
    expect(json.workers.map((w) => [w.worker, w.state])).toEqual([["plan-app-41", "stopped"], ["plan-app-42", "working"]]);
  });

  it("filters by --active, --ended or --waiting, and says why an ended worker's ticket keeps its repo", () => {
    f.start(T1, ["--skill", "devenv-commit"]);
    const first = "commit-app-41";
    idle(first);
    f.tool("agent-stop", ["--run", RUN, "--worker", first]);
    const listed = (flag: string): unknown[] => (JSON.parse(f.tool("agent-list", ["--json", flag]).stdout) as { workers: { worker: string }[] }).workers.map((w) => w.worker);
    expect(f.tool("agent-list", ["--ended"]).stdout).toMatch(/commit-app-41 .*repo kept for this ticket until its PR is open/);
    expect(f.tool("agent-list", ["--active"]).stdout).toBe("no workers that have not ended\n");
    f.start(T1, ["--skill", "devenv-open-pr", "--run", "run-b"]);
    expect(f.tool("agent-list", ["--run", RUN]).stdout).toMatch(/continued by open-pr-app-41/);
    const next = "open-pr-app-41";
    expect([listed("--active"), listed("--ended"), listed("--waiting")]).toEqual([[next], [first], []]);
    f.tool("agent-report", ["--state", "question", "--question", "quick: x?", ...SUMMARY], { DEVENV_AGENT_RUN: "run-b", DEVENV_AGENT_WORKER: next });
    f.stub.patch(f.record(next, "run-b").sessionId, (s) => { s.status = "idle"; });
    expect(listed("--waiting")).toEqual([next]);
    expect(f.tool("agent-list", ["--active", "--ended"]).status).toBe(2);
  });

  it("names the reports that still wait for an answer, also after they were shown", () => {
    f.start(T1);
    const open = (): number[] => (JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: { reports_open: number[] }[] }).workers[0]!.reports_open;
    expect(open()).toEqual([]);
    report(W1, ["--state", "question", "--question", "quick: a?"]);
    report(W1, ["--state", "handback"]);
    idle(W1);
    wait();
    wait(["--handled", W1]);
    expect(open()).toEqual([1, 2]);
    f.tool("agent-send", ["--run", RUN, "--worker", W1, "--relay", "yes"]);
    expect(open()).toEqual([]);
    report(W1, ["--state", "handback"]);
    expect(open()).toEqual([3]);
    report(W1, ["--state", "user-present"]);
    expect(open()).toEqual([]);
    report(W1, ["--state", "question", "--question", "quick: b?"]);
    expect(open()).toEqual([5]);
    report(W1, ["--state", "done", "--result", "written"]);
    expect(open()).toEqual([]);
    expect(f.tool("agent-list", []).stdout).toMatch(/reported done \(report 6\), not ended yet/);
    idle(W1);
    expect(f.tool("agent-send", ["--run", RUN, "--worker", W1, "--message", "The plan is not on the ticket."]).status).toBe(0);
    expect(f.tool("agent-list", []).stdout).not.toMatch(/reported done/);
  });

  it("lists the rest when one report cannot be read", () => {
    f.start(T1);
    f.start("acme/app#42");
    report(W1, ["--state", "handback"]);
    report("plan-app-42", ["--state", "question", "--question", "quick: x?"]);
    const broken = join(f.agents, RUN, "reports", W1, "001.md");
    writeFileSync(broken, "edited by hand\n");
    const r = f.tool("agent-list", []);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/plan-app-41 .* working .*report 1 cannot be read: .*no agent-report:v1 block/);
    expect(r.stdout).toMatch(/plan-app-42 .* working +1\/1 +open report 1$/m);
    f.tool("agent-wait", ["--run", RUN, "--handled", `${W1}:1`, "--interval", "0.2"]);
    expect(f.tool("agent-list", []).stdout).toMatch(/report 1 cannot be read/);
  });

  it("shows a session the user opened on their own", () => {
    f.start(T1);
    const rec = f.record(W1);
    f.stub.add({ id: "", sessionId: rec.sessionId, name: rec.name, cwd: f.repo, kind: "interactive", pid: 5, status: "idle" });
    expect(f.tool("agent-list", []).stdout).toMatch(/with-user .* open in a session of the user/);
  });

  it("sees a session that the user has attached to, and gives the command for that", async () => {
    f.start(T1);
    f.start("acme/app#42");
    idle(W1);
    const { sessionId } = f.record(W1);
    const workers = (): { state: string; open: string }[] => (JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: { state: string; open: string }[] }).workers;
    expect(workers()[0]).toMatchObject({ state: "idle", open: opens(W1) });
    const leave = await f.attach(sessionId.slice(0, 8));
    try {
      expect(workers().map((w) => w.state)).toEqual(["with-user", "working"]);
      expect(f.tool("agent-send", ["--run", RUN, "--worker", W1, "--message", "x"])).toMatchObject({ status: 3 });
      expect(f.tool("agent-stop", ["--run", RUN, "--worker", W1])).toMatchObject({ status: 3 });
      expect(f.stub.sessions()).toHaveLength(2);
      expect(f.stub.sessions()[0]!.messages).toHaveLength(1);
    } finally {
      await leave();
    }
    expect(workers()[0]!.state).toBe("idle");
    f.tool("agent-stop", ["--run", RUN, "--worker", W1]);
    expect(workers()[0]!.open).toBe("");
  });
});

describe("agent-wait", () => {
  beforeEach(() => {
    f.start(T1);
  });

  it("returns a report that arrived between two waits, again until it is handled", () => {
    report(W1, ["--state", "question", "--question", "quick: x?"]);
    idle(W1, "blocked");
    const first = wait();
    expect(first.events.map((e) => [e.worker, e.event, e.report?.number, e.report?.state])).toEqual([[W1, "report", 1, "question"]]);
    expect(first.events[0]!.open).toBe(opens(W1));
    expect(wait().events).toHaveLength(1);
    expect(wait(["--handled", `${W1}:1`, "--timeout", "0.5"])).toMatchObject({ events: [], pending: 1, timed_out: true });
    f.tool("agent-stop", ["--run", RUN, "--worker", W1]);
    const after = wait();
    expect(after).toMatchObject({ events: [], pending: 0 });
    expect(after.note).toMatch(/every worker of this run has ended/);
  });

  it("goes on while every worker waits for the user, notices a report of one that the user opened, and seldom asks the CLI", async () => {
    report(W1, ["--state", "handback"]);
    idle(W1);
    wait();
    const looks = (): number => f.stub.calls().filter((c) => c.args[0] === "agents").length;
    const before = looks();
    const waiting = new Promise<string>((resolve) => {
      let out = "";
      const p = spawn("node", [toolScript("agent-wait"), "--run", RUN, "--interval", "0.1", "--handled", `${W1}:1`], { env: { ...process.env, ...f.stub.env({ DEVENV_AGENTS_DIR: f.agents }) } });
      p.stdout.on("data", (d: Buffer) => (out += d.toString()));
      p.on("close", () => resolve(out));
    });
    await new Promise((r) => setTimeout(r, 2500));
    expect(looks() - before).toBe(1);
    report(W1, ["--state", "user-present"]);
    const got = JSON.parse(await waiting) as { events: { report: { state: string } }[]; pending: number };
    expect(got.events.map((e) => e.report.state)).toEqual(["user-present"]);
    expect(got.pending).toBe(1);
  });

  it("returns a report that arrives while it waits", async () => {
    const waiting = new Promise<string>((resolve) => {
      let out = "";
      const p = spawn("node", [toolScript("agent-wait"), "--run", RUN, "--interval", "0.2"], { env: { ...process.env, ...f.stub.env({ DEVENV_AGENTS_DIR: f.agents }) } });
      p.stdout.on("data", (d: Buffer) => (out += d.toString()));
      p.on("close", () => resolve(out));
    });
    await new Promise((r) => setTimeout(r, 700));
    report(W1, ["--state", "done", "--result", "ok"]);
    const got = JSON.parse(await waiting) as { events: { event: string; report: { state: string } }[] };
    expect(got.events.map((e) => [e.event, e.report.state])).toEqual([["report", "done"]]);
  });

  it("returns a worker that stopped without a report, and stays quiet once that is handled", () => {
    idle(W1);
    expect(wait().events.map((e) => e.event)).toEqual(["no-report"]);
    f.stub.patch(f.record(W1).sessionId, (s) => { delete s.pid; delete s.status; s.state = "stopped"; });
    expect(wait().events.map((e) => e.event)).toEqual(["no-report"]);
    expect(wait(["--handled", W1, "--timeout", "0.5"])).toMatchObject({ events: [], pending: 1, timed_out: true });
    expect(f.record(W1).handledSilence).toMatch(/^no-report@/);
  });

  it("returns a worker blocked in a dialog, and times out while one only works", () => {
    expect(wait(["--timeout", "0.5"])).toMatchObject({ events: [], pending: 1, timed_out: true });
    f.stub.patch(f.record(W1).sessionId, (s) => { s.status = "waiting"; s.state = "blocked"; s.waitingFor = "permission prompt"; });
    expect(wait().events.map((e) => e.event)).toEqual(["blocked"]);
  });

  it("keeps a report that arrives after the wait returned, whatever the orchestrator does next", () => {
    const late = (): number[] => wait().events.map((e) => e.report?.number ?? 0);
    report(W1, ["--state", "question", "--question", "quick: x?"]);
    expect(late()).toEqual([1]);
    report(W1, ["--state", "handback"]);
    idle(W1);
    expect(f.tool("agent-send", ["--run", RUN, "--worker", W1, "--relay", "yes"]).status).toBe(0);
    expect(late()).toEqual([2]);
    report(W1, ["--state", "handback"]);
    expect(wait(["--handled", W1]).events.map((e) => e.report?.number)).toEqual([3]);
    report(W1, ["--state", "done", "--result", "ok"]);
    idle(W1);
    const stopped = f.tool("agent-stop", ["--run", RUN, "--worker", W1]);
    expect(stopped.stdout).toMatch(/1 report\(s\) nobody has read yet/);
    expect(late()).toEqual([4]);
  });

  it("does not mark reports that do not exist yet", () => {
    report(W1, ["--state", "handback"]);
    idle(W1);
    wait(["--handled", `${W1}:12`, "--timeout", "0.5"]);
    expect(f.record(W1).handledReports).toBe(1);
  });

  it("fails when the CLI cannot be asked, instead of calling the workers gone", () => {
    f.stub.setListingFails(true);
    const r = f.tool("agent-wait", ["--run", RUN, "--interval", "0.1"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/cannot ask claude .* listing unavailable/);
    expect(f.tool("agent-list", []).stdout).toMatch(/ unknown /);
    expect(f.tool("agent-stop", ["--run", RUN, "--all"]).status).toBe(1);
    expect(f.record(W1).ended).toBe(false);
  });

  it("rejects bad numbers and unknown workers", () => {
    expect(f.tool("agent-wait", ["--run", RUN, "--interval", "0"]).status).toBe(2);
    expect(f.tool("agent-wait", ["--run", RUN, "--handled", "ghost"]).status).toBe(1);
    expect(f.tool("agent-wait", []).status).toBe(2);
  });
});

describe("agent-send", () => {
  const send = (args: string[]): ReturnType<AgentFixture["tool"]> => f.tool("agent-send", ["--run", RUN, "--worker", W1, ...args]);
  beforeEach(() => {
    f.start(T1);
  });

  it("refuses while the worker is working or open in a session of the user", () => {
    const busy = send(["--message", "hello"]);
    expect(busy.status).toBe(3);
    expect(busy.stderr).toMatch(/is working/);
    idle(W1);
    const rec = f.record(W1);
    f.stub.add({ id: "", sessionId: rec.sessionId, name: rec.name, cwd: f.repo, kind: "interactive", pid: 5, status: "idle" });
    expect(send(["--message", "hello"]).stderr).toMatch(/open in a session of the user/);
    expect(f.stub.sessions().find((s) => s.kind === "background")!.messages).toHaveLength(1);
  });

  it("says who is speaking, continues the same session and starts a new turn in the record", () => {
    idle(W1, "blocked");
    report(W1, ["--state", "question", "--question", "quick: A or B?"]);
    wait();
    const r = send(["--message", "Then finish the plan.", "--relay", "Take A."]);
    expect(r.status).toBe(0);
    const sessions = f.stub.sessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.messages![1]).toBe('[user, relayed] "Take A."\n\n[orchestrator] Then finish the plan.');
    expect(f.record(W1)).toMatchObject({ handledReports: 1, reportsAtSend: 1, handledSilence: "" });
    const resume = f.stub.calls().find((c) => c.args.includes("--resume"))!;
    expect(resume.env["DEVENV_IN_TOOL"]).toBeUndefined();
    expect(resume.env["CLAUDE_CODE_SESSION_ID"]).toBeUndefined();
  });

  it("needs --take-back for a worker that was handed to the user", () => {
    idle(W1);
    f.tool("agent-open", ["--run", RUN, "--worker", W1]);
    expect(send(["--message", "back to work"]).stderr).toMatch(/--take-back once the user says they are done/);
    expect(send(["--message", "back to work", "--take-back"]).status).toBe(0);
    expect(f.record(W1).heldSince).toBe("");
  });

  it("gets a worker back when it reports that the user is done", () => {
    f.tool("agent-report", ["--state", "user-present", "--run", RUN, "--ticket", T1]);
    idle(W1);
    expect(send(["--message", "x"]).status).toBe(3);
    report(W1, ["--state", "handback"]);
    expect(send(["--message", "x"]).status).toBe(0);
  });

  it("restores the record when the message did not arrive", () => {
    idle(W1);
    report(W1, ["--state", "handback"]);
    wait();
    f.tool("agent-open", ["--run", RUN, "--worker", W1]);
    const before = f.record(W1);
    const wrapper = join(f.dir, "wrap");
    mkdirSync(wrapper);
    writeFileSync(join(wrapper, "claude"), `#!/usr/bin/env bash\nif [ "$1" = "--bg" ]; then echo "no quota" >&2; exit 1; fi\nexec "${join(f.stub.binDir, "claude")}" "$@"\n`, { mode: 0o755 });
    const r = f.tool("agent-send", ["--run", RUN, "--worker", W1, "--message", "x", "--take-back"], { PATH: `${wrapper}:${f.stub.env()["PATH"]}` });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no quota/);
    expect(f.record(W1)).toEqual(before);
  });

  it("continues a killed worker once its own restart is overdue, and not before", () => {
    const { sessionId } = f.record(W1);
    f.stub.patch(sessionId, (s) => { delete s.pid; delete s.status; });
    expect(send(["--message", "x"]).stderr).toMatch(/is working \(its process is gone and restarts by itself\)/);
    const log = claudeLogPath(sessionId, f.repo, f.stub.env());
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, "{}\n");
    const old = new Date(Date.now() - 120_000);
    utimesSync(log, old, old);
    expect(f.tool("agent-list", []).stdout).toMatch(/plan-app-41 .* stopped /);
    expect(wait().events.map((e) => e.event)).toEqual(["no-report"]);
    expect(send(["--message", "x"]).status).toBe(0);
    expect(f.stub.sessions()).toHaveLength(1);
  });

  it.each([["agent-send", ["--message", "x"]], ["agent-open", []]] as const)("%s gives a worker that has reported the time to end its turn", async (tool, extra) => {
    report(W1, ["--state", "handback"]);
    const child = spawn(process.execPath, [join(REPO_ROOT, "tools", "ts", `${tool}.ts`), "--run", RUN, "--worker", W1, ...extra], { env: { ...process.env, ...f.stub.env(), DEVENV_AGENTS_DIR: f.agents } });
    await new Promise((r) => setTimeout(r, 1500));
    idle(W1);
    expect(await new Promise((r) => child.on("exit", r))).toBe(0);
    if (tool === "agent-send") expect(f.stub.sessions()[0]!.messages).toHaveLength(2);
    else expect(f.record(W1).heldSince).not.toBe("");
  });

  it("stops a worker that was ended while the message was on its way", () => {
    idle(W1);
    const file = join(f.agents, RUN, "workers", `${W1}.json`);
    const wrapper = join(f.dir, "wrap");
    mkdirSync(wrapper);
    writeFileSync(join(wrapper, "claude"), `#!/usr/bin/env bash\nif [ "$1" = "--bg" ]; then sed -i 's/"ended": false/"ended": true/' "${file}"; fi\nexec "${join(f.stub.binDir, "claude")}" "$@"\n`, { mode: 0o755 });
    const r = f.tool("agent-send", ["--run", RUN, "--worker", W1, "--message", "x"], { PATH: `${wrapper}:${f.stub.env()["PATH"]}` });
    expect(r.status).toBe(3);
    expect(f.stub.sessions()[0]!.pid).toBeUndefined();
  });

  it("is closed to workers, like every tool that steers one", () => {
    idle(W1);
    for (const [tool, args] of [["agent-send", ["--worker", W1, "--message", "x"]], ["agent-model", ["--worker", W1, "--model", "x"]], ["agent-open", ["--worker", W1]], ["agent-stop", ["--all"]], ["agent-wait", []]] as const) {
      const r = f.tool(tool, ["--run", RUN, ...args], { DEVENV_AGENT_WORKER: "other" });
      expect(r.status, tool).toBe(3);
      expect(r.stderr, tool).toMatch(/does not steer workers/);
      const reopened = f.tool(tool, ["--run", RUN, ...args], { CLAUDE_CODE_SESSION_ID: f.record(W1).sessionId });
      expect(reopened.stderr, tool).toMatch(/does not steer workers/);
    }
  });

  it("needs a message, and sends nothing with --dry-run or to an ended worker", () => {
    idle(W1);
    expect(send([]).status).toBe(2);
    expect(send(["--message", "x", "--dry-run"]).stdout).toMatch(/would send to worker plan-app-41 \(idle\)/);
    f.tool("agent-stop", ["--run", RUN, "--worker", W1]);
    expect(send(["--message", "x"]).stderr).toMatch(/was ended/);
    expect(f.stub.calls().filter((c) => c.args.includes("--resume"))).toEqual([]);
  });
});

describe("agent-open", () => {
  const open = (args: string[] = []): ReturnType<AgentFixture["tool"]> => f.tool("agent-open", ["--run", RUN, "--worker", W1, ...args]);
  beforeEach(() => {
    f.start(T1);
  });

  it("stops an idle worker and says how to open it", () => {
    idle(W1);
    const r = open();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/VS Code: open the Claude Code panel .* "run-a-plan-app-41"/);
    // What a report from that terminal needs to reach this run.
    expect(r.stdout).toContain(`DEVENV_AGENTS_DIR=${f.agents} DEVENV_AGENT_RUN=${RUN} DEVENV_AGENT_WORKER=${W1} claude --resume ${f.record(W1).sessionId}`);
    expect(f.stub.sessions()[0]!.pid).toBeUndefined();
    expect(f.record(W1).heldSince).not.toBe("");
  });

  it("says with --vscode how to open the session by hand when no window is connected", () => {
    idle(W1);
    const { sessionId } = f.record(W1);
    expect(open(["--vscode", "--dry-run"]).stdout).toContain(`code ${f.repo}\n`);
    expect(existsSync(join(f.stub.binDir, "code.calls"))).toBe(false);
    const r = open(["--vscode"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`not opened in a tab: no VS Code window .*\\n.*in a terminal of VS Code: code ${f.repo}\\n.*choose "run-a-plan-app-41"\\.\\n.*vscode://anthropic\\.claude-code/open\\?session=${sessionId}\\n`));
    expect(readFileSync(join(f.stub.binDir, "code.calls"), "utf8")).toBe(`${f.repo}\n`);
    expect(f.record(W1)).toMatchObject({ openedIn: "vscode", claim: "", heldSince: expect.stringMatching(/^2/) as string });
  });

  describe("with a VS Code window", () => {
    let code: ReturnType<typeof vscodeStub>;
    beforeEach(async () => {
      code = vscodeStub(f.dir, join(f.dir, "claude-config"));
      await code.window(f.repo);
      code.titles([7, code.title(f.repo)]);
      idle(W1);
    });
    afterEach(() => code.close());

    it("opens the session in its tab, and explains the question of VS Code once per run", () => {
      const { sessionId } = f.record(W1);
      const r = open(["--vscode"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(new RegExp(`opens the session in a tab of its window on ${f.repo}\\.\\n.*Closing the tab.*\\n.*"Do not ask me again`));
      expect(r.stdout).not.toMatch(/vscode:\/\//);
      expect(code.sent()).toEqual([expect.stringMatching(new RegExp(` vscode://anthropic\\.claude-code/open\\?session=${sessionId}&windowId=7$`))]);
      expect(open(["--vscode"]).stdout).not.toMatch(/Do not ask me again/);
    });

    it("does not take the time until the session is there for the user leaving, also when they had it before", () => {
      const path = join(f.agents, RUN, "workers", `${W1}.json`);
      writeFileSync(path, JSON.stringify({ ...f.record(W1), leftAt: new Date(Date.now() - 1000).toISOString() }));
      expect(open(["--vscode"]).status).toBe(0);
      expect(wait(["--timeout", "3"])).toMatchObject({ events: [], timed_out: true });
      expect(f.record(W1)).toMatchObject({ userSince: "", openedIn: "vscode", claim: "" });
    });

    it("says that VS Code may be asking when it does not answer, and prints the steps as well", () => {
      code.links("unanswered");
      const r = open(["--vscode"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/has not answered yet[\s\S]*choose Open[\s\S]*If it asks nothing[\s\S]*VS Code has a window on [\s\S]*choose "run-a-plan-app-41"/);
      expect(code.sent()).toHaveLength(1);
      expect(f.record(W1).claim).toBe("");
    });
  });

  it("refuses a working worker, and one whose question dialog would be lost", () => {
    expect(open().stderr).toMatch(/is working/);
    f.stub.patch(f.record(W1).sessionId, (s) => { s.status = "waiting"; s.state = "blocked"; s.waitingFor = "input needed"; });
    const r = open();
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/would lose the question.*agent-open --run run-a --worker plan-app-41 --terminal/s);
    expect(f.stub.sessions()[0]!.pid).toBeDefined();
    expect(f.record(W1).heldSince).toBe("");
  });

  it("starts a new hold for a worker that the user had before", () => {
    idle(W1);
    report(W1, ["--state", "user-present"]);
    const path = join(f.agents, RUN, "workers", `${W1}.json`);
    writeFileSync(path, JSON.stringify({ ...f.record(W1), heldSince: "2026-01-01T00:00:00Z", leftAt: "2026-01-01T00:01:00Z" }));
    expect(wait().events.map((e) => e.event)).toEqual(["report"]);
    expect(wait(["--handled", `${W1}:1`]).events.map((e) => e.event)).toEqual(["user-left"]);
    expect(open().status).toBe(0);
    expect(f.record(W1)).toMatchObject({ heldBy: "" });
    expect(wait(["--handled", W1, "--timeout", "1"]).events).toEqual([]);
  });

  it("leaves a worker alone that the user has attached in a terminal", async () => {
    idle(W1);
    const leave = await f.attach(f.record(W1).sessionId);
    expect(open()).toMatchObject({ status: 3, stderr: expect.stringMatching(/open in a terminal of the user/) });
    await leave();
    expect(f.stub.sessions()[0]!.pid).toBeDefined();
    expect(open().status).toBe(0);
  });

  it("stops nothing with --dry-run", () => {
    idle(W1);
    expect(open(["--dry-run"]).stdout).toMatch(/would hand worker plan-app-41 \(idle\) to the user/);
    expect(f.stub.sessions()[0]!.pid).toBeDefined();
  });
});

describe("approvals from the orchestrator", () => {
  const PLAN = `<!-- DEVENV_ARTIFACT_V1\ntarget_repos: acme/app\n-->\n# Plan\n\n### Phase 1 — A\n\n- [ ] **1.1 [S] a**\n`;
  const send = (args: string[]): ReturnType<AgentFixture["tool"]> => f.tool("agent-send", ["--run", RUN, "--worker", W1, ...args]);
  const last = (): string => f.stub.sessions()[0]!.messages!.at(-1)!;
  let draft = "";
  beforeEach(() => {
    f.start(T1);
    draft = join(f.repo, "draft.md");
    writeFileSync(draft, PLAN);
    idle(W1);
  });

  it("passes on the user's words with what they approve", () => {
    report(W1, ["--state", "handback", "--question", "approve: the plan | draft.md", "--question", "quick: A or B?"]);
    expect(wait().events[0]).toMatchObject({ report: { questions: [{ kind: "approve", text: "the plan", file: draft, fingerprint: expect.stringMatching(/^sha256-[0-9a-f]{20}$/) }, { kind: "quick", text: "A or B?" }] } });
    expect(send(["--approve", "1", "--relay", "Approved. And take A.", "--message", "Go on."])).toMatchObject({ status: 0 });
    expect(last()).toMatch(new RegExp(`^\\[user, relayed\\] "Approved\\. And take A\\."\\n\\n\\[user, relayed approval\\] With these words the user approves what you asked for in report 1:\\n- approve: the plan \\| ${draft} \\| sha256-\\S+\\n\\n\\[orchestrator\\] Go on\\.$`));
  });

  it("refuses when the file has changed, when nobody has seen the request, and when it is no longer open", () => {
    report(W1, ["--state", "handback", "--question", "approve: the plan | draft.md"]);
    const approve = (): string => send(["--approve", "1", "--relay", "ok"]).stderr;
    expect(approve()).toMatch(/has not returned report 1 yet/);
    wait();
    writeFileSync(draft, `${PLAN}more\n`);
    expect(approve()).toMatch(/is not what worker plan-app-41 asked about in report 1 any more/);
    rmSync(draft);
    expect(approve()).toMatch(/any more/);
    writeFileSync(draft, PLAN);
    expect(send(["--approve", "2", "--relay", "ok"]).stderr).toMatch(/report 2 of worker plan-app-41 is not waiting for an answer \(open: 1\)/);
    expect(f.stub.sessions()[0]!.messages).toHaveLength(1);
    expect(approve()).toBe("");
    idle(W1);
    expect(approve()).toMatch(/report 1 .* is not waiting/);
  });

  it("picks one request of several, and never takes a question for one", () => {
    writeFileSync(join(f.repo, "other.md"), "x");
    report(W1, ["--state", "question", "--question", "quick: A or B?", "--question", "approve: one | draft.md", "--question", "approve: two | other.md"]);
    wait();
    expect(send(["--approve", "1:1", "--relay", "ok"]).stderr).toMatch(/no request for approval as question 1/);
    expect(send(["--approve", "1:4", "--relay", "ok"]).stderr).toMatch(/no request for approval as question 4/);
    for (const args of [["--approve", "1"], ["--approve", "1", "--message", "ok"], ["--approve", "x", "--relay", "ok"]]) expect(send(args).status).toBe(2);
    expect(send(["--approve", "1:3", "--relay", "only the second", "--dry-run"]).stdout).toMatch(/report 1:\n- approve: two \| \S+other\.md \| \S+\n$/);
  });

  it("asks for an agenda with its fingerprint, which ticks do not change and another phase does", () => {
    const ask = (line: string, result = ["--result", "| Phase | Mode |"]): number => report(W1, ["--state", "handback", "--question", `approve-agenda: ${line} | draft.md`, ...result]);
    expect(ask("1 delegate | sync: auto", [])).toBe(2);
    expect(ask("2 delegate")).toBe(2);
    expect(ask("1 delegate | sync: auto")).toBe(0);
    const approved = planApproval(PLAN, "1 delegate | sync: auto");
    const question = wait().events[0]!.report as unknown as { questions: unknown[] };
    expect(question.questions).toEqual([{ kind: "approve-agenda", text: "1 delegate | sync: auto", file: draft, fingerprint: approved.ok ? approved.fingerprint : "" }]);
    writeFileSync(draft, PLAN.replace("- [ ]", "- [x]"));
    expect(send(["--approve", "1", "--relay", "ok", "--dry-run"]).status).toBe(0);
    writeFileSync(draft, PLAN.replace("Phase 1 — A", "Phase 1 — B"));
    expect(send(["--approve", "1", "--relay", "ok"]).status).toBe(3);
  });
});

describe("agent-model", () => {
  const model = (args: string[]): ReturnType<AgentFixture["tool"]> => f.tool("agent-model", ["--run", RUN, ...args]);
  const send = (text: string): ReturnType<AgentFixture["tool"]> => f.tool("agent-send", ["--run", RUN, "--worker", W1, "--message", text]);
  const note = (): string => (JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: { notes: string[] }[] }).workers[0]!.notes.join("; ");

  it("continues an idle worker's conversation on the model, with everything it was started with", () => {
    f.start(T1, ["--model", "small", "--effort", "low", "--kind", "unattended"]);
    idle(W1);
    const before = f.record(W1);
    const started = f.stub.sessions()[0]!.launchArgs!;
    expect(model(["--worker", W1, "--model", "big"]).stdout).toBe("worker plan-app-41: now uses big\n");
    const [copy, ...others] = f.stub.sessions();
    expect(others).toEqual([]);
    expect(copy!.messages).toHaveLength(2);
    expect(copy!.messages![1]).toMatch(/^\[orchestrator\] The user has put this session on another model\..*do not report/);
    const after = f.record(W1);
    expect(after).toMatchObject({ sessionId: copy!.sessionId, model: "big", effort: "low", nextModel: "", claim: "" });
    expect(after.sessionId).not.toBe(before.sessionId);
    // The same options again, apart from the model.
    const options = copy!.launchArgs!.filter((a) => a !== "--resume" && a !== before.sessionId);
    expect(options).toEqual(started.map((a) => (a === "small" ? "big" : a)));
    idle(W1);
    expect(send("go on").status).toBe(0);
    expect(f.stub.sessions()[0]!.messages).toHaveLength(3);
    expect(f.tool("agent-list", []).stdout).toMatch(/MODELS\n {2}big, effort low: plan-app-41/);
  });

  it("does not interrupt a busy worker: the choice waits for the next message", () => {
    f.start(T1);
    const { sessionId } = f.record(W1);
    expect(model(["--worker", W1, "--model", "mid"]).status).toBe(0);
    expect(model(["--worker", W1, "--model", "big", "--effort", "high"]).stdout).toMatch(/is busy \(working\); it changes to big, effort high with its next message/);
    expect(f.stub.sessions()[0]!.pid).toBeDefined();
    expect(note()).toMatch(/changes to big, effort high with its next message/);
    idle(W1);
    // A change that fails does not hold the message back, and stays for the next one.
    f.stub.setCopyFails(true);
    const failed = send("one");
    expect(failed.status).toBe(0);
    expect(failed.stderr).toMatch(/keeps its model for now.*model not available/);
    expect(f.record(W1)).toMatchObject({ sessionId, model: "", nextModel: "big" });
    f.stub.setCopyFails(false);
    idle(W1);
    expect(send("two").stdout).toMatch(/now uses big\nsent to worker/);
    expect(f.stub.sessions()).toHaveLength(1);
    expect(f.stub.sessions()[0]!.messages!.slice(1)).toEqual(["[orchestrator] one", "[orchestrator] two"]);
    expect(f.record(W1)).toMatchObject({ model: "big", effort: "high", nextModel: "", nextEffort: "" });
  });

  it("follows a copy that started although the call looks failed, and sends nothing twice", () => {
    f.start(T1);
    model(["--worker", W1, "--model", "big"]);
    idle(W1);
    f.stub.setCopyUnreadable(true);
    expect(send("one")).toMatchObject({ status: 0, stdout: expect.stringMatching(/now uses big/) });
    expect(f.stub.sessions().map((s) => [s.sessionId, s.messages!.at(-1)])).toEqual([[f.record(W1).sessionId, "[orchestrator] one"]]);
  });

  it("keeps the old session when the copy ended at once", () => {
    f.start(T1);
    const { sessionId } = f.record(W1);
    model(["--worker", W1, "--model", "big"]);
    idle(W1);
    f.stub.setCopyUnreadable(true, true);
    expect(send("one")).toMatchObject({ status: 0, stderr: expect.stringMatching(/keeps its model for now/) });
    expect(f.stub.sessions().map((s) => [s.sessionId, s.messages!.at(-1)])).toEqual([[sessionId, "[orchestrator] one"]]);
  });

  it("leaves a worker as it was when the change fails, and changes the others", () => {
    f.start(T1, ["--model", "small"]);
    idle(W1);
    const before = f.record(W1);
    f.stub.setCopyFails(true);
    const r = model(["--worker", W1, "--model", "big"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/plan-app-41: not changed, .*model not available/);
    expect(f.record(W1)).toEqual(before);
    expect(send("go on").status).toBe(0);
    f.stub.setCopyFails(false);
    f.start("acme/app#42");
    idle("plan-app-42");
    idle(W1);
    f.tool("agent-open", ["--run", RUN, "--worker", W1]);
    const both = model(["--worker", W1, "--worker", "plan-app-42", "--model", "big"]);
    expect(both.status).toBe(3);
    expect(both.stderr).toMatch(/plan-app-41: not changed, the user has it/);
    expect(f.record("plan-app-42").model).toBe("big");
  });

  it("refuses a worker as the caller, and changes nothing with --dry-run", () => {
    f.start(T1);
    idle(W1);
    expect(f.tool("agent-model", ["--run", RUN, "--worker", W1, "--model", "big"], { DEVENV_AGENT_WORKER: W1 }).status).toBe(3);
    expect(model(["--worker", W1, "--model", "big", "--dry-run"]).stdout).toMatch(/would change to big/);
    expect(f.record(W1).model).toBe("");
    expect(model(["--worker", W1]).status).toBe(2);
    expect(model(["--model", "big"]).status).toBe(2);
  });

  it("keeps two tools from changing one worker at the same time", () => {
    f.start(T1);
    idle(W1);
    const holder = spawn("sleep", ["60"]);
    try {
      const stat = readFileSync(`/proc/${holder.pid}/stat`, "utf8");
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      const claim = (value: string): void => writeFileSync(join(f.agents, RUN, "workers", `${W1}.json`), JSON.stringify({ ...f.record(W1), claim: value }));
      claim(`${holder.pid} ${start} agent-model`);
      expect(send("x").stderr).toMatch(/agent-model is changing worker plan-app-41 right now/);
      expect(f.tool("agent-stop", ["--run", RUN, "--worker", W1]).status).toBe(3);
      expect(f.tool("agent-list", []).stdout).toMatch(/ working /);
      // A process that merely has the same ID, or none at all, holds nothing.
      claim(`${holder.pid} 1 agent-model`);
      expect(send("x").status).toBe(0);
    } finally {
      holder.kill();
    }
  });
});

describe("agent-stop", () => {
  it("ends a documents worker and frees its ticket's place", () => {
    f.start(T1);
    idle(W1);
    const r = f.tool("agent-stop", ["--run", RUN, "--worker", W1]);
    expect(r.stdout).toMatch(/worker plan-app-41: ended$/m);
    expect(f.record(W1)).toMatchObject({ ended: true, released: true });
    expect(f.stub.sessions()[0]!.pid).toBeUndefined();
    expect(f.tool("agent-stop", ["--run", RUN, "--worker", W1]).stdout).toMatch(/already ended/);
    expect(f.tool("agent-list", []).stdout).toMatch(/ended +0\/0$/m);
  });

  it("keeps the repo for an ended code worker until its ticket is released", () => {
    f.start(T1, ["--skill", "devenv-pair"]);
    const next = (): number => f.start("acme/app#42", ["--skill", "devenv-pair"]).status;
    expect(next()).toBe(3);
    idle("pair-app-41");
    expect(f.tool("agent-stop", ["--run", RUN, "--all"]).stdout).toMatch(/keeps the repo until --release/);
    expect(f.record("pair-app-41")).toMatchObject({ ended: true, released: false });
    expect(next()).toBe(3);
    // The ticket's own next worker takes the repo over.
    expect(f.start(T1, ["--skill", "devenv-commit"]).status).toBe(0);
    idle("commit-app-41");
    expect(f.tool("agent-stop", ["--run", RUN, "--ticket", T1, "--release"]).stdout).toMatch(/ticket acme\/app#41: released \(2 record\(s\)\)/);
    expect(next()).toBe(0);
  });

  it("leaves a worker alone that the user has open or that asks a question, unless forced", () => {
    f.start(T1);
    f.start("acme/app#42");
    f.start("acme/app#43");
    const rec = f.record(W1);
    f.stub.add({ id: "", sessionId: rec.sessionId, name: rec.name, cwd: f.repo, kind: "interactive", pid: 5, status: "idle" });
    f.stub.patch(f.record("plan-app-42").sessionId, (s) => { s.status = "waiting"; s.waitingFor = "input needed"; });
    idle("plan-app-43");
    const r = f.tool("agent-stop", ["--run", RUN, "--all"]);
    expect(r.status).toBe(3);
    expect(["plan-app-41", "plan-app-42", "plan-app-43"].map((w) => f.record(w).ended)).toEqual([false, false, true]);
    expect(f.tool("agent-stop", ["--run", RUN, "--all", "--force"]).status).toBe(0);
    expect(["plan-app-41", "plan-app-42"].map((w) => f.record(w).ended)).toEqual([true, true]);
  });

  it("leaves a worker alone at a permission prompt, or handed over with no tab open, unless forced", () => {
    f.start(T1);
    f.start("acme/app#42");
    f.stub.patch(f.record(W1).sessionId, (s) => { s.status = "waiting"; s.waitingFor = "permission prompt"; });
    expect(f.tool("agent-open", ["--run", RUN, "--worker", W1]).stderr).toMatch(/has a permission prompt open/);
    idle("plan-app-42");
    f.tool("agent-open", ["--run", RUN, "--worker", "plan-app-42"]);
    const r = f.tool("agent-stop", ["--run", RUN, "--all"]);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/plan-app-41: left alone, a permission prompt is open.*\n.*plan-app-42: left alone, it was given to the user, who does not have it open now/);
    expect(f.stub.sessions()[0]!.pid).toBeDefined();
    expect(f.tool("agent-stop", ["--run", RUN, "--all", "--force"]).status).toBe(0);
  });

  it("ends the session a worker has when its turn comes, not the one it had at the start", async () => {
    f.start(T1);
    f.start("acme/app#42");
    idle("plan-app-42");
    // agent-stop waits here for the end of a turn, and meanwhile the other worker changes its model.
    report(W1, ["--state", "done", "--result", "ok"]);
    const stopping = new Promise<number>((resolve) => {
      const p = spawn("node", [toolScript("agent-stop"), "--run", RUN, "--all"], { env: { ...process.env, ...f.stub.env({ DEVENV_AGENTS_DIR: f.agents }) }, stdio: "ignore" });
      p.on("close", (code) => resolve(code ?? -1));
    });
    await vi.waitFor(() => expect(f.record(W1).claim).toMatch(/agent-stop$/), { timeout: 10_000, interval: 50 });
    const old = f.record("plan-app-42").sessionId;
    expect(f.tool("agent-model", ["--run", RUN, "--worker", "plan-app-42", "--model", "big"]).status).toBe(0);
    expect(f.record("plan-app-42").sessionId).not.toBe(old);
    idle("plan-app-42");
    idle(W1);
    expect(await stopping).toBe(0);
    expect(f.stub.sessions().map((s) => s.pid)).toEqual([undefined, undefined]);
  });

  it("leaves a worker alone that is in the middle of a turn, unless forced", () => {
    f.start(T1);
    for (const args of [[], ["--dry-run"]]) {
      const r = f.tool("agent-stop", ["--run", RUN, "--worker", W1, ...args]);
      expect(r.status).toBe(3);
      expect(r.stderr).toMatch(/left alone, it is in the middle of a turn/);
    }
    expect(f.record(W1).ended).toBe(false);
    expect(f.stub.sessions()[0]!.pid).toBeDefined();
    expect(f.tool("agent-stop", ["--run", RUN, "--worker", W1, "--force"]).status).toBe(0);
    expect(f.stub.sessions()[0]!.pid).toBeUndefined();
  });

  it("waits for a worker that has just reported to end its turn", () => {
    f.start(T1);
    report(W1, ["--state", "done", "--result", "ok"]);
    const { sessionId } = f.record(W1);
    const stopped = new Promise<number>((resolve) => {
      const p = spawn("node", [toolScript("agent-stop"), "--run", RUN, "--worker", W1], { env: { ...process.env, ...f.stub.env({ DEVENV_AGENTS_DIR: f.agents }) }, stdio: "ignore" });
      p.on("close", (code) => resolve(code ?? -1));
    });
    setTimeout(() => f.stub.patch(sessionId, (s) => { s.status = "idle"; s.state = "done"; }), 800);
    return stopped.then((code) => {
      expect(code).toBe(0);
      expect(f.record(W1).ended).toBe(true);
    });
  });

  it("does not release a ticket that has an active worker in another run", () => {
    f.start(T1);
    idle(W1);
    f.tool("agent-stop", ["--run", RUN, "--worker", W1]);
    writeFileSync(join(f.agents, RUN, "workers", "other.json"), JSON.stringify({ ...f.record(W1), worker: "other", run: "run-b", ended: false }));
    mkdirSync(join(f.agents, "run-b", "workers"), { recursive: true });
    renameSync(join(f.agents, RUN, "workers", "other.json"), join(f.agents, "run-b", "workers", "other.json"));
    const why = /not released, worker other \(run run-b\) is still active/;
    const dry = f.tool("agent-stop", ["--run", RUN, "--worker", W1, "--release", "--dry-run"]);
    expect(dry.stderr).toMatch(why);
    expect(dry.stdout).not.toMatch(/would release/);
    expect(dry.status).toBe(3);
    const r = f.tool("agent-stop", ["--run", RUN, "--worker", W1, "--release"]);
    expect(r.stderr).toMatch(why);
    expect(r.status).toBe(3);
  });

  it("ends a worker whose start was cut off before its session ID was recorded", () => {
    f.start(T1);
    idle(W1);
    writeFileSync(join(f.agents, RUN, "workers", "plan-app-41.json"), JSON.stringify({ ...f.record(W1), sessionId: "" }));
    expect(f.tool("agent-stop", ["--run", RUN, "--worker", W1]).status).toBe(0);
    expect(f.stub.sessions()[0]!.pid).toBeUndefined();
  });

  it("opens, answers and ends workers that Claude Code retired after an hour, without --force", () => {
    const retire = (worker: string): void => {
      f.stub.patch(f.record(worker).sessionId, (s) => { delete s.pid; delete s.status; s.state = "done"; });
      f.stub.setServiceGone(true);
    };
    for (const n of [41, 42, 43]) expect(f.start(`acme/app#${n}`).status).toBe(0);
    for (const w of [W1, "plan-app-42", "plan-app-43"]) retire(w);
    expect(f.tool("agent-open", ["--run", RUN, "--worker", W1]).status).toBe(0);
    const ended = f.tool("agent-stop", ["--run", RUN, "--worker", "plan-app-42"]);
    expect(ended.output).toMatch(/worker plan-app-42: ended/);
    expect(ended.status).toBe(0);
    expect(f.tool("agent-send", ["--run", RUN, "--worker", "plan-app-43", "--message", "go on"]).status).toBe(0);
    expect(f.stub.sessions()).toHaveLength(3);
  });

  it("ends a worker that cannot be stopped only with --force, and only without a process", () => {
    f.start(T1);
    const sessionId = f.record(W1).sessionId;
    f.stub.setServiceGone(true);
    const running = f.tool("agent-stop", ["--run", RUN, "--worker", W1, "--force"]);
    expect(running.status).toBe(1);
    expect(running.stderr).toMatch(/not stopped: .*No session matching/);
    expect(f.record(W1).ended).toBe(false);
    f.stub.patch(sessionId, (s) => { delete s.pid; delete s.status; s.state = "working"; });
    const log = claudeLogPath(sessionId, f.repo, f.stub.env());
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, "{}\n");
    utimesSync(log, new Date(Date.now() - 10 * 60_000), new Date(Date.now() - 10 * 60_000));
    expect(f.tool("agent-stop", ["--run", RUN, "--worker", W1]).status).toBe(1);
    expect(f.record(W1).ended).toBe(false);
    f.stub.setListingFails(true);
    expect(f.tool("agent-stop", ["--run", RUN, "--worker", W1, "--force"]).status).toBe(1);
    f.stub.setListingFails(false);
    const forced = f.tool("agent-stop", ["--run", RUN, "--worker", W1, "--force"]);
    expect(forced.stderr).toMatch(/could not stop it, and lists no process.*No session matching/);
    expect(forced.status).toBe(0);
    expect(f.record(W1)).toMatchObject({ ended: true, released: true });
  });

  it("touches only sessions that the run's records name", () => {
    f.start(T1);
    idle(W1);
    f.stub.add({ id: "ffff0000", sessionId: "ffff0000-0000-4000-8000-000000000000", name: "the user's own", cwd: f.repo, kind: "background", pid: 99, status: "busy", state: "working" });
    expect(f.tool("agent-stop", ["--run", RUN, "--all"]).status).toBe(0);
    expect(f.stub.sessions().find((s) => s.id === "ffff0000")!.pid).toBe(99);
    expect(f.tool("agent-stop", ["--run", RUN, "--worker", "ffff0000"]).status).toBe(3);
    expect(f.tool("agent-stop", ["--run", RUN]).status).toBe(2);
    expect(f.tool("agent-stop", ["--run", RUN, "--ticket", "acme/app#99"]).status).toBe(3);
  });

  it("changes nothing with --dry-run", () => {
    f.start(T1);
    idle(W1);
    const r = f.tool("agent-stop", ["--run", RUN, "--all", "--release", "--dry-run"]);
    expect(r.stdout).toMatch(/would end worker plan-app-41[\s\S]*would release ticket/);
    expect(r.status).toBe(0);
    expect(f.record(W1).ended).toBe(false);
    expect(readFileSync(join(f.agents, RUN, "workers", "plan-app-41.json"), "utf8")).toContain('"released": false');
  });
});

describe("agent-config", () => {
  const saved = (): unknown => JSON.parse(readFileSync(f.config, "utf8"));

  it("shows the defaults without a file, and creates the file and its folder on the first change", () => {
    const shown = JSON.parse(f.tool("agent-config", ["show", "--json"]).stdout) as { settings: { name: string; value: string; source: string }[]; unset_levels: string[] };
    expect(shown.settings).toContainEqual({ name: "limit", value: "6", source: "default" });
    expect(shown.unset_levels).toEqual(["claude.standard", "claude.complex"]);
    expect(existsSync(f.config)).toBe(false);
    const r = f.tool("agent-config", ["set", "limit=2", "claude.complex.model=opus", "claude.complex.effort=high"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^limit: 6 -> 2\nclaude\.complex\.model: \(not set\) -> opus\n/);
    expect(saved()).toEqual({ limit: 2, levels: { claude: { complex: { model: "opus", effort: "high" } } } });
    expect(f.tool("agent-config", ["show"]).stdout).toMatch(/^limit +2 +file$/m);
  });

  it("keeps the other settings, and returns one or a whole level to the default", () => {
    f.tool("agent-config", ["set", "limit=2", "claude.standard.model=sonnet", "claude.complex.model=opus", "claude.complex.effort=high"]);
    expect(f.tool("agent-config", ["unset", "claude.complex.effort", "limit"]).stdout).toMatch(/limit: 2 -> 6 \(default\)/);
    expect(saved()).toEqual({ levels: { claude: { standard: { model: "sonnet" }, complex: { model: "opus" } } } });
    f.tool("agent-config", ["unset", "claude.complex"]);
    expect(saved()).toEqual({ levels: { claude: { standard: { model: "sonnet" } } } });
  });

  it("saves nothing that agent-start could not read, and refuses a worker", () => {
    f.tool("agent-config", ["set", "limit=2"]);
    for (const [args, status] of [[["set", "limit=0"], 1], [["set", "limit=many"], 1], [["set", "cli=vim"], 1], [["set", "claude.standard.effort=high"], 1], [["set", "claude.standard.model=two words"], 1], [["set", "limit=3", "claude.standard.model=--x"], 1], [["set", "speed=1"], 2], [["set", "limit"], 2], [["set", "limit=1", "limit=2"], 2], [["unset", "limit=2"], 2], [["show", "limit"], 2], [[], 2]] as const) {
      expect(f.tool("agent-config", [...args]).status, args.join(" ")).toBe(status);
    }
    expect(f.tool("agent-config", ["set", "limit=5"], { DEVENV_AGENT_WORKER: "w" }).status).toBe(3);
    expect(saved()).toEqual({ limit: 2 });
  });

  it("names the command that replaces the single model of an old file, and that command works", () => {
    mkdirSync(dirname(f.config));
    writeFileSync(f.config, JSON.stringify({ limit: 3, model: "sonnet", effort: "low" }));
    const r = f.start(T1);
    expect(r.status).toBe(1);
    const command = /agent-config (set .*)$/m.exec(r.stderr)![1]!;
    expect(command).toBe("set claude.standard.model=sonnet claude.standard.effort=low");
    expect(f.tool("agent-config", command.split(" ")).status).toBe(0);
    expect(saved()).toEqual({ limit: 3, levels: { claude: { standard: { model: "sonnet", effort: "low" } } } });
  });
});

describe("the level of a worker", () => {
  it("gives the model and effort of the settings, which --model and --effort override, and is listed", () => {
    f.tool("agent-config", ["set", "claude.standard.model=small", "claude.standard.effort=low"]);
    expect(f.start(T1, ["--level", "standard"]).stdout).toMatch(/level: standard \| model: small \| effort: low/);
    expect(f.record(W1)).toMatchObject({ level: "standard", model: "small", effort: "low" });
    expect(f.start("acme/app#42", ["--level", "standard", "--model", "big", "--effort", "high"]).stdout).toMatch(/level: standard \| model: big \| effort: high/);
    expect(f.start("acme/app#43", ["--level", "complex"]).stdout).toMatch(/level: complex \| model: \(CLI default\)/);
    expect(f.start("acme/app#44", ["--level", "huge"]).status).toBe(2);
    expect(f.tool("agent-list", ["--run", RUN]).stdout).toMatch(/small, effort low \(standard\): plan-app-41/);
  });

  it("is gone once the model was changed", () => {
    f.start(T1, ["--level", "complex"]);
    idle(W1);
    expect(f.tool("agent-model", ["--run", RUN, "--worker", W1, "--model", "small"]).status).toBe(0);
    expect(f.record(W1)).toMatchObject({ level: "", model: "small" });
  });
});

describe("notes between tickets", () => {
  const T2 = "acme/app#42";
  const NOTE = ["--state", "note", "--note", `user: Acme/App#42 | use the v2 name | the endpoint is /v2/items`, "--note", "finding: acme/app#99 | the table has no index | plan one"];
  const last = (worker: string): string => f.stub.sessions().find((s) => s.sessionId === f.record(worker).sessionId)!.messages!.at(-1)!;
  beforeEach(() => {
    expect(f.start(T1).status).toBe(0);
  });

  it("passes on the user's words to the worker of that ticket, and to no other", () => {
    f.start(T2);
    expect(report(W1, NOTE)).toBe(0);
    expect(wait().events).toMatchObject([{ worker: W1, event: "report", report: { state: "note", notes: [{ source: "user", ticket: T2 }, { source: "finding", ticket: "acme/app#99" }] } }]);
    idle("plan-app-42");
    const send = (note: string): ReturnType<AgentFixture["tool"]> => f.tool("agent-send", ["--run", RUN, "--worker", "plan-app-42", "--note", note]);
    expect(send(`${W1}:1:2`)).toMatchObject({ status: 3, stderr: expect.stringMatching(/no note for ticket acme\/app#42 \(its notes are for acme\/app#42, acme\/app#99\)/) });
    expect(send(`${W1}:2`)).toMatchObject({ status: 3, stderr: expect.stringMatching(/has no report 2/) });
    expect(send(`${W1}:1`).status).toBe(0);
    expect(last("plan-app-42")).toBe('[user, relayed note] The user said to worker plan-app-41 (acme/app#41): "use the v2 name"\nWhat it means for your ticket, in that worker\'s words: the endpoint is /v2/items');
  });

  it("gives a new worker the notes for its ticket and the run-sheet with its brief", () => {
    report(W1, NOTE);
    expect(f.start("acme/app#99", ["--note", `${W1}:1`, "--run-sheet", "https://example.com/7#c1"]).status).toBe(0);
    expect(last("plan-app-99")).toMatch(/\nrun-sheet: https:\/\/example\.com\/7#c1 \(/);
    expect(last("plan-app-99")).toMatch(/\[worker finding\] Worker plan-app-41 \(acme\/app#41\) found: the table has no index\n.*: plan one\n$/);
    expect(last("plan-app-99")).not.toContain("v2 name");
  });

  it("is no report about the worker's own work", () => {
    report(W1, ["--state", "user-present"]);
    report(W1, NOTE);
    expect(f.record(W1).heldSince).not.toBe("");
    const row = (JSON.parse(f.tool("agent-list", ["--json"]).stdout) as { workers: { reports_open: number[]; last_report_state: string }[] }).workers[0]!;
    expect(row).toMatchObject({ reports_open: [], last_report_state: "user-present" });
  });

  it("still reports a worker that falls silent after a note", () => {
    report(W1, NOTE);
    wait();
    idle(W1);
    expect(wait(["--handled", `${W1}:1`]).events).toMatchObject([{ worker: W1, event: "no-report" }]);
  });

  it("takes a finding that has no ticket, when it says whether it blocks, and gives it to no worker", () => {
    f.start(T2);
    const found = (note: string): number => report(W1, ["--state", "note", "--note", note]);
    expect(found("finding: Acme/Web | the export drops the last row, src/export.ts:40 | blocks acme/app#41: its test needs all rows")).toBe(0);
    expect(found("finding: acme/web | the export drops the last row | it is bad")).toBe(2);
    expect(found("user: acme/web | fix the export | does not block")).toBe(2);
    expect(wait().events).toMatchObject([{ report: { state: "note", notes: [{ source: "finding", ticket: "acme/web", effect: "blocks acme/app#41: its test needs all rows" }] } }]);
    idle("plan-app-42");
    expect(f.tool("agent-send", ["--run", RUN, "--worker", "plan-app-42", "--note", `${W1}:1`]).status).toBe(3);
  });

  it("refuses a note about the worker's own ticket, and one mixed with a report", () => {
    expect(report(W1, ["--state", "note", "--note", `user: ${T1} | x | y`])).toBe(2);
    expect(report(W1, ["--state", "note"])).toBe(2);
    expect(report(W1, ["--state", "done", "--result", "x", "--note", `user: ${T2} | x | y`])).toBe(2);
    expect(readReportsAfter(f.agents, RUN, W1, 0)).toEqual([]);
  });
});

describe("help", () => {
  it.each(["start", "list", "wait", "send", "open", "stop", "report", "trust", "model", "config", "next", "control-panel"])("agent-%s says below its usage line who it is for", (name) => {
    expect(f.tool(`agent-${name}`, ["--help"]).stdout.split("\n").slice(0, 3)).toEqual([expect.stringMatching(/^Usage: /), "", expect.stringMatching(/^For: /)]);
  });
});
