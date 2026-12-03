// adapter-claude.ts — what the command guard reads from a Claude Code hook payload, and how it
// answers in Claude's dialect.
//
// The shape is the one measured on the Claude Code CLI (docs/Command-Guard.md): snake_case
// `session_id`, `tool_name`, `tool_input` and `hook_event_name`, with `agent_id` and
// `agent_type` added on a subagent's calls. Only the JSON deny nested under
// `hookSpecificOutput` is honored, so that is the output form; exit 2 carries the reason on
// stderr. Reading never throws: a payload that is not Claude-shaped is null, and the engine
// keeps its own stance on payloads it does not recognize.
//
// Types and pure functions only; no dependency outside this directory.

export interface ClaudeCall {
  /** The tool the host is about to run ("Bash" for a terminal command). */
  tool: string;
  /** The hook event, when the payload names one. */
  event: string | null;
  /** The terminal command, or null when the call carries none. */
  command: string | null;
  cwd: string | null;
  sessionId: string | null;
  /** Set on a subagent's calls: which agent made this one. */
  agentId: string | null;
  agentType: string | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** The call a Claude payload describes, or null when the payload is not Claude-shaped. */
export function readClaudePayload(payload: unknown): ClaudeCall | null {
  if (!isObject(payload) || typeof payload["tool_name"] !== "string") return null;
  const input = payload["tool_input"];
  return {
    tool: payload["tool_name"],
    event: text(payload["hook_event_name"]),
    command: isObject(input) && typeof input["command"] === "string" ? input["command"] : null,
    cwd: text(payload["cwd"]),
    sessionId: text(payload["session_id"]),
    agentId: text(payload["agent_id"]),
    agentType: text(payload["agent_type"]),
  };
}

/** The deny object Claude reads: the decision nested under `hookSpecificOutput`. */
export function claudeDenyBody(reason: string): { hookSpecificOutput: { hookEventName: "PreToolUse"; permissionDecision: "deny"; permissionDecisionReason: string } } {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
}

/** The deny answer in Claude's dialect: exit 2, the nested JSON on stdout, the reason on stderr. */
export function claudeDeny(reason: string): { exitCode: 2; stdout: string; stderr: string } {
  return { exitCode: 2, stdout: `${JSON.stringify(claudeDenyBody(reason))}\n`, stderr: `${reason}\n` };
}
