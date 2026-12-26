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
  /** The process of the session that the user has open, where the CLI or the system shows it. */
  userPid?: number;
  /** The user has it open in a terminal; absent when the place is not known. */
  inTerminal?: true;
  /** A turn is running in a session that the user has open. */
  inTurn?: true;
  /** Another agent-* tool is changing the worker at this moment, so nothing can be concluded from how it looks. */
  claimed?: true;
}

export interface ModelInUse {
  model: string;
  /** Empty when the CLI did not record one. */
  effort: string;
  /** Time of that answer (ms since epoch). */
  at: number;
}

/** Everything a session is started with, except its first message. */
export interface SessionOptions {
  /** Display name of the session. */
  name: string;
  /** Folder the worker works in. */
  cwd: string;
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

export interface StartRequest extends SessionOptions {
  /** The message that starts the turn; for a new worker the launch brief. */
  prompt: string;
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
  /**
   * Give the worker its next message and another model with it. The CLI may need a
   * new session for that; the returned ID is the one to use from now on, and the old
   * session is ended. The caller has checked that the worker is neither
   * working nor with the user. When it fails, the old session can still be continued.
   */
  changeModel(sessionId: string, request: StartRequest): { sessionId: string };
  /** Take a session that was replaced off the CLI's list; its conversation stays on disk. A failure does not matter. */
  forget(sessionId: string): void;
  /** End the worker's process; the session stays and can be continued. */
  stop(sessionId: string): void;
  /** Open the session in this terminal, without stopping the worker, until the user leaves it. Returns the CLI's exit status. */
  attach(sessionId: string, cwd: string): number;
  /** How the user leaves a session that attach has opened, for the tool to say beforehand. */
  readonly leaveHint: string;
  /** How the user opens the session after the worker was stopped, one way per line. `env` is what the worker's tools need there. */
  openHint(worker: { sessionId: string; name: string; repo: string }, env: Record<string, string>): string[];
  /** The same for a VS Code window that is open on the repo. */
  vscodeHint(worker: { sessionId: string; name: string }): string[];
  /** The link that opens the session in a tab of the VS Code window with this number. */
  vscodeLink(sessionId: string, window: number): string;
  /** How the user leaves a session in VS Code, and what that does. */
  readonly vscodeLeaveHint: string;
  /** The folders of the list in which the CLI starts no worker, because the user has not trusted them yet. */
  untrusted(folders: string[]): string[];
  /** Record the user's trust for folders, keeping everything else in the CLI's settings. */
  trust(folders: string[]): void;
  /** Time of the last entry in the worker's log (ms since epoch), or null when there is no log. */
  lastActivity(sessionId: string, cwd: string): number | null;
  /** Time of the last message that the user typed into the session themselves (ms since epoch), or null when there is none. */
  lastUserMessage(sessionId: string, cwd: string): number | null;
  /** The model and effort of the worker's last answer, or null when it has not answered yet. */
  modelInUse(sessionId: string, cwd: string): ModelInUse | null;
}

export function adapterFor(cli: string): AgentAdapter {
  if (cli === "claude") return claudeAdapter();
  throw new AgentCliError(`no adapter for the CLI "${cli}"`);
}
