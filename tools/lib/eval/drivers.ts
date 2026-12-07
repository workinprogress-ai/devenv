// drivers.ts — the host behind an eval run. A driver runs one fixture under one arm on one agent
// host and returns the commands the agent ran (with their exit codes where the host reports them).
//
// The instruction text reaches a driver through the arm's workspace: `prepareArm` writes it to
// `instructions.md` in the workspace base, and each driver delivers it in the way its host loads
// instructions. Results never carry a tool's output or the model's prose.
import { claudeAgent, type Agent, type ClaudeOptions } from "./arms.ts";

export type HostName = "claude" | "copilot";

export interface HostDriver {
  host: HostName;
  /** The model id the run is asked to use, or "default" when the host picks its own. */
  model: string;
  agent: Agent;
}

/** The Claude Code host: instruction text goes in as an appended system prompt, with the workspace's CLAUDE.md loading disabled. */
export function claudeDriver(options: ClaudeOptions): HostDriver {
  return { host: "claude", model: options.model ?? "default", agent: claudeAgent(options) };
}
