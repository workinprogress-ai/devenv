// The recorded approval of a delegate run: agenda parsing, the plan fingerprint,
// the session-file record and the plan-parse --approval mode.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRecordedApproval, delegateScope, parseAgenda, parseTargetRepos, planApproval, readRecordedApproval } from "../../lib/domain/agents/approval.ts";

vi.setConfig({ testTimeout: 60_000 });

const TOOL = join(__dirname, "../../ts/plan-parse.ts");

const plan = (opts: { repos?: string; phase2?: string; extra?: string; done1?: boolean } = {}): string => `<!-- DEVENV_ARTIFACT_V1
doc_id: plan-test
artifact_type: plan
${opts.repos === undefined ? "target_repos: acme/app" : opts.repos}
-->
# Test plan

## Phases

### Phase 1 — Baseline

- [${opts.done1 === false ? " " : "x"}] **1.1 [S] first**

### Phase 2 — ${opts.phase2 ?? "Build"}

- [ ] **2.1 [M] second**
${opts.extra ?? ""}`;

const fp = (content: string, agenda: string): string => {
  const a = planApproval(content, agenda);
  if (!a.ok) throw new Error(a.errors.join("; "));
  return a.fingerprint;
};

describe("parseAgenda", () => {
  it("reads single phases, ranges, remarks and the sync segment", () => {
    const a = parseAgenda("agenda: 1 delegate | 2 supervised (per-task) | 3-5 unattended (budget 2h) | 6 pair → resume | sync: auto");
    expect(a.errors).toEqual([]);
    expect([...a.modes]).toEqual([["1", "delegate"], ["2", "supervised"], ["3", "unattended"], ["4", "unattended"], ["5", "unattended"], ["6", "pair"]]);
  });

  it("reports unreadable entries, unknown modes, backward ranges and duplicates", () => {
    expect(parseAgenda("").errors).toHaveLength(1);
    expect(parseAgenda("all delegate").errors[0]).toMatch(/cannot read/);
    expect(parseAgenda("1 yolo").errors[0]).toMatch(/not a mode/);
    expect(parseAgenda("3-1 gate").errors[0]).toMatch(/backwards/);
    expect(parseAgenda("1-30000000 delegate").errors[0]).toMatch(/above 500/);
    expect(parseAgenda("1 gate | 1-2 delegate").errors[0]).toMatch(/more than one/);
  });
});

describe("parseTargetRepos", () => {
  it("sorts, lower-cases and de-duplicates", () => {
    expect(parseTargetRepos("Acme/Web, acme/app,acme/web")).toEqual({ repos: ["acme/app", "acme/web"], errors: [] });
    expect(parseTargetRepos("just-a-name").errors).toHaveLength(1);
  });
});

describe("planApproval", () => {
  const agenda = "1 delegate | 2 gate";

  it("stays the same when tasks are ticked, added or annotated", () => {
    const base = fp(plan(), agenda);
    expect(base).toMatch(/^ap1-[0-9a-f]{20}$/);
    expect(fp(plan({ done1: false }), agenda)).toBe(base);
    expect(fp(plan({ extra: "- [ ] **2.2 [S] more**\n\n**Phase Notes**\n\nSomething learned.\n" }), agenda)).toBe(base);
    expect(fp(plan(), "agenda: 1  delegate |  2 gate | sync: off")).toBe(base);
  });

  it("covers the plan sync, and takes a missing one as off", () => {
    const auto = fp(plan(), `${agenda} | sync: auto`);
    expect(auto).not.toBe(fp(plan(), agenda));
    expect(fp(plan(), `sync:  Auto | ${agenda}`)).toBe(auto);
    expect(parseAgenda("1 gate | sync: sometimes").errors[0]).toMatch(/sync/);
    expect(parseAgenda("1 gate | sync: off | sync: auto").errors[0]).toMatch(/more than one sync/);
  });

  it("changes with the repos, a phase title, a phase added, a mode, or a remark", () => {
    const base = fp(plan(), agenda);
    expect(fp(plan({ repos: "target_repos: acme/other" }), agenda)).not.toBe(base);
    expect(fp(plan({ phase2: "Build more" }), agenda)).not.toBe(base);
    expect(fp(plan({ extra: "\n### Phase 3 — Extra\n\n- [ ] **3.1 [S] x**\n" }), `${agenda} | 3 gate`)).not.toBe(base);
    expect(fp(plan(), "1 delegate | 2 unattended")).not.toBe(base);
    expect(fp(plan(), "1 delegate | 2 unattended (budget 2h)")).not.toBe(fp(plan(), "1 delegate | 2 unattended (budget 200h)"));
  });

  it("lets a finished phase go without an agenda entry, not an open one", () => {
    expect(planApproval(plan(), "2 gate").ok).toBe(true);
    const r = planApproval(plan(), "1 gate");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/phase 2 has open tasks and no agenda entry/);
  });

  it("refuses a plan without target_repos and an agenda that names a missing phase", () => {
    const noRepos = planApproval(plan({ repos: "" }), agenda);
    expect(noRepos.ok).toBe(false);
    if (!noRepos.ok) expect(noRepos.errors[0]).toMatch(/no target_repos/);
    const ghost = planApproval(plan(), `${agenda} | 9 gate`);
    expect(ghost.ok).toBe(false);
    if (!ghost.ok) expect(ghost.errors.join()).toMatch(/phase 9/);
  });
});

