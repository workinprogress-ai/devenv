// The Copilot adapter, against the payload fixtures (synthetic until a real capture replaces
// them; see the fixtures' README) and through the real engine, with the Claude adapter beside it:
// the same call must be judged the same on both lanes, only the answer's form differs.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { copilotDeny, copilotDenyBody, readCopilotPayload } from "../../guard/adapter-copilot.ts";
import { claudeDeny } from "../../guard/adapter-claude.ts";

const require = createRequire(import.meta.url);
const FIXTURES = join(import.meta.dirname, "..", "fixtures");
const fixture = (dir: string, name: string): unknown => JSON.parse(readFileSync(join(FIXTURES, dir, name), "utf8"));
const copilot = (name: string): unknown => fixture("guard-copilot-payloads", name);
const claude = (name: string): unknown => fixture("guard-claude-payloads", name);
const engine = require(join(import.meta.dirname, "..", "..", "guard", "engine.ts")) as {
  run: (input: string) => { exitCode: number; stdout: string; stderr: string };
};
// A git command is judged by where it lands: run it from inside the workspace.
const inside = join(import.meta.dirname, "..", "..", "..");
const withCwd = (payload: unknown): string => JSON.stringify({ ...(payload as object), cwd: inside });

describe("guard/adapter-copilot: reading a payload", () => {
  it("reads a main-session terminal call whether toolArgs is a JSON string or an object", () => {
    const expected = { tool: "bash", command: "git push origin main", cwd: "/workspaces/ws", sessionId: "c-main", agentId: null, agentType: null, parentAgentId: null };
    expect(readCopilotPayload(copilot("cli-bash.json"))).toEqual(expected);
    expect(readCopilotPayload(copilot("cli-bash-object.json"))).toEqual(expected);
  });

  it("reads the agent fields a subagent's call carries, with the same session", () => {
    const main = readCopilotPayload(copilot("cli-bash.json"));
    const sub = readCopilotPayload(copilot("cli-subagent.json"));
    expect(sub).toMatchObject({ agentId: "a1", agentType: "explore", parentAgentId: "a0", command: main?.command });
    expect(sub?.sessionId).toBe(main?.sessionId);
  });

  it("reads the shared runtime's payload (the fixture sits with Claude's), which has no cwd", () => {
    expect(readCopilotPayload(claude("copilot-shared.json"))).toMatchObject({ tool: "bash", command: "git push", cwd: null, sessionId: "s1" });
  });

  it("a non-terminal call carries no command", () => {
    expect(readCopilotPayload(copilot("cli-non-terminal.json"))).toMatchObject({ tool: "edit", command: null });
  });

  it("is null for what is not Copilot-shaped, and never throws", () => {
    for (const p of [claude("main-bash.json"), null, undefined, 5, "x", [], {}, { toolName: 5 }]) {
      expect(readCopilotPayload(p)).toBeNull();
    }
  });

  it("a toolArgs that is not JSON, or has a non-string command, carries no command", () => {
    expect(readCopilotPayload({ toolName: "bash", toolArgs: "{ nope" })?.command).toBeNull();
    expect(readCopilotPayload({ toolName: "bash", toolArgs: { command: 5 } })?.command).toBeNull();
    expect(readCopilotPayload({ toolName: "bash", toolArgs: "[]" })?.command).toBeNull();
  });
});

describe("guard/adapter-copilot: the deny answer", () => {
  it("is exit 2, the flat JSON on stdout and the reason on stderr", () => {
    const d = copilotDeny("no");
    expect(d.exitCode).toBe(2);
    expect(JSON.parse(d.stdout)).toEqual({ permissionDecision: "deny", permissionDecisionReason: "no" });
    expect(d.stderr).toBe("no\n");
    expect(copilotDenyBody("no")).toEqual(JSON.parse(d.stdout));
  });

  it("is what the engine answers every Copilot payload with", () => {
    for (const f of ["cli-bash.json", "cli-bash-object.json", "cli-subagent.json"]) {
      const r = engine.run(withCwd(copilot(f)));
      expect(r.exitCode, f).toBe(2);
      const reason = JSON.parse(r.stdout).permissionDecisionReason as string;
      expect(r.stdout, f).toBe(copilotDeny(reason).stdout);
      expect(r.stderr, f).toBe(copilotDeny(reason).stderr);
    }
    expect(engine.run(withCwd(copilot("cli-non-terminal.json"))).exitCode).toBe(0);
  });
});

describe("guard: Claude and Copilot parity", () => {
  it("judges the same call the same way: same verdict, same reason, only the form differs", () => {
    const c = engine.run(withCwd(claude("main-bash.json")));
    const p = engine.run(withCwd(copilot("cli-bash.json")));
    expect(c.exitCode).toBe(2);
    expect(p.exitCode).toBe(2);
    const claudeReason = JSON.parse(c.stdout).hookSpecificOutput.permissionDecisionReason as string;
    const copilotReason = JSON.parse(p.stdout).permissionDecisionReason as string;
    expect(copilotReason).toBe(claudeReason);
    expect(c.stdout).toBe(claudeDeny(claudeReason).stdout);
    expect(p.stdout).toBe(copilotDeny(copilotReason).stdout);
    // The reason is on stderr in both: the one channel the shared runtime reads.
    expect(c.stderr).toBe(p.stderr);
  });

  it("allows the same harmless command on both lanes", () => {
    const ls = { command: "ls -la" };
    expect(engine.run(JSON.stringify({ tool_name: "Bash", tool_input: ls, cwd: inside })).exitCode).toBe(0);
    expect(engine.run(JSON.stringify({ toolName: "bash", toolArgs: JSON.stringify(ls), cwd: inside })).exitCode).toBe(0);
  });
});
