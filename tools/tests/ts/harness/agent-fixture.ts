// harness/agent-fixture.ts — one folder with everything an agent-* tool test
// needs: a stand-in CLI on PATH, a run folder, and a git repo for the worker.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listRecords, type WorkerRecord } from "../../../lib/domain/agents/records.ts";
import { installClaudeStub, type ClaudeStub } from "./agent-cli-stub.ts";
import { runTool, type RunToolResult } from "./run-tool.ts";

export interface AgentFixture {
  dir: string;
  repo: string;
  agents: string;
  stub: ClaudeStub;
  /** Run an agent-* tool with the stand-in CLI and this fixture's run folder. */
  tool(name: string, args: string[], env?: Record<string, string | undefined>): RunToolResult;
  /** Start a worker for a ticket with devenv-plan (attended, documents) unless told otherwise. */
  start(ticket: string, extra?: string[], env?: Record<string, string | undefined>): RunToolResult;
  record(worker: string, run?: string): WorkerRecord;
  remove(): void;
}

export const RUN = "run-a";

export function agentFixture(): AgentFixture {
  const dir = mkdtempSync(join(tmpdir(), "agent-tools-"));
  const repo = join(dir, "repo");
  const agents = join(dir, "agents");
  mkdirSync(repo);
  spawnSync("git", ["init", "-q", repo]);
  const stub = installClaudeStub(dir);
  // The variables a tool launcher and an orchestrating session would carry; a worker must see none of them.
  const base = stub.env({ DEVENV_AGENTS_DIR: agents, DEVENV_IN_TOOL: "1", CLAUDE_CODE_SESSION_ID: "orchestrator-session", CLAUDE_CODE_MESSAGING_TOKEN: "orchestrator-token" });
  const tool = (name: string, args: string[], env: Record<string, string | undefined> = {}): RunToolResult => {
    const merged: Record<string, string | undefined> = { DEVENV_AGENT_RUN: undefined, DEVENV_AGENT_WORKER: undefined, ...base, ...env };
    return runTool(name, args, { env: merged, cwd: repo });
  };
  return {
    dir,
    repo,
    agents,
    stub,
    tool,
    start: (ticket, extra = [], env = {}) => tool("agent-start", ["--run", RUN, "--ticket", ticket, "--skill", "devenv-plan", "--repo", repo, "--commission", "Write the plan.", ...extra], env),
    record(worker, run = RUN) {
      const found = listRecords(agents, run).find((r) => r.worker === worker);
      if (!found) throw new Error(`no record for ${worker}`);
      return found;
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
