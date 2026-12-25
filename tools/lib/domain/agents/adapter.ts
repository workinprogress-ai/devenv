// adapter.ts — what the agent-* tools need from a coding CLI, and nothing more.
// Everything that knows one CLI's flags, output or files lives in its adapter;
// the tools use only this interface. States are neutral words, so a second CLI
// maps its own onto them.
import { claudeAdapter } from "./claude-adapter.ts";

/**
 * working     a turn is running
 * asking      a question dialog is open; it is lost if the session is stopped
 * permission  the session waits for a permission decision
 * with-user   the user has the session open
 * idle        the turn is over and the process is still there
 * stopped     no process; the session can be continued
 * missing     the CLI does not know the session
 * unknown     the CLI could not be asked; says nothing about the session
 */
export type LiveState = "working" | "asking" | "permission" | "with-user" | "idle" | "stopped" | "missing" | "unknown";

export interface LiveWorker {
  state: LiveState;
  /** The CLI's own words for the state, as a hint for the reader. */
  detail: string;
  /** A process exists for the session. */
  hasProcess: boolean;
}

export interface StartRequest {
  /** Display name of the session. */
  name: string;
  /** Folder the worker works in. */
  cwd: string;
  /** The first message: the launch brief. */
  prompt: string;
  /** Empty = the CLI's default. */
  model: string;
  /** Empty = no effort is passed. */
  effort: string;
  /** False for an unattended worker: it gets no question dialog. */
  attended: boolean;
  /** Environment for starting the CLI. */
  launchEnv: NodeJS.ProcessEnv;
  /** Variables the CLI sets inside the worker. */
  settingsEnv: Record<string, string>;
}

export class AgentCliError extends Error {
  /**
   * Whether a session may exist although the call failed: "none" for sure, "look"
   * when the listing will tell, "unclear" when the CLI was cut off in the middle.
   */
  readonly leftover: "none" | "look" | "unclear";
  constructor(message: string, leftover: "none" | "look" | "unclear" = "look") {
    super(message);
    this.leftover = leftover;
  }
}

export interface AgentAdapter {
  /** Name as used in records and settings. */
  readonly cli: string;
  /** The CLI's version, or throws AgentCliError when the CLI cannot be run. */
  version(): string;
  /** Start a worker in the background and return its session ID. */
  start(req: StartRequest): { sessionId: string };
  /** One snapshot of all sessions; pass it to liveState for every worker. */
  snapshot(): unknown;
  liveState(snapshot: unknown, sessionId: string): LiveWorker;
  /** The session ID of a worker known only by its name: its start was cut off before the ID was recorded. */
  findByName(snapshot: unknown, worker: { name: string; repo: string; startedAt: string }): string | null;
  /**
   * Give the worker its next message under the same session ID. The caller has
   * checked that the worker is neither working nor with the user.
   */
  send(sessionId: string, cwd: string, message: string, launchEnv: NodeJS.ProcessEnv): void;
  /** End the worker's process; the session stays and can be continued. */
  stop(sessionId: string): void;
  /** How the user opens the session, one way per line. */
  openHint(worker: { sessionId: string; name: string; repo: string }): string[];
  /** Time of the last entry in the worker's log (ms since epoch), or null when there is no log. */
  lastActivity(sessionId: string, cwd: string): number | null;
}

export function adapterFor(cli: string): AgentAdapter {
  if (cli === "claude") return claudeAdapter();
  throw new AgentCliError(`no adapter for the CLI "${cli}"`);
}
