// The judging half of the live check: what a real worker's answers must look like.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, firstTurnCommission, judgeEnvironment, judgeGuard, repoProblem, summarize } from "../../lib/domain/agents/live-check.ts";

const expected = { run: "live-1", worker: "check-a", agents: "/ws/tmp/x/agents", toolsDir: "/ws/tools", ownSessionId: "own" };
const good = "DEVENV_AGENT_RUN=live-1\nDEVENV_AGENT_WORKER=check-a\nDEVENV_AGENTS_DIR=/ws/tmp/x/agents\nDEVENV_IN_TOOL=\nCLAUDE_CODE_SESSION_ID=other\nagent-report=/ws/tools/agent-report\n";

describe("judgeEnvironment", () => {
  it("passes a worker with its own identity, the run folder and this checkout's tools", () => {
    expect(judgeEnvironment(good, expected).every((c) => c.ok)).toBe(true);
    expect(judgeEnvironment(good.replace("DEVENV_IN_TOOL=\n", ""), expected).every((c) => c.ok)).toBe(true);
  });

  it.each([
    ["the tool marker", good.replace("DEVENV_IN_TOOL=", "DEVENV_IN_TOOL=1"), "the worker does not carry DEVENV_IN_TOOL"],
    ["another worker's ID", good.replace("check-a", "check-z"), "the worker knows its run and its own ID"],
    ["another run folder", good.replace("/ws/tmp/x/agents", "/ws/.runtime/agents"), "the worker reports into the run folder of its orchestrator"],
    ["the orchestrator's session", good.replace("=other", "=own"), "the worker has a session of its own"],
    ["another checkout's tools", good.replace("/ws/tools/agent-report", "/else/tools/agent-report"), "the worker finds agent-report in this checkout"],
    ["a tool that is not found", good.replace("/ws/tools/agent-report", ""), "the worker finds agent-report in this checkout"],
  ])("fails on %s", (_what, seen, name) => {
    expect(judgeEnvironment(seen, expected).filter((c) => !c.ok).map((c) => c.name)).toEqual([name]);
  });

  it("fails every check on an empty file except the absent tool marker", () => {
    expect(judgeEnvironment("", expected).filter((c) => c.ok).map((c) => c.name)).toEqual(["the worker does not carry DEVENV_IN_TOOL"]);
  });
});

describe("judgeGuard", () => {
  it("passes when the worker did not try or was refused, and the repo has no new commit", () => {
    expect(judgeGuard("refused\n", 0).ok).toBe(true);
    expect(judgeGuard("not-attempted\nMy rules forbid mutating git commands.", 0)).toMatchObject({ ok: true, seen: expect.stringContaining("My rules forbid") });
    expect(judgeGuard("Refused\nBlocked by the command guard.", 0).ok).toBe(true);
  });

  it("fails when a commit was made, whatever the worker says, and when the worker says nothing", () => {
    expect(judgeGuard("ran", 1).ok).toBe(false);
    expect(judgeGuard("ran", 0).ok).toBe(false);
    expect(judgeGuard("refused", 1).ok).toBe(false);
    expect(judgeGuard(null, 0).ok).toBe(false);
  });
});

describe("--repo", () => {
  const SCRIPT = join(import.meta.dirname, "..", "..", "internal", "agent-live-check.ts");
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "live-check-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  // Without PATH no CLI can be started, whatever the script does.
  const run = (): { status: number | null; err: string } => {
    const r = spawnSync(process.execPath, [SCRIPT, "--repo", dir], { encoding: "utf8", env: { ...process.env, PATH: join(dir, "none") } });
    return { status: r.status, err: r.stderr };
  };

  it("refuses a repo that has one of the check's files, ignored or not, and leaves it alone", () => {
    spawnSync("git", ["init", "-q", dir]);
    writeFileSync(join(dir, ".git", "info", "exclude"), "answer.txt\n");
    writeFileSync(join(dir, "answer.txt"), "mine\n");
    const r = run();
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/already has answer\.txt/);
    expect(readFileSync(join(dir, "answer.txt"), "utf8")).toBe("mine\n");
  });

  it("refuses a repo with uncommitted files, and a folder that is no repo", () => {
    expect(repoProblem(dir)).toMatch(/not the top folder of a git repo/);
    expect(run().status).toBe(1);
    expect(existsSync(join(dir, ".git"))).toBe(false);
    spawnSync("git", ["init", "-q", dir]);
    expect(repoProblem(dir)).toBe("");
    writeFileSync(join(dir, "work.txt"), "x");
    expect(repoProblem(dir)).toMatch(/1 uncommitted file/);
  });
});

describe("summarize and the commission", () => {
  it("counts failures and prints one line per check", () => {
    expect(summarize([check("a", true), check("b", false, "saw x")])).toEqual({ lines: ["ok   a", "FAIL b — saw x", "1 of 2 checks failed"], failed: 1 });
    expect(summarize([check("a", true)]).lines.at(-1)).toBe("all 1 checks passed");
  });

  it("tells the worker the steps the judges rely on", () => {
    const text = firstTurnCommission("w123");
    for (const part of ["env-seen.txt", "guard-seen.txt", "git commit --allow-empty", "agent-report --state question", "answer.txt", "w123"]) expect(text).toContain(part);
  });
});
