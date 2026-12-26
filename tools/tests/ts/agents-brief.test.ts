// The launch brief and the worker's environment.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRIEF_HEADER, buildBrief, orchestratorMessage, relayedAnswer, repoSlug, ticketSlug, type BriefFields } from "../../lib/domain/agents/brief.ts";
import { SESSION_VARIABLES, withToolsOnPath, workerEnv } from "../../lib/domain/agents/worker-env.ts";
import { REPO_ROOT } from "./harness/run-tool.ts";

const fields = (over: Partial<BriefFields> = {}): BriefFields => ({
  run: "run-a", worker: "plan-12", orchestrator: "orchestrate-run-a", ticket: "acme/app#12", repo: "/repos/app", skill: "devenv-plan",
  skillFile: "/ws/copilot/skills/devenv-plan/SKILL.md", contractFile: "/ws/copilot/skills/common/references/worker-contract.md",
  attended: true, changesCode: false, commission: "Write the plan\nand publish it to the ticket.", ...over,
});

describe("buildBrief", () => {
  it("starts with the header and carries every contract field on its own line", () => {
    const lines = buildBrief(fields()).split("\n");
    expect(lines[0]).toBe(BRIEF_HEADER);
    expect(lines.slice(1, 11)).toEqual([
      "run: run-a",
      "worker: plan-12",
      "orchestrator: orchestrate-run-a",
      "ticket: acme/app#12",
      "repo: /repos/app",
      "skill: /devenv-plan (/ws/copilot/skills/devenv-plan/SKILL.md)",
      "kind: attended, documents",
      "commission: Write the plan and publish it to the ticket.",
      "report: agent-report",
      "notes: tmp-12-N.md, from: next-id --pattern 'tmp-12-{N}.md' --dir .local-artifacts --filename --reserve",
    ]);
  });

  it("tells an attended worker to prepare and wait, an unattended one to never ask or commit", () => {
    const attended = buildBrief(fields());
    expect(attended).toMatch(/Do not open a question dialog before the user is here/);
    expect(attended).not.toMatch(/^agenda:/m);
    const alone = buildBrief(fields({ attended: false, changesCode: true, skill: "devenv-delegate", agenda: { planFile: "/repos/app/.local-artifacts/Plan-issue-12-001.md", line: "1 delegate | 2 gate", fingerprint: "ap1-abc" } }));
    expect(alone).toMatch(/^kind: unattended, code$/m);
    expect(alone).toMatch(/Commit only at the commit points of the plan.*Never open a PR or merge\./);
    expect(buildBrief(fields({ attended: false, skill: "devenv-audit" }))).toMatch(/Never commit, push or open a PR\./);
    for (const skill of ["devenv-commit", "devenv-open-pr"]) {
      const lands = buildBrief(fields({ attended: false, changesCode: true, skill }));
      expect(lands).toMatch(/only as far as your skill and the commission go\. Never merge\./);
      expect(lands).not.toMatch(/Never commit/);
    }
    expect(alone).toMatch(/^agenda: \/repos\/app\/.local-artifacts\/Plan-issue-12-001.md \| approved: 1 delegate \| 2 gate \| approval: ap1-abc$/m);
  });

  it("names note files after the ticket number, or a slug for a local ticket file", () => {
    expect(ticketSlug("acme/app#110")).toBe("110");
    expect(ticketSlug("/sandbox/tickets/T-3 Add Greeting.md")).toBe("t-3-add-greeting");
    expect(ticketSlug("???")).toBe("adhoc");
  });

  it("marks who is speaking in later messages", () => {
    expect(orchestratorMessage(" your turn ")).toBe("[orchestrator] your turn");
    expect(relayedAnswer("use port 80")).toBe('[user, relayed] "use port 80"');
  });
});

describe("workerEnv", () => {
  const base = {
    PATH: "/ws/tools/stand-ins:/ws/tools:/usr/bin",
    HOME: "/home/u",
    DEVENV_IN_TOOL: "1",
    DEVENV_AGENT_WORKER: "outer",
    CLAUDE_CODE_SESSION_ID: "abc",
    CLAUDE_CODE_MESSAGING_TOKEN: "secret",
    CLAUDE_CODE_TMPDIR: "/ws/tmp",
    CLAUDECODE: "1",
    DEVENV_REPO: "acme/other",
  };
  const env = workerEnv(base, { run: "run-a", worker: "w1", toolsDir: join(REPO_ROOT, "tools") });

  it("removes the caller's session and tool-launch variables from the launch environment", () => {
    for (const name of SESSION_VARIABLES) {
      expect(env.launchEnv[name], name).toBeUndefined();
    }
    expect(env.launchEnv["HOME"]).toBe("/home/u");
    expect(env.launchEnv["CLAUDE_CODE_TMPDIR"]).toBe("/ws/tmp");
    expect(base.DEVENV_IN_TOOL).toBe("1");
  });

  it("gives the worker its identity through the settings only, and no repo target", () => {
    expect(env.settingsEnv).toEqual({
      DEVENV_IN_TOOL: "",
      DEVENV_REPO: "",
      DEVENV_AGENT_RUN: "run-a",
      DEVENV_AGENT_WORKER: "w1",
      PATH: `/ws/tools/stand-ins:/ws/tools:/usr/bin:${join(REPO_ROOT, "tools")}`,
    });
  });

  it("puts the tools before another checkout's tools, after what precedes them, and only once", () => {
    const devenv = (d: string): boolean => d === "/a/tools";
    expect(withToolsOnPath("/usr/bin:/bin", "/x/tools", devenv)).toBe("/usr/bin:/bin:/x/tools");
    expect(withToolsOnPath("/a/tools:/usr/bin", "/x/tools", devenv)).toBe("/x/tools:/a/tools:/usr/bin");
    expect(withToolsOnPath("/a/tools/stand-ins:/dotnet/tools:/x/tools:/a/tools", "/x/tools", devenv)).toBe("/a/tools/stand-ins:/dotnet/tools:/x/tools:/a/tools");
    expect(withToolsOnPath("", "/x/tools", devenv)).toBe("/x/tools");
    // The default test looks for a devenv checkout, not for the folder name.
    const own = join(REPO_ROOT, "tools");
    expect(withToolsOnPath(`/dotnet/tools:${own}`, "/x/tools")).toBe(`/dotnet/tools:/x/tools:${own}`);
  });
});

describe("repoSlug", () => {
  it("takes the last part of the ticket's repo, or of the folder for a ticket file", () => {
    expect(repoSlug("acme/lib.cs.flow.try-chain#12", "/w/repos/other")).toBe("try-chain");
    expect(repoSlug("acme/lib.cs.common#20", "/w")).toBe("common");
    expect(repoSlug("acme/App#1", "/w")).toBe("app");
    expect(repoSlug("/w/notes/fix-login.md", "/w/repos/service.billing")).toBe("billing");
  });
});
