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
//   - the file is private to the user, and stops growing at a fixed size (a batch that would
//     cross it is cut, so the size is a ceiling and not a threshold);
//   - one call records at most MAX_RECORDS observations and scrubs each distinct command once,
//     because the log is written after the verdict and a hook that outlasts its timeout is
//     skipped by hosts that fail open: a command made of thousands of dynamic words must cost
//     the same as one made of twenty.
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
/** The observations a call records: at most MAX_RECORDS, in their original order. Granted uses are the
 *  audit trail of a grant and are kept first, so a command with many dynamic words ahead of one cannot push
 *  it out of the log. */
function chosen(observed: readonly Observation[]): Observation[] {
  if (observed.length <= MAX_RECORDS) return [...observed];
  const keep = new Set<number>();
  observed.forEach((o, i) => {
    if (o.kind === "granted" && keep.size < MAX_RECORDS) keep.add(i);
  });
  observed.forEach((_, i) => {
    if (keep.size < MAX_RECORDS) keep.add(i);
  });
  return observed.filter((_, i) => keep.has(i));
}

export interface ObservationRecord {
  t: string;
  kind: string;
  program?: string;
  host?: string;
  mode?: string;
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
/** The most observations one call records; the rest of a command's are the same kind again. */
export const MAX_RECORDS = 20;

/** Where the log goes: the override, else <state home>/devenv/guard-observe.jsonl. */
export function logPath(env: NodeJS.ProcessEnv, home: string): string {
  const override = env.DEVENV_GUARD_OBSERVE_LOG;
  if (typeof override === "string" && override !== "") return resolve(override);
  const state = typeof env.XDG_STATE_HOME === "string" && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(home, ".local", "state");
  return join(state, "devenv", "guard-observe.jsonl");
}

/** The redacted snippet of a command, or null when it cannot be made safe. */
function snippetOf(command: string): string | null {
  const corpus = require("./replay-corpus.ts") as typeof ReplayCorpusModule;
  const scrubbed = corpus.scrubCommand(command);
  const cut = scrubbed.length > MAX_SNIPPET ? `${scrubbed.slice(0, MAX_SNIPPET)}…` : scrubbed;
  return corpus.scanForSecrets(cut).length === 0 ? cut : null;
}

/** One observation as a log record: kind, program and a redacted snippet (null when it cannot be made safe).
 *  `cache` holds the snippets already made in this call, keyed by command. */
export function redact(observation: Observation, now: Date, cache?: Map<string, string | null>): ObservationRecord {
  let snippet: string | null = null;
  if (typeof observation.command === "string") {
    const hit = cache?.get(observation.command);
    if (hit !== undefined || cache?.has(observation.command)) snippet = hit ?? null;
    else {
      snippet = snippetOf(observation.command);
      cache?.set(observation.command, snippet);
    }
  }
  const program = typeof observation.program === "string" ? { program: observation.program } : {};
  const { host, mode } = observation;
  return { t: now.toISOString(), kind: String(observation.kind), ...program, ...(host !== undefined ? { host } : {}), ...(mode !== undefined ? { mode } : {}), command: snippet };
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
    const cache = new Map<string, string | null>();
    let room = MAX_BYTES - size;
    let lines = "";
    let written = 0;
    for (const o of chosen(observed)) {
      const line = `${JSON.stringify(redact(o, now, cache))}\n`;
      if (Buffer.byteLength(line) > room) break;
      room -= Buffer.byteLength(line);
      lines += line;
      written++;
    }
    if (written === 0) return { written: 0, skipped: "the log is full" };
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, lines, { mode: 0o600 });
    return { written, skipped: null };
  } catch (e) {
    return { written: 0, skipped: `the log could not be written: ${e && (e as Error).message}` };
  }
}
