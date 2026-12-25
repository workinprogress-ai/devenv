// worker-env.ts — the environment of a worker. Two things must not reach it:
// DEVENV_IN_TOOL, which tool launchers set and which would tell the command
// guard that the worker's own commands come from a devenv tool, and the
// identity of the orchestrating session.
//
// A background worker does not reliably inherit the launching process's
// environment: the CLI's background service keeps the environment of whoever
// started it. So there are two outputs. launchEnv is the cleaned environment
// for starting the CLI; when that start also starts the service, the service
// keeps it for every later session, so it holds no worker's identity.
// settingsEnv holds the values the CLI sets inside the worker itself, which is
// the only route that always arrives and survives a stop and resume.
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Variables that describe the calling session or tool launch, never a worker. */
export const SESSION_VARIABLES = [
  "DEVENV_IN_TOOL",
  "DEVENV_REPO",
  "DEVENV_AGENTS_DIR",
  "DEVENV_AGENT_RUN",
  "DEVENV_AGENT_WORKER",
  "CLAUDECODE",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_ENTRYPOINT",
] as const;

export interface WorkerEnv {
  launchEnv: NodeJS.ProcessEnv;
  settingsEnv: Record<string, string>;
}

/**
 * Put toolsDir on a PATH so that its tools win over another devenv checkout's:
 * directly before the first other devenv tools folder, or at the end when there
 * is none. Entries before that point, such as the guard's stand-ins, keep their
 * place.
 */
export function withToolsOnPath(path: string, toolsDir: string, isDevenvTools = (dir: string): boolean => existsSync(join(dir, "ts", "plan-parse.ts"))): string {
  const entries = path.split(delimiter).filter((e) => e !== "" && e !== toolsDir);
  const at = entries.findIndex((e) => isDevenvTools(e));
  if (at === -1) entries.push(toolsDir);
  else entries.splice(at, 0, toolsDir);
  return entries.join(delimiter);
}

export function workerEnv(base: NodeJS.ProcessEnv, worker: { run: string; worker: string; toolsDir: string }): WorkerEnv {
  const launchEnv: NodeJS.ProcessEnv = { ...base };
  for (const name of SESSION_VARIABLES) delete launchEnv[name];
  const path = withToolsOnPath(base["PATH"] ?? "", worker.toolsDir);
  launchEnv["PATH"] = path;
  return {
    launchEnv,
    settingsEnv: {
      // Empty counts as not set for the command guard; a variable cannot be removed through settings.
      DEVENV_IN_TOOL: "",
      // The caller's repo target must not aim the worker's issue and PR calls.
      DEVENV_REPO: "",
      DEVENV_AGENT_RUN: worker.run,
      DEVENV_AGENT_WORKER: worker.worker,
      PATH: path,
    },
  };
}
