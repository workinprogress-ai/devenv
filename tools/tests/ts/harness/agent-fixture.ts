// harness/agent-fixture.ts — one folder with everything an agent-* tool test
// needs: a stand-in CLI on PATH, a run folder, and a git repo for the worker.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listRecords, type WorkerRecord } from "../../../lib/domain/agents/records.ts";
import { installClaudeStub, type ClaudeStub } from "./agent-cli-stub.ts";
import { runTool, toolScript, type RunToolResult } from "./run-tool.ts";

export interface AgentFixture {
  dir: string;
  repo: string;
  agents: string;
  /** The personal settings file of this fixture; it does not exist at first. */
  config: string;
  stub: ClaudeStub;
  /** Run an agent-* tool with the stand-in CLI and this fixture's run folder. */
  tool(name: string, args: string[], env?: Record<string, string | undefined>): RunToolResult;
  /** Start a worker for a ticket with devenv-plan (attended, documents) unless told otherwise. */
  start(ticket: string, extra?: string[], env?: Record<string, string | undefined>): RunToolResult;
  record(worker: string, run?: string): WorkerRecord;
  /** Open a session with `claude attach`, as the user does in a terminal; ends with the returned function. */
  attach(reference: string): Promise<() => Promise<void>>;
  /** Run an agent-* tool as the user does: in a terminal, outside any agent session. */
  terminal(name: string, args: string[]): Terminal;
  remove(): void;
}

export interface Terminal {
  /** Wait until the output since the last match shows this. */
  until(text: RegExp): Promise<void>;
  /** Wait until the screen, as the user sees it now, fits. For tools that draw a full screen. */
  shows(what: RegExp): Promise<void>;
  type(keys: string): void;
  kill(signal: NodeJS.Signals): void;
  /** Exit code and everything that was printed, once the tool has ended. */
  ended(): Promise<{ status: number | null; raw: string }>;
}

export const RUN = "run-a";

/** What stands on the screen after everything that was written: enough of a terminal for a tool that writes every line whole. */
export function screenOf(raw: string): string {
  let lines: string[] = [];
  let row = 0;
  for (const [, params, command, newline, text] of raw.matchAll(/\x1b\[([?0-9;]*)([A-Za-z])|(\n)|([^\x1b\r\n]+)/g)) {
    if (command === "H" && params !== "") {
      const [line, column] = params!.split(";").map(Number);
      row = line! - 1;
      if (column === 1) lines[row] = "";
    } else if (command === "J") lines = lines.slice(0, row + 1);
    else if (params === "?1049") lines = [];
    else if (newline !== undefined) row += 1;
    else if (text !== undefined) lines[row] = (lines[row] ?? "") + text;
  }
  return Array.from(lines, (l) => l ?? "").join("\n");
}

export function agentFixture(): AgentFixture {
  const dir = mkdtempSync(join(tmpdir(), "agent-tools-"));
  const repo = join(dir, "repo");
  const agents = join(dir, "agents");
  const config = join(dir, "config", "agents.json");
  mkdirSync(repo);
  spawnSync("git", ["init", "-q", repo]);
  const stub = installClaudeStub(dir);
  // The variables a tool launcher and an orchestrating session would carry; a worker must see none of them.
  const base = stub.env({ DEVENV_AGENTS_DIR: agents, DEVENV_AGENTS_CONFIG: config, DEVENV_IN_TOOL: "1", CLAUDE_CODE_SESSION_ID: "orchestrator-session", CLAUDE_CODE_MESSAGING_TOKEN: "orchestrator-token" });
  const tool = (name: string, args: string[], env: Record<string, string | undefined> = {}): RunToolResult => {
    const merged: Record<string, string | undefined> = { DEVENV_AGENT_RUN: undefined, DEVENV_AGENT_WORKER: undefined, ...base, ...env };
    return runTool(name, args, { env: merged, cwd: repo });
  };
  return {
    dir,
    repo,
    agents,
    config,
    stub,
    tool,
    start: (ticket, extra = [], env = {}) => tool("agent-start", ["--run", RUN, "--ticket", ticket, "--skill", "devenv-plan", "--repo", repo, "--commission", "Write the plan.", ...extra], env),
    record(worker, run = RUN) {
      const found = listRecords(agents, run).find((r) => r.worker === worker);
      if (!found) throw new Error(`no record for ${worker}`);
      return found;
    },
    async attach(reference) {
      const p = spawn("claude", ["attach", reference], { cwd: repo, env: { ...process.env, ...base }, stdio: ["pipe", "pipe", "inherit"] });
      await new Promise((resolve, reject) => {
        p.stdout.once("data", resolve);
        p.once("close", (code) => reject(new Error(`attach ended with ${code}`)));
      });
      return () => new Promise((resolve) => {
        p.once("close", () => resolve());
        p.stdin.end();
      });
    },
    terminal(name, args) {
      const p = spawn("script", ["-qfec", `stty cols 100 rows 30; exec env -u CLAUDECODE -u CLAUDE_CODE_SESSION_ID -u DEVENV_AGENT_WORKER node ${toolScript(name)} ${args.join(" ")}`, "/dev/null"], { cwd: repo, env: { ...process.env, ...base } });
      let raw = "";
      let from = 0;
      let changed: () => void = () => undefined;
      p.stdout.setEncoding("utf8").on("data", (d: string) => { raw += d; changed(); });
      p.stdin.on("error", () => undefined);
      const closed = new Promise<number | null>((resolve) => p.once("close", resolve));
      return {
        async until(text) {
          const deadline = Date.now() + 15_000;
          for (;;) {
            const m = text.exec(raw.slice(from));
            if (m) {
              from += m.index + m[0].length;
              return;
            }
            if (Date.now() >= deadline) {
              p.kill("SIGKILL");
              throw new Error(`no ${text} within 15 s: ${JSON.stringify(raw.slice(from))}`);
            }
            let timer: NodeJS.Timeout | undefined;
            const over = await Promise.race([closed.then(() => true), new Promise<boolean>((resolve) => { changed = () => resolve(false); timer = setTimeout(changed, deadline - Date.now()); })]);
            clearTimeout(timer);
            if (over && !text.test(raw.slice(from))) throw new Error(`the tool ended without ${text}: ${raw}`);
          }
        },
        async shows(what) {
          const deadline = Date.now() + 15_000;
          while (!what.test(screenOf(raw))) {
            if (Date.now() >= deadline || p.exitCode !== null) {
              p.kill("SIGKILL");
              throw new Error(`the screen does not show ${what}:\n${screenOf(raw)}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          from = raw.length;
        },
        type: (keys) => void p.stdin.write(keys),
        kill: (signal) => void p.kill(signal),
        ended: async () => ({ status: await closed, raw }),
      };
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
