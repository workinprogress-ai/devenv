// observe.cjs — the command guard's observe log: what it let through that it could not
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
// CommonJS with no dependencies beyond its siblings; the scrub is loaded only when there is
// something to write, so the common path pays nothing.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAX_BYTES = 1024 * 1024;
const MAX_SNIPPET = 400;

/** Where the log goes: the override, else <state home>/devenv/guard-observe.jsonl. */
function logPath(env, home) {
  const override = env.DEVENV_GUARD_OBSERVE_LOG;
  if (typeof override === "string" && override !== "") return path.resolve(override);
  const state = typeof env.XDG_STATE_HOME === "string" && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, ".local", "state");
  return path.join(state, "devenv", "guard-observe.jsonl");
}

/** One observation as a log record: kind, program and a redacted snippet (null when it cannot be made safe). */
function redact(observation, now) {
  const corpus = require("./replay-corpus.cjs");
  let snippet = null;
  if (typeof observation.command === "string") {
    const scrubbed = corpus.scrubCommand(observation.command);
    const cut = scrubbed.length > MAX_SNIPPET ? `${scrubbed.slice(0, MAX_SNIPPET)}…` : scrubbed;
    snippet = corpus.scanForSecrets(cut).length === 0 ? cut : null;
  }
  const record = { t: now.toISOString(), kind: String(observation.kind) };
  if (typeof observation.program === "string") record.program = observation.program;
  record.command = snippet;
  return record;
}

/**
 * Append the observations to the log. Returns { written, skipped }: how many records went in,
 * and why none did when none did. Never throws.
 *   options.env, options.home, options.now   defaults: process.env, os.homedir(), the current time
 *   options.workspace, options.realpath      the workspace root and file system, as the engine has them
 */
function writeObservations(observed, options) {
  try {
    if (!Array.isArray(observed) || observed.length === 0) return { written: 0, skipped: "nothing observed" };
    const opts = options || {};
    const realpath = opts.realpath !== undefined ? opts.realpath : fs.realpathSync;
    const scope = require("./scope.cjs");
    const workspace = opts.workspace !== undefined ? opts.workspace : scope.deriveWorkspaceRoot(__dirname, realpath);
    // Without a workspace root there is no way to tell that the file is outside the repository.
    if (workspace === null) return { written: 0, skipped: "the workspace root could not be determined" };

    const file = logPath(opts.env !== undefined ? opts.env : process.env, opts.home !== undefined ? opts.home : os.homedir());
    if (scope.isInside(file, workspace.root, workspace.realRoot, [], realpath)) {
      return { written: 0, skipped: "the log path is inside the workspace" };
    }
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch (e) {
      if (!e || e.code !== "ENOENT") throw e;
    }
    if (size >= MAX_BYTES) return { written: 0, skipped: "the log is full" };

    const now = opts.now !== undefined ? opts.now : new Date();
    const lines = observed.map((o) => `${JSON.stringify(redact(o, now))}\n`).join("");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, lines, { mode: 0o600 });
    return { written: observed.length, skipped: null };
  } catch (e) {
    return { written: 0, skipped: `the log could not be written: ${e && e.message}` };
  }
}

module.exports = { writeObservations, redact, logPath, MAX_BYTES, MAX_SNIPPET };
