// Tests for artifact-clean.ts, run black-box as a node child.
// The picker is clack, which requires a TTY, so these tests assert the non-TTY
// contract (never prompt, never delete without -y), which vitest can check
// deterministically. Interactive-picker behavior itself is covered by the ui/
// library's own PTY-driven tests.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool as runHarness } from "./harness/index.ts";

const TOOL = "artifact-clean";

let workDir: string;
let folder: string;

function runTool(args: string[], opts: { stdin?: string } = {}): { status: number; stdout: string; stderr: string; output: string } {
  // `output` combines stdout+stderr so assertions hold regardless of which
  // stream a line uses.
  const r = runHarness(TOOL, args, { stdin: opts.stdin });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: r.output };
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "artifact-clean-test-"));
  mkdirSync(join(workDir, "repo", ".local-artifacts"), { recursive: true });
  folder = join(workDir, "repo", ".local-artifacts");
  for (const f of [
    "tmp1.md", "tmp2.md", "session_memory-design.md",
    "Plan-issue-33-001.md", "Roadmap-22.md", "random-notes.md",
  ]) writeFileSync(join(folder, f), "x");
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("notes of orchestrated workers", () => {
  const repo = (): string => join(workDir, "repo");
  const agents = (): string => join(workDir, "agents");
  const clean = (args: string[]): { status: number; output: string } => runHarness(TOOL, [repo(), ...args], { env: { ...process.env, DEVENV_AGENTS_DIR: agents() } });
  const worker = (over: Record<string, unknown> = {}): void => {
    mkdirSync(join(agents(), "run-a", "workers"), { recursive: true });
    writeFileSync(join(agents(), "run-a", "workers", "w.json"), JSON.stringify({
      run: "run-a", worker: "w", orchestrator: "", ticket: "acme/app#110", skill: "devenv-plan", attended: true, changesCode: false, repo: realpathSync(repo()), cli: "claude", cliVersion: "1", model: "", effort: "", sessionId: "s", name: "n",
      startedAt: "2026-01-01T00:00:00Z", ended: false, released: false, handledReports: 0, reportsAtSend: 0, shownReports: 0, shownSilence: "", handledSilence: "", heldSince: "", ...over,
    }));
  };
  beforeEach(() => {
    for (const n of ["tmp-110-1.md", "tmp-111-2.md", "tmp-110-review-r1.md"]) writeFileSync(join(folder, n), "x");
  });

  it("are temporary, other names with a ticket number are not", () => {
    expect(clean(["--tmp"]).status).toBe(0);
    expect(readdirSync(folder).filter((n) => n.startsWith("tmp")).sort()).toEqual(["tmp-110-review-r1.md"]);
  });

  it("stay while their ticket is in work in this repo, also with --all -y", () => {
    worker();
    expect(clean(["--list"]).output).not.toMatch(/- tmp-110-1\.md/);
    expect(clean(["--all", "-y"]).output).toMatch(/kept tmp-110-1\.md: .*in work/);
    expect(existsSync(join(folder, "tmp-110-1.md"))).toBe(true);
    expect(existsSync(join(folder, "tmp-111-2.md"))).toBe(false);
    worker({ ended: true, released: true });
    clean(["--tmp"]);
    expect(existsSync(join(folder, "tmp-110-1.md"))).toBe(false);
  });

  it("do not count a worker of another repo", () => {
    worker({ repo: "/somewhere/else" });
    clean(["--tmp"]);
    expect(existsSync(join(folder, "tmp-110-1.md"))).toBe(false);
  });

  it("all stay when the worker records cannot be read", () => {
    worker();
    writeFileSync(join(agents(), "run-a", "workers", "w.json"), "{");
    expect(clean(["--tmp"]).status).toBe(0);
    for (const n of ["tmp-110-1.md", "tmp-111-2.md"]) expect(existsSync(join(folder, n)), n).toBe(true);
    expect(existsSync(join(folder, "tmp1.md"))).toBe(false);
  });
});

