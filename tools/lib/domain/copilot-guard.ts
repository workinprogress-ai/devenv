// copilot-guard.ts — the command guard's footprint in the Copilot CLI's user configuration: one
// file the guard owns outright, `${COPILOT_HOME:-~/.copilot}/hooks/devenv-guard.json`.
//
// The Copilot CLI loads every `*.json` in its user hooks directory, so, unlike Claude's single
// settings file, the guard needs no merge: it writes its own file and removes its own file. What it
// must never do is touch a file it did not write, so ownership is decided from the content by the
// same command test the Claude lane uses (the hook runs `node <path>/tools/guard/engine.ts`).
//
// The hook is the camelCase `preToolUse` event, whose payload the engine reads natively and whose
// deny is the flat form the engine answers camelCase payloads with (adapter-copilot.ts). No matcher
// is set: the engine allows every tool that is not a terminal, and a matcher that missed a terminal
// tool's name would leave it unguarded.
//
// Inert by default, like the Claude lane: nothing is installed unless the shared enable flag exists
// (enableFlagPath in claude-guard.ts). Pure functions here; the step does the file I/O.
import { join } from "node:path";
import { isGuardCommand } from "./claude-guard.ts";

export const HOOK_FILE = "devenv-guard.json";

/** A hook that runs longer is killed and the call goes through unguarded (the CLI fails open on a
 *  timeout), so the limit is generous for a script that answers in tens of milliseconds. */
export const TIMEOUT_SECONDS = 10;

/** Where the CLI reads its user configuration: `COPILOT_HOME` when it is an absolute path, else `~/.copilot`. */
export function copilotHome(env: NodeJS.ProcessEnv, home: string): string {
  const set = env["COPILOT_HOME"];
  return typeof set === "string" && set.startsWith("/") ? set : join(home, ".copilot");
}

export const hookFilePath = (copilotHomeDir: string): string => join(copilotHomeDir, "hooks", HOOK_FILE);

/** The owned file's exact text for a hook command. */
export function hookFileText(command: string): string {
  const file = { version: 1, hooks: { preToolUse: [{ type: "command", bash: command, timeoutSec: TIMEOUT_SECONDS }] } };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export type Ownership =
  /** No file there. */
  | { state: "absent" }
  /** A file the guard wrote, and the command its hook runs. */
  | { state: "ours"; command: string }
  /** A file at the guard's path that the guard did not write; never overwritten, never removed. */
  | { state: "foreign"; why: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What the text at the owned path is: nothing, the guard's own file, or something else. */
export function ownershipOf(text: string | null): Ownership {
  if (text === null) return { state: "absent" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: "foreign", why: "it is not valid JSON" };
  }
  if (!isObj(parsed) || !isObj(parsed["hooks"])) return { state: "foreign", why: "it is not a hooks file" };
  const events = Object.keys(parsed["hooks"]);
  const pre = parsed["hooks"]["preToolUse"];
  if (events.length !== 1 || !Array.isArray(pre) || pre.length !== 1 || !isObj(pre[0])) return { state: "foreign", why: "it holds more than the guard's one preToolUse hook" };
  const command = pre[0]["bash"];
  if (!isGuardCommand(command)) return { state: "foreign", why: "its hook does not run the guard's engine" };
  return { state: "ours", command: (command as string).trim() };
}

/** True when `text` is exactly what an install for `command` writes. */
export const isConverged = (text: string | null, command: string): boolean => text === hookFileText(command);