describe("recorded approval", () => {
  const agenda = "1 delegate | 2 gate | sync: auto";
  const session = (fingerprint: string, agendaLine = agenda): string =>
    `# Session coordination\n\n## plan — approved 2026-01-01T00:00:00Z\n\nagenda: 1 gate | 2 gate\napproval: ap1-old\n\n## Delegate run\n\nstatus: exited\n\n## plan — approved 2026-01-02T00:00:00Z\n\nagenda: ${agendaLine}\napproval: ${fingerprint} (plan-parse --approval)\n`;

  it("reads the newest approved section", () => {
    expect(readRecordedApproval(session("ap1-new"))).toEqual({ agenda, fingerprint: "ap1-new" });
    expect(readRecordedApproval("## Delegate run\n\nagenda: 1 gate\n")).toBeNull();
    expect(readRecordedApproval("## plan — approved 2026-01-01\n\nagenda: 1 gate\n")).toBeNull();
    for (const time of ["2026-01-01", "2026-01-01T14:02Z", "2026-01-01T14:02:00.123Z", "2026-01-01 14:02Z", "2026-01-01 14:02 UTC"]) {
      expect(readRecordedApproval(`## plan — approved ${time}\n\nagenda: \`1 gate\`\napproval: \`ap1-x\` (plan-parse --approval)\n`), time).toEqual({ agenda: "1 gate", fingerprint: "ap1-x" });
    }
    expect(readRecordedApproval("## plan — approved 2026-01-01 for phase 1 only\n\nagenda: 1 gate\napproval: ap1-x\n")).toBeNull();
    expect(readRecordedApproval(session("ap1-new").replace(/\n/g, "\r\n"))).toEqual({ agenda, fingerprint: "ap1-new" });
  });

  it("never falls back to an older approval, and reads no examples", () => {
    const good = session("ap1-new");
    expect(readRecordedApproval(`${good}\n## plan — approved 2026-01-03T00:00:00Z\n\nagenda: 1 gate\n`)).toBeNull();
    expect(readRecordedApproval(`${good}\n## plan — approval withdrawn 2026-01-03T00:00:00Z\n`)).toBeNull();
    expect(readRecordedApproval(good.replaceAll("approved 2026", "approved? not yet 2026"))).toBeNull();
    const example = "```markdown\n## plan — approved 2026-01-04T00:00:00Z\n\nagenda: 1 pair\napproval: ap1-example\n```\n";
    // Quoting an approval below the real one costs a new approval; it never puts another one into force.
    expect(readRecordedApproval(`${good}\n${example}`)).toBeNull();
    expect(readRecordedApproval(`${example}\n${good}`)).toEqual({ agenda, fingerprint: "ap1-new" });
    expect(readRecordedApproval(`\`\`\`${example}\`\`\`\`\n`)).toBeNull();
    for (const heading of ["## plan - approval withdrawn 2026-01-03", "## Plan – Approval withdrawn", "### plan approval withdrawn", "```\n## plan — approval withdrawn 2026-01-03"]) {
      expect(readRecordedApproval(`${good}\n${heading}\n`), heading).toBeNull();
    }
    expect(readRecordedApproval(`${good}\n## delegate\n\`\`\`text\nopen fence\n\n## plan — approval withdrawn 2026-01-03T00:00:00Z\n`)).toBeNull();
    expect(readRecordedApproval(example)).toBeNull();
  });

  it("accepts a matching plan and names the reason otherwise", () => {
    const good = session(fp(plan(), agenda));
    expect(checkRecordedApproval(plan(), good)).toEqual({ ok: true, agenda, fingerprint: fp(plan(), agenda), targetRepos: ["acme/app"] });
    expect(checkRecordedApproval(plan({ done1: false }), good).ok).toBe(true);
    const changed = checkRecordedApproval(plan({ phase2: "Other" }), good);
    expect(changed.ok).toBe(false);
    if (!changed.ok) expect(changed.reason).toMatch(/plan changed since/);
    const resynced = checkRecordedApproval(plan(), good.replace("| sync: auto", "| sync: off"));
    expect(resynced.ok).toBe(false);
    if (!resynced.ok) expect(resynced.reason).toMatch(/plan sync/);
    const none = checkRecordedApproval(plan(), null);
    expect(none.ok).toBe(false);
    const empty = checkRecordedApproval(plan(), "# nothing here\n");
    if (!empty.ok) expect(empty.reason).toMatch(/no approval in force .*approved 2026-01-31T14:05Z/);
    const grown = checkRecordedApproval(plan({ extra: "\n### Phase 3 — Extra\n\n- [ ] **3.1 [S] x**\n" }), good);
    if (!grown.ok) expect(grown.reason).toMatch(/no longer fits/);
    expect(grown.ok).toBe(false);
  });
});

