// The adapters against payloads captured from real hosts (Claude Code 2.1.334, Copilot CLI 1.0.120),
// with identifiers and paths scrubbed. These pin the shapes the hosts really send: the key sets, the
// object-typed toolArgs, and the subagent fields, so a host change shows up here and not in a session.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readClaudePayload } from "../../guard/adapter-claude.ts";
import { readCopilotPayload } from "../../guard/adapter-copilot.ts";

const FIXTURES = join(import.meta.dirname, "..", "fixtures");
const load = (dir: string, name: string): Record<string, unknown> => JSON.parse(readFileSync(join(FIXTURES, dir, name), "utf8")) as Record<string, unknown>;
const keys = (o: Record<string, unknown>): string[] => Object.keys(o).sort();

describe("captured Claude Code payloads", () => {
  const main = load("guard-claude-payloads", "captured-main-bash.json");
  const sub = load("guard-claude-payloads", "captured-subagent-bash.json");

  it("carry the measured key sets, and a subagent's call adds only agent_id and agent_type", () => {
    expect(keys(main)).toEqual(["cwd", "effort", "hook_event_name", "permission_mode", "prompt_id", "scratchpad_dir", "session_id", "tool_input", "tool_name", "tool_use_id", "transcript_path"]);
    expect(keys(sub)).toEqual([...keys(main), "agent_id", "agent_type"].sort());
  });

  it("are read as terminal calls with the same session for the main agent and the subagent", () => {
    expect(readClaudePayload(main)).toMatchObject({ tool: "Bash", command: "echo one", sessionId: "captured-session" });
    expect(readClaudePayload(sub)).toMatchObject({ command: "echo from-subagent", sessionId: "captured-session", agentType: "general-purpose" });
  });

  it("show a non-terminal tool (Agent) as a call the guard does not judge", () => {
    expect(load("guard-claude-payloads", "captured-agent-tool.json")["tool_name"]).toBe("Agent");
    expect(readClaudePayload(load("guard-claude-payloads", "captured-agent-tool.json"))?.command ?? null).toBeNull();
  });
});

describe("captured Copilot CLI payloads", () => {
  const main = load("guard-copilot-payloads", "captured-cli-bash.json");
  const sub = load("guard-copilot-payloads", "captured-cli-subagent.json");

  it("send toolArgs as an object, with no event name", () => {
    expect(keys(main)).toEqual(["cwd", "sessionId", "timestamp", "toolArgs", "toolCallId", "toolName"]);
    expect(typeof main["toolArgs"]).toBe("object");
    expect(main["toolName"]).toBe("bash");
  });

  it("give a subagent its own session, linked to the parent's by parentAgentId", () => {
    expect(keys(sub)).toEqual([...keys(main), "agentId", "agentType", "parentAgentId"].sort());
    expect(sub["sessionId"]).not.toBe(main["sessionId"]);
    expect(sub["parentAgentId"]).toBe(main["sessionId"]);
    expect(readCopilotPayload(sub)).toMatchObject({ command: "echo from-agent", agentType: "general-purpose", parentAgentId: "captured-session" });
  });

  it("show a subagent being started through a non-terminal tool (task)", () => {
    const task = load("guard-copilot-payloads", "captured-cli-task-tool.json");
    expect(task["toolName"]).toBe("task");
    expect(readCopilotPayload(task)?.command ?? null).toBeNull();
  });
});