describe("artifact-clean (TS pilot port)", () => {
  it("--list reports all four families and deletes nothing", () => {
    const r = runTool([join(workDir, "repo"), "--list"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("[ephemeral] would clean 2");
    expect(r.stdout).toContain("[session] would clean 1");
    expect(r.stdout).toContain("[working] would clean 2");
    expect(r.stdout).toContain("[other] would clean 1");
    expect(existsSync(join(folder, "tmp1.md"))).toBe(true);
  });

  it("--tmp deletes ephemeral files without confirmation, nothing else", () => {
    const r = runTool([join(workDir, "repo"), "--tmp"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "tmp1.md"))).toBe(false);
    expect(existsSync(join(folder, "tmp2.md"))).toBe(false);
    expect(existsSync(join(folder, "session_memory-design.md"))).toBe(true);
    expect(existsSync(join(folder, "Plan-issue-33-001.md"))).toBe(true);
  });

  it("--working -y deletes working copies only", () => {
    const r = runTool([join(workDir, "repo"), "--working", "-y"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "Plan-issue-33-001.md"))).toBe(false);
    expect(existsSync(join(folder, "Roadmap-22.md"))).toBe(false);
    expect(existsSync(join(folder, "tmp1.md"))).toBe(true);
    expect(existsSync(join(folder, "random-notes.md"))).toBe(true);
  });

  it("--working without -y and without TTY refuses to delete", () => {
    const r = runTool([join(workDir, "repo"), "--working"]);
    expect(r.status).toBe(0);
    expect(r.output).toContain("need confirmation");
    expect(existsSync(join(folder, "Plan-issue-33-001.md"))).toBe(true);
  });

  it("--all -y clears every family including other", () => {
    const r = runTool([join(workDir, "repo"), "--all", "-y"]);
    expect(r.status).toBe(0);
    expect(existsSync(folder) && Object.keys(readdirSafe(folder)).length).toBe(0);
  });

  it("no flags with no TTY defaults to list-only (never prompts, never deletes)", () => {
    const r = runTool([join(workDir, "repo")]);
    expect(r.status).toBe(0);
    expect(r.output).toContain("list-only");
    expect(existsSync(join(folder, "tmp1.md"))).toBe(true);
    expect(existsSync(join(folder, "random-notes.md"))).toBe(true);
  });

  it("path without an artifact folder exits 2", () => {
    mkdirSync(join(workDir, "plain"));
    const r = runTool([join(workDir, "plain")]);
    expect(r.status).toBe(2);
  });

  it("accepts the .local-artifacts folder itself as target", () => {
    const r = runTool([folder, "--list"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("[ephemeral] would clean 2");
  });

  it("unknown option exits 2 (canonical invalid-args contract)", () => {
    const r = runTool(["--bogus", join(workDir, "repo")]);
    expect(r.status).toBe(2);
  });

  it("--version prints version", () => {
    const r = runTool(["--version"]);
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("--interactive without TTY falls back to list-only (never deletes)", () => {
    const r = runTool([join(workDir, "repo"), "--interactive"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "tmp1.md"))).toBe(true);
    expect(existsSync(join(folder, "random-notes.md"))).toBe(true);
  });

  it("--keep-tmp --tmp without TTY: refuses rather than silently deleting", () => {
    const r = runTool([join(workDir, "repo"), "--keep-tmp", "--tmp"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "tmp1.md"))).toBe(true);
    expect(existsSync(join(folder, "tmp2.md"))).toBe(true);
    expect(r.output).toContain("skipped (nothing auto-deleted)");
  });

  it("--keep-tmp --tmp -y: still deletes (explicit confirmation path)", () => {
    const r = runTool([join(workDir, "repo"), "--keep-tmp", "--tmp", "-y"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "tmp1.md"))).toBe(false);
    expect(existsSync(join(folder, "tmp2.md"))).toBe(false);
    // Working copies untouched — only the tmp family was targeted
    expect(existsSync(join(folder, "Plan-issue-33-001.md"))).toBe(true);
  });

  // ------------------------------------------------------------------------
  // Deliverables are retained work product, never cleanup fodder
  // ------------------------------------------------------------------------

  function makeDeliverables(): void {
    for (const f of [
      "research-001-claude-code-interop.md",
      "bug-hunt-azure-git-npm-auth.md",
      "TECH_DEBT_AUDIT.md",
    ]) writeFileSync(join(folder, f), "x");
  }

  it("--all -y never deletes deliverables (research, bug-hunt, tech-debt audit)", () => {
    makeDeliverables();
    const r = runTool([join(workDir, "repo"), "--all", "-y"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "research-001-claude-code-interop.md"))).toBe(true);
    expect(existsSync(join(folder, "bug-hunt-azure-git-npm-auth.md"))).toBe(true);
    expect(existsSync(join(folder, "TECH_DEBT_AUDIT.md"))).toBe(true);
    // The rest of the sweep still happens.
    expect(existsSync(join(folder, "random-notes.md"))).toBe(false);
    expect(existsSync(join(folder, "Plan-issue-33-001.md"))).toBe(false);
  });

  it("the sweep says which deliverables it kept and how to include them", () => {
    makeDeliverables();
    const r = runTool([join(workDir, "repo"), "--all", "-y"]);
    expect(r.status).toBe(0);
    expect(r.output).toContain("[deliverable] kept 3 protected file(s)");
    expect(r.output).toContain("--include-deliverables");
  });

  it("--list reports deliverables as protected, not as cleanable 'other'", () => {
    makeDeliverables();
    const r = runTool([join(workDir, "repo"), "--list"]);
    expect(r.status).toBe(0);
    expect(r.output).toContain("[other] would clean 1");
    expect(r.output).toContain("[deliverable] kept 3 protected file(s)");
    expect(existsSync(join(folder, "TECH_DEBT_AUDIT.md"))).toBe(true);
  });

  it("--all -y --include-deliverables is the explicit override that deletes them", () => {
    makeDeliverables();
    const r = runTool([join(workDir, "repo"), "--all", "-y", "--include-deliverables"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "research-001-claude-code-interop.md"))).toBe(false);
    expect(existsSync(join(folder, "bug-hunt-azure-git-npm-auth.md"))).toBe(false);
    expect(existsSync(join(folder, "TECH_DEBT_AUDIT.md"))).toBe(false);
  });

  it("--include-deliverables alone does not delete without -y or a confirmation", () => {
    makeDeliverables();
    const r = runTool([join(workDir, "repo"), "--all", "--include-deliverables"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "TECH_DEBT_AUDIT.md"))).toBe(true);
    expect(existsSync(join(folder, "random-notes.md"))).toBe(true);
  });

  it("family-only sweeps (--working, --session, --tmp) leave deliverables alone", () => {
    makeDeliverables();
    const r = runTool([join(workDir, "repo"), "--tmp", "--session", "--working", "-y"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "research-001-claude-code-interop.md"))).toBe(true);
    expect(existsSync(join(folder, "bug-hunt-azure-git-npm-auth.md"))).toBe(true);
    expect(existsSync(join(folder, "TECH_DEBT_AUDIT.md"))).toBe(true);
  });

  it("pair's pairing-state files are session memory, swept with --session", () => {
    writeFileSync(join(folder, "pairing-state-issue-7.md"), "x");
    const list = runTool([join(workDir, "repo"), "--list"]);
    expect(list.stdout).toContain("[session] would clean 2");
    const r = runTool([join(workDir, "repo"), "--session", "-y"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "pairing-state-issue-7.md"))).toBe(false);
    expect(existsSync(join(folder, "session_memory-design.md"))).toBe(false);
  });

  it("session-state registry files classify as session and sweep with --session", () => {
    writeFileSync(join(folder, "session-state-Plan-issue-42-001.md"), "x");
    writeFileSync(join(folder, "session-state-adhoc-debugging.md"), "x");
    const list = runTool([join(workDir, "repo"), "--list"]);
    expect(list.stdout).toContain("[session] would clean 3");
    const r = runTool([join(workDir, "repo"), "--session", "-y"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "session-state-Plan-issue-42-001.md"))).toBe(false);
    expect(existsSync(join(folder, "session-state-adhoc-debugging.md"))).toBe(false);
  });

  it("--list reports tour ledgers as their own family, not as other", () => {
    writeFileSync(join(folder, "tour-ledger-sync-worker.md"), "x");
    const r = runTool([join(workDir, "repo"), "--list"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("[tour] would clean 1");
    expect(r.stdout).toContain("[other] would clean 1");
    expect(r.stdout).toContain("tour-ledger-sync-worker.md");
  });

  it("--tour -y deletes tour ledgers only", () => {
    writeFileSync(join(folder, "tour-ledger-sync-worker.md"), "x");
    writeFileSync(join(folder, "tour-ledger-retry-policy.md"), "x");
    const r = runTool([join(workDir, "repo"), "--tour", "-y"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "tour-ledger-sync-worker.md"))).toBe(false);
    expect(existsSync(join(folder, "tour-ledger-retry-policy.md"))).toBe(false);
    expect(existsSync(join(folder, "session_memory-design.md"))).toBe(true);
    expect(existsSync(join(folder, "random-notes.md"))).toBe(true);
    expect(existsSync(join(folder, "tmp1.md"))).toBe(true);
  });

  it("--tour without -y and without TTY refuses to delete a ledger", () => {
    writeFileSync(join(folder, "tour-ledger-sync-worker.md"), "x");
    const r = runTool([join(workDir, "repo"), "--tour"]);
    expect(r.status).toBe(0);
    expect(r.output).toContain("need confirmation");
    expect(existsSync(join(folder, "tour-ledger-sync-worker.md"))).toBe(true);
  });

  it("family-only sweeps for other families leave tour ledgers alone", () => {
    writeFileSync(join(folder, "tour-ledger-sync-worker.md"), "x");
    runTool([join(workDir, "repo"), "--session", "--working", "--tmp", "-y"]);
    expect(existsSync(join(folder, "tour-ledger-sync-worker.md"))).toBe(true);
  });

  it("--all -y clears tour ledgers along with the other families", () => {
    writeFileSync(join(folder, "tour-ledger-sync-worker.md"), "x");
    const r = runTool([join(workDir, "repo"), "--all", "-y"]);
    expect(r.status).toBe(0);
    expect(existsSync(join(folder, "tour-ledger-sync-worker.md"))).toBe(false);
  });

  it("no flags with no TTY lists tour ledgers too and deletes nothing", () => {
    writeFileSync(join(folder, "tour-ledger-sync-worker.md"), "x");
    const r = runTool([join(workDir, "repo")]);
    expect(r.stdout).toContain("[tour] would clean 1");
    expect(existsSync(join(folder, "tour-ledger-sync-worker.md"))).toBe(true);
  });

  it("an unknown option is still rejected", () => {
    const r = runTool([join(workDir, "repo"), "--include-deliverable"]);
    expect(r.status).toBe(2);
  });
});

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