describe("delegateScope", () => {
  const one = { targetRepos: ["acme/app"], issueNumber: "41", docId: "" };
  it("accepts the plan's own repo and issue, whatever the case", () => {
    expect(delegateScope(one, { originRepo: "Acme/App", ticket: "acme/app#41" })).toEqual({ refusals: [], warnings: [] });
    expect(delegateScope({ ...one, issueNumber: "none" }, { originRepo: "acme/app", ticket: "/t/a.md" })).toEqual({ refusals: [], warnings: [] });
  });
  it("refuses another repo, a plan for several repos, and another issue", () => {
    expect(delegateScope(one, { originRepo: "acme/web", ticket: "acme/app#41" }).refusals[0]).toMatch(/plan is for acme\/app, and --repo is acme\/web/);
    expect(delegateScope({ ...one, targetRepos: ["acme/api", "acme/web"] }, { originRepo: "acme/api", ticket: "acme/app#41" }).refusals[0]).toMatch(/changes 2 repos/);
    expect(delegateScope(one, { originRepo: "acme/app", ticket: "acme/app#42" }).refusals[0]).toMatch(/issue 41/);
  });
  it("compares the issue's repo when the plan's doc_id names it", () => {
    const own = { ...one, docId: "dv1:Acme/App:issue-41:plan:plan-issue-41-001" };
    expect(delegateScope(own, { originRepo: "acme/app", ticket: "acme/app#41" }).refusals).toEqual([]);
    expect(delegateScope(own, { originRepo: "acme/app", ticket: "acme/other#41" }).refusals[0]).toMatch(/written for acme\/app#41, and the ticket is acme\/other#41/);
    expect(delegateScope({ ...own, issueNumber: "" }, { originRepo: "acme/app", ticket: "acme/app#42" }).refusals).toHaveLength(1);
    expect(delegateScope(own, { originRepo: "acme/app", ticket: "/t/a.md" }).refusals).toEqual([]);
    expect(delegateScope({ ...one, docId: "plan-test" }, { originRepo: "acme/app", ticket: "acme/other#41" }).refusals).toEqual([]);
  });
  it("warns when the repo has no remote to compare", () => {
    expect(delegateScope(one, { originRepo: null, ticket: "acme/app#41" }).warnings).toHaveLength(1);
  });
});

describe("plan-parse --approval", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "plan-approval-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (content: string, args: string[]): { status: number; out: string; err: string } => {
    const file = join(dir, "Plan-001.md");
    writeFileSync(file, content);
    const r = spawnSync("node", [TOOL, file, ...args], { encoding: "utf8" });
    return { status: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
  };

  it("prints the fingerprint the library computes", () => {
    const r = run(plan(), ["--approval", "--agenda", "1 delegate | 2 gate"]);
    expect(r.status).toBe(0);
    const doc = JSON.parse(r.out) as { ok: boolean; fingerprint: string; target_repos: string[]; phases: { number: string; mode: string }[] };
    expect(doc.fingerprint).toBe(fp(plan(), "1 delegate | 2 gate"));
    expect(doc.target_repos).toEqual(["acme/app"]);
    expect(doc.phases.map((p) => `${p.number}:${p.mode}`)).toEqual(["1:delegate", "2:gate"]);
  });

  it("exits 1 with the reasons when the plan cannot be approved", () => {
    const r = run(plan({ repos: "" }), ["--approval", "--agenda", "1 delegate | 2 gate"]);
    expect(r.status).toBe(1);
    expect((JSON.parse(r.out) as { ok: boolean; errors: string[] }).errors[0]).toMatch(/target_repos/);
  });

  it("treats a missing or misplaced --agenda as a usage error", () => {
    expect(run(plan(), ["--approval"]).status).toBe(2);
    expect(run(plan(), ["--census", "--agenda", "1 gate"]).status).toBe(2);
  });
});
