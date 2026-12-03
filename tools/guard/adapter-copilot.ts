// adapter-copilot.ts — what the command guard reads from a Copilot hook payload, and how it
// answers in Copilot's dialect.
//
// Two Copilot hosts send the camelCase shape: the shared runtime inside VS Code (measured, see
// docs/Command-Guard.md) and the standalone Copilot CLI's native `preToolUse` event (from GitHub's
// documentation). Both carry `sessionId`, `toolName` and `toolArgs`, plus `cwd` on the CLI, and
// `agentId`, `agentType` and `parentAgentId` on a subagent's calls. `toolArgs` is sometimes an
// object and sometimes a JSON-encoded string, so both are read.
//
// The answers differ per host and one output carries all of them: the CLI reads a flat
// `permissionDecision` object on stdout and ignores stderr on exit 2, while the shared runtime
// ignores any JSON and reads exit 2 with the reason on stderr. So a deny is exit 2, the flat JSON,
// and the reason on stderr. Reading never throws: a payload that is not Copilot-shaped is null.
//
// Types and pure functions only; no dependency outside this directory.

export interface CopilotCall {
  /** The tool the host is about to run ("bash" for a terminal command). */
  tool: string;
  /** The terminal command, or null when the call carries none. */
  command: string | null;
  cwd: string | null;
  sessionId: string | null;
  /** Set on a subagent's calls: which agent made this one, and which agent started it. */
  agentId: string | null;
  agentType: string | null;
  parentAgentId: string | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** The command inside `toolArgs`, whether it arrived as an object or as a JSON string. */
function commandOf(args: unknown): string | null {
  let value = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return isObject(value) && typeof value["command"] === "string" ? value["command"] : null;
}

/** The call a Copilot payload describes, or null when the payload is not Copilot-shaped. */
export function readCopilotPayload(payload: unknown): CopilotCall | null {
  if (!isObject(payload) || typeof payload["toolName"] !== "string") return null;
  return {
    tool: payload["toolName"],
    command: commandOf(payload["toolArgs"]),
    cwd: text(payload["cwd"]),
    sessionId: text(payload["sessionId"]),
    agentId: text(payload["agentId"]),
    agentType: text(payload["agentType"]),
    parentAgentId: text(payload["parentAgentId"]),
  };
}

/** The deny object the Copilot CLI reads: flat keys, no wrapper. */
export function copilotDenyBody(reason: string): { permissionDecision: "deny"; permissionDecisionReason: string } {
  return { permissionDecision: "deny", permissionDecisionReason: reason };
}

/** The deny answer in Copilot's dialect: exit 2, the flat JSON on stdout, the reason on stderr. */
export function copilotDeny(reason: string): { exitCode: 2; stdout: string; stderr: string } {
  return { exitCode: 2, stdout: `${JSON.stringify(copilotDenyBody(reason))}\n`, stderr: `${reason}\n` };
}
