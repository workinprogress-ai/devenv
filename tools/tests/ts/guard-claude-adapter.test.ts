// The Claude adapter, against the payload fixtures (synthetic until a real capture replaces
// them; see the fixtures' README) and through the real engine.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDeny, readClaudePayload } from "../../guard/adapter-claude.ts";

const require = createRequire(import.meta.url);
const DIR = join(import.meta.dirname, "..", "fixtures", "guard-claude-payloads");
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(DIR, name), "utf8"));
const engine = require(join(import.meta.dirname, "..", "..", "guard", "engine.ts")) as {
  run: (input: string) => { exitCode: number; stdout: string; stderr: string };
};

describe("guard/adapter-claude: reading a payload", () => {
  it("reads a main-session terminal call", () => {
    expect(readClaudePayload(fixture("main-bash.json"))).toEqual({
      tool: "Bash",
      event: "PreToolUse",
      command: "git push origin main",
      cwd: "/workspaces/ws",
      sessionId: "s-main",
      agentId: null,
      agentType: null,
    });
  });

  it("reads the agent fields a subagent's call carries, with the same session", () => {
    const main = readClaudePayload(fixture("main-bash.json"));
    const sub = readClaudePayload(fixture("subagent-bash.json"));
    expect(sub).toMatchObject({ agentId: "a1", agentType: "general-purpose", command: main?.command });
    expect(sub?.sessionId).toBe(main?.sessionId);
  });

  it("a non-terminal call carries no command", () => {
    expect(readClaudePayload(fixture("non-terminal.json"))).toMatchObject({ tool: "Edit", command: null });
  });

  it("is null for what is not Claude-shaped, and never throws", () => {
    for (const p of [fixture("copilot-shared.json"), null, undefined, 5, "x", [], {}, { tool_name: 5 }]) {
      expect(readClaudePayload(p)).toBeNull();
    }
  });

  it("ignores a non-string command and empty strings", () => {
    expect(readClaudePayload({ tool_name: "Bash", tool_input: { command: 5 }, session_id: "" })).toMatchObject({ command: null, sessionId: null });
  });
});

describe("guard/adapter-claude: the deny answer", () => {
  it("is exit 2, the nested JSON on stdout and the reason on stderr", () => {
    const d = claudeDeny("no");
    expect(d.exitCode).toBe(2);
    expect(JSON.parse(d.stdout).hookSpecificOutput).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no" });
    expect(d.stderr).toBe("no\n");
  });

  it("is what the engine answers a Claude payload with", () => {
    // A git command is judged by where it lands: run it from inside the workspace.
    const inside = join(import.meta.dirname, "..", "..", "..");
    for (const f of ["main-bash.json", "subagent-bash.json"]) {
      const r = engine.run(JSON.stringify({ ...(fixture(f) as object), cwd: inside }));
      expect(r.exitCode, f).toBe(2);
      const reason = JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason as string;
      expect(r.stdout).toBe(claudeDeny(reason).stdout);
      expect(r.stderr).toBe(claudeDeny(reason).stderr);
    }
    expect(engine.run(JSON.stringify(fixture("non-terminal.json"))).exitCode).toBe(0);
  });
});
