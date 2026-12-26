// agent-trust and the adapter's trust part: only the exact folder counts, nothing
// else in the CLI's settings changes, and only the user can record trust.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeAdapter } from "../../lib/domain/agents/claude-adapter.ts";
import { resolveTier } from "../../lib/domain/command-descriptors.ts";
import { agentFixture, type AgentFixture } from "./harness/agent-fixture.ts";
import { drivePty } from "./harness/pty.ts";
import { toolScript } from "./harness/run-tool.ts";

vi.setConfig({ testTimeout: 60_000 });

let f: AgentFixture;
let settings: string;
const read = (): { projects: Record<string, Record<string, unknown>>; [k: string]: unknown } => JSON.parse(readFileSync(settings, "utf8"));
const savedConfig = process.env["CLAUDE_CONFIG_DIR"];
beforeEach(() => {
  f = agentFixture();
  const config = f.stub.env()["CLAUDE_CONFIG_DIR"]!;
  mkdirSync(config, { recursive: true });
  settings = join(config, ".claude.json");
  writeFileSync(settings, JSON.stringify({ numStartups: 7, projects: { "/other": { allowedTools: ["x"], hasTrustDialogAccepted: true }, [f.repo]: { mcpServers: { a: 1 }, hasTrustDialogAccepted: false } } }), { mode: 0o600 });
  process.env["CLAUDE_CONFIG_DIR"] = config;
});
afterEach(() => {
  if (savedConfig === undefined) delete process.env["CLAUDE_CONFIG_DIR"];
  else process.env["CLAUDE_CONFIG_DIR"] = savedConfig;
  f.remove();
});
/** As the user: a terminal, and none of an agent session's variables. */
const asUser = (args: string, answer: string, env: Record<string, string> = {}): ReturnType<typeof drivePty> =>
  drivePty("env", ["-u", "CLAUDECODE", "-u", "CLAUDE_CODE_SESSION_ID", "-u", "DEVENV_AGENT_WORKER", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), "node", toolScript("agent-trust"), args], { keys: [answer], initialDelayMs: 1500, env: { ...f.stub.env({ DEVENV_AGENTS_DIR: f.agents }) } });

describe("the adapter", () => {
  it("counts a folder as trusted only when it is named itself", () => {
    expect(claudeAdapter().untrusted(["/other", "/other/sub", f.repo, "/new"])).toEqual(["/other/sub", f.repo, "/new"]);
  });

  it("records trust and keeps everything else, the file's mode included", () => {
    claudeAdapter().trust([f.repo, "/new"]);
    expect(read()).toEqual({ numStartups: 7, projects: { "/other": { allowedTools: ["x"], hasTrustDialogAccepted: true }, [f.repo]: { mcpServers: { a: 1 }, hasTrustDialogAccepted: true }, "/new": { hasTrustDialogAccepted: true } } });
    expect(statSync(settings).mode & 0o777).toBe(0o600);
    expect(existsSync(`${settings}.lock`)).toBe(false);
  });

  it("creates the settings of a CLI that was never used, and writes through a symlink", () => {
    const config = join(f.dir, "fresh");
    mkdirSync(config);
    process.env["CLAUDE_CONFIG_DIR"] = config;
    claudeAdapter().trust(["/new"]);
    expect(claudeAdapter().untrusted(["/new"])).toEqual([]);
    const linked = join(f.dir, "linked");
    mkdirSync(linked);
    symlinkSync(settings, join(linked, ".claude.json"));
    process.env["CLAUDE_CONFIG_DIR"] = linked;
    claudeAdapter().trust(["/new"]);
    expect(read().projects["/new"]).toEqual({ hasTrustDialogAccepted: true });
  });

  it("changes nothing while another process holds the lock, or when the file is damaged", () => {
    mkdirSync(`${settings}.lock`);
    const before = readFileSync(settings, "utf8");
    expect(() => claudeAdapter().trust(["/new"])).toThrow(/has been held for 10 s/);
    expect(readFileSync(settings, "utf8")).toBe(before);
    rmdirSync(`${settings}.lock`);
    writeFileSync(settings, "{ half");
    expect(() => claudeAdapter().trust(["/new"])).toThrow(/cannot read/);
    expect(readFileSync(settings, "utf8")).toBe("{ half");
    expect(existsSync(`${settings}.lock`)).toBe(false);
  });
});

describe("agent-trust", () => {
  it("check lists what is not trusted with the user's command, and changes nothing", () => {
    const before = readFileSync(settings, "utf8");
    const sub = join(f.repo, "src");
    mkdirSync(sub);
    const r = f.tool("agent-trust", ["check", f.repo, sub]);
    expect(r.status).toBe(3);
    expect(r.stdout).toBe(`not trusted by claude yet:\n  ${f.repo}\nThe user trusts them in a terminal with:\n  agent-trust ${f.repo}\n`);
    expect(readFileSync(settings, "utf8")).toBe(before);
    claudeAdapter().trust([f.repo]);
    expect(f.tool("agent-trust", ["check", f.repo]).status).toBe(0);
  });

  it("records trust for the user after a yes, and nothing without one", async () => {
    const no = await asUser(f.repo, "n");
    expect(no.out).toMatch(/nothing was changed/);
    expect(no.status).toBe(3);
    expect(read().projects[f.repo]!["hasTrustDialogAccepted"]).toBe(false);
    const yes = await asUser(f.repo, "y");
    expect(yes.status).toBe(0);
    expect(read().projects[f.repo]!["hasTrustDialogAccepted"]).toBe(true);
  });

  it("is closed to agents, to workers and to calls without a terminal", async () => {
    expect(f.tool("agent-trust", [f.repo]).stderr).toMatch(/for the user, not for an agent session/);
    expect(f.tool("agent-trust", [f.repo], { DEVENV_AGENT_WORKER: "w" }).stderr).toMatch(/this session is worker "w"/);
    const noTerminal = f.tool("agent-trust", [f.repo], { CLAUDECODE: undefined, CLAUDE_CODE_SESSION_ID: undefined });
    expect(noTerminal.stderr).toMatch(/needs a terminal/);
    expect(noTerminal.status).toBe(3);
    expect((await asUser(f.repo, "y", { CLAUDECODE: "1" })).status).toBe(3);
    expect(read().projects[f.repo]!["hasTrustDialogAccepted"]).toBe(false);
    expect(resolveTier("agent-trust", ["repos/app"])?.tier).toBe("prohibited");
    expect(resolveTier("agent-trust", ["repos/app", "check"])?.tier).toBe("prohibited");
    expect(resolveTier("agent-trust", ["check", "repos/app"])?.tier).toBe("read-only");
  });

  it("rejects a call without a folder, and one that is none", () => {
    expect(f.tool("agent-trust", ["check"]).status).toBe(2);
    expect(f.tool("agent-trust", ["check", join(f.dir, "nowhere")]).status).toBe(2);
  });
});
