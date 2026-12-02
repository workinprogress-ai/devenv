// observe.ts — the command guard's observe log: what it let through that it could not
// fully judge, written down so the people who own the guard can measure it.
//
// The engine returns observations with its verdict (a program built at run time, a heredoc
// fed to a program it cannot read); this module appends them to a log. The log is for
// deciding later whether a stricter stance would cost real work, so it records the kind, the
// program and a redacted command, never the command as typed:
//
//   - the command goes through the replay tool's scrub (secrets, URL credentials, names,
//     free text, the body of a heredoc no shell reads), is cut to a short snippet, and is
//     dropped altogether if it still trips the secret scan;
//   - the file lives outside the repository tree, under the user's state folder
//     (DEVENV_GUARD_OBSERVE_LOG overrides the path), and a path inside the workspace is
//     refused, so an observation can never be committed by accident;
//   - the file is private to the user, and stops growing at a fixed size.
//
// Logging is best effort and can never change the verdict: every failure is swallowed.
// Node built-ins and its siblings only; the scrub is loaded only when there is something to
// write, so the common path pays nothing.

import { appendFileSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Observation } from "./rule.ts";
import type * as ReplayCorpusModule from "./replay-corpus.ts";
import { deriveWorkspaceRoot, isInside, type RealPath, type Workspace } from "./scope.ts";

export type { Observation };

const require = createRequire(import.meta.url);

/** One line of the log: when, what kind, which program, and a redacted snippet (null when it cannot be made safe). */
export interface ObservationRecord {
  t: string;
  kind: string;
  program?: string;
  command: string | null;
}

export interface ObserveOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: Date;
  workspace?: Workspace | null;
  realpath?: RealPath;
}

export const MAX_BYTES = 1024 * 1024;
export const MAX_SNIPPET = 400;

/** Where the log goes: the override, else <state home>/devenv/guard-observe.jsonl. */
export function logPath(env: NodeJS.ProcessEnv, home: string): string {
  const override = env.DEVENV_GUARD_OBSERVE_LOG;
  if (typeof override === "string" && override !== "") return resolve(override);
  const state = typeof env.XDG_STATE_HOME === "string" && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(home, ".local", "state");
  return join(state, "devenv", "guard-observe.jsonl");
}

/** One observation as a log record: kind, program and a redacted snippet (null when it cannot be made safe). */
export function redact(observation: Observation, now: Date): ObservationRecord {
  const corpus = require("./replay-corpus.ts") as typeof ReplayCorpusModule;
  let snippet: string | null = null;
  if (typeof observation.command === "string") {
    const scrubbed = corpus.scrubCommand(observation.command);
    const cut = scrubbed.length > MAX_SNIPPET ? `${scrubbed.slice(0, MAX_SNIPPET)}…` : scrubbed;
    snippet = corpus.scanForSecrets(cut).length === 0 ? cut : null;
  }
  const program = typeof observation.program === "string" ? { program: observation.program } : {};
  return { t: now.toISOString(), kind: String(observation.kind), ...program, command: snippet };
}

/**
 * Append the observations to the log. Returns { written, skipped }: how many records went in,
 * and why none did when none did. Never throws.
 *   options.env, options.home, options.now   defaults: process.env, homedir(), the current time
 *   options.workspace, options.realpath      the workspace root and file system, as the engine has them
 */
export function writeObservations(observed: readonly Observation[] | null | undefined, options?: ObserveOptions): { written: number; skipped: string | null } {
  try {
    if (!Array.isArray(observed) || observed.length === 0) return { written: 0, skipped: "nothing observed" };
    const opts = options || {};
    const realpath = opts.realpath !== undefined ? opts.realpath : realpathSync;
    const workspace = opts.workspace !== undefined ? opts.workspace : deriveWorkspaceRoot(import.meta.dirname, realpath);
    // Without a workspace root there is no way to tell that the file is outside the repository.
    if (workspace === null) return { written: 0, skipped: "the workspace root could not be determined" };

    const file = logPath(opts.env !== undefined ? opts.env : process.env, opts.home !== undefined ? opts.home : homedir());
    if (isInside(file, workspace.root, workspace.realRoot, [], realpath)) {
      return { written: 0, skipped: "the log path is inside the workspace" };
    }
    let size = 0;
    try {
      size = statSync(file).size;
    } catch (e) {
      if (!e || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (size >= MAX_BYTES) return { written: 0, skipped: "the log is full" };

    const now = opts.now !== undefined ? opts.now : new Date();
    const lines = observed.map((o) => `${JSON.stringify(redact(o, now))}\n`).join("");
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, lines, { mode: 0o600 });
    return { written: observed.length, skipped: null };
  } catch (e) {
    return { written: 0, skipped: `the log could not be written: ${e && (e as Error).message}` };
  }
}
