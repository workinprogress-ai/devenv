// unlisted.ts — the command guard's setting for programs no descriptor describes.
//
// Every program the descriptors do not declare is "unlisted". The user chooses what that means:
//
//   allow   (the default) an unlisted program runs and is written to the observe log, so the
//           user can see what agents actually reach for before ever tightening anything;
//   deny    an unlisted program is refused as a grantable prohibited unit named by the program,
//           so the user can open it for a while with guard-grant.
//
// The setting is one word in a file outside every repository (<config home>/devenv/guard-unlisted),
// beside the opt-out file, because the policy file is committed and an agent session can edit a
// repository. A missing file means allow. A file that is present but cannot be read, or holds
// anything other than the two words, means deny with a message naming the repair: a setting the
// guard cannot trust never loosens it. Only the user changes the file (guard-unlisted, from a
// terminal); the engine only reads it.
//
// Some words that look like programs are not, and are never refused as unlisted: shell builtins
// and keywords, functions the same command defines, anything that is not a plausible program name
// (assignments, flags and scrub placeholders), a program run by path (a script the repository
// owns), and a program built at run time (the parser has no name to judge). Wrapper programs
// (`env`, `command`, `xargs`, `time`) are judged by the program they run, as the parser resolves them.
//
// Node built-ins only: the engine loads this inside the guarded path.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { globRegExp } from "./grants.ts";
import type { Invocation } from "./parse.ts";

export type UnlistedMode = "allow" | "deny";

export interface UnlistedSetting {
  mode: UnlistedMode;
  /** Why the setting could not be trusted (and so is deny), or null when it is valid or absent. */
  problem: string | null;
}

/** Where the setting lives: <config home>/devenv/guard-unlisted, the guard's config directory. */
export function unlistedPath(env: NodeJS.ProcessEnv, home: string = homedir()): string {
  const config = typeof env.XDG_CONFIG_HOME === "string" && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, ".config");
  return join(config, "devenv", "guard-unlisted");
}

/** The setting a file's text means. `null` is a missing file (allow); anything but the two words is deny with a problem. */
export function parseSetting(text: string | null): UnlistedSetting {
  if (text === null) return { mode: "allow", problem: null };
  const word = text.trim();
  if (word === "allow" || word === "deny") return { mode: word, problem: null };
  return { mode: "deny", problem: "the file holds something other than `allow` or `deny`" };
}

/** Read the setting file. A missing file is allow; a file that cannot be read is deny. Never throws. */
export function readSetting(file: string): UnlistedSetting {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException | null)?.code === "ENOENT") return parseSetting(null);
    return { mode: "deny", problem: "the file cannot be read" };
  }
  return parseSetting(text);
}

/** Shell builtins and reserved words: never executables, never refused as unlisted. */
export const SHELL_BUILTINS: ReadonlySet<string> = new Set([
  ".", ":", "[", "[[", "alias", "bg", "bind", "break", "builtin", "caller", "cd", "command", "compgen", "complete", "continue", "declare",
  "dirs", "disown", "echo", "enable", "eval", "exec", "exit", "export", "false", "fc", "fg", "getopts", "hash", "help", "history", "jobs",
  "kill", "let", "local", "logout", "mapfile", "popd", "printf", "pushd", "pwd", "read", "readarray", "readonly", "return", "set", "shift",
  "shopt", "source", "suspend", "test", "times", "trap", "true", "type", "typeset", "ulimit", "umask", "unalias", "unset", "wait",
  "case", "do", "done", "elif", "else", "esac", "fi", "for", "function", "if", "in", "select", "then", "time", "until", "while", "{", "}", "!",
]);

/** The names a command defines as shell functions (`f() { ...; }`, `function f { ...; }`). A call to one is not a program. */
export function definedFunctions(command: string): Set<string> {
  const names = new Set<string>();
  const re = /(?:^|[\s;&|(){}])(?:function\s+([A-Za-z_][\w.-]*)|([A-Za-z_][\w.-]*)\s*\(\s*\))/g;
  for (let m = re.exec(command); m !== null; m = re.exec(command)) {
    const name = m[1] ?? m[2];
    if (name !== undefined) names.add(name);
  }
  return names;
}

// A plausible program name: starts with a letter or digit and holds letters, digits and . _ + -.
// Assignments (`IFS=x`), flags and punctuation fail it. A scrub placeholder never reaches a real command.
const PROGRAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

/** True when a word is a program the unlisted setting may judge by name: a plausible name that is not a shell builtin. */
export function isProgramName(word: string): boolean {
  return PROGRAM_NAME.test(word) && !SHELL_BUILTINS.has(word);
}

/** True when the invocation names a program the unlisted setting may judge: a bare, plausible name that is not a builtin and not a function this command defines. */
export function isJudgeable(inv: Invocation, functions: ReadonlySet<string>): boolean {
  if (inv.program === null || inv.programPath !== undefined) return false;
  if (!PROGRAM_NAME.test(inv.program)) return false;
  return !SHELL_BUILTINS.has(inv.program) && !functions.has(inv.program);
}

/** The tool that changes the setting. The setting file carries the same name, so one name covers both. */
export const UNLISTED_TOOL = "guard-unlisted";

const TOOL_EXTENSIONS = [".ts", ".js", ".mjs", ".cjs", ".sh"];

/** True when a word names the setting tool or its file by any path (`guard-unlisted`, `tools/ts/guard-unlisted.ts`,
 *  `~/.config/devenv/guard-unlisted`, the write-in-progress `guard-unlisted.part`). Only the file name counts, so
 *  `guard-unlisted.test.ts` and `unlisted.ts` are other files. */
export function namesUnlistedTool(word: string): boolean {
  const base = word.slice(word.lastIndexOf("/") + 1);
  return base === UNLISTED_TOOL || base === `${UNLISTED_TOOL}.part` || TOOL_EXTENSIONS.some((ext) => base === `${UNLISTED_TOOL}${ext}`);
}

/** True when text, such as the program string of `awk` or `python3 -c`, mentions the tool or its file as a token: the
 *  name, optionally with a script extension, not part of a longer name. */
export function mentionsUnlistedTool(text: string): boolean {
  return /(^|[^A-Za-z0-9_.-])guard-unlisted(\.(ts|js|mjs|cjs|sh|part))?(?![A-Za-z0-9_.-])/.test(text);
}

const GUARD_STATE_FILES = ["guard-unlisted", "guard-unlisted.part", "guard-grants.json", "guard-grants.json.part", "guard-disabled", "guard-disabled.part"];

/** True when a path word has a glob in a segment after a `devenv` directory that sits in the config or state home
 *  (`~/.config/devenv/guard-*`) and could expand to one of the guard's own state files. The parent directory makes even
 *  a short pattern meaningful, which the bare-pattern length rule cannot say; a `devenv` directory anywhere else (a
 *  clone under `repos/devenv/`) is not the guard's state. */
export function globsGuardStateFile(word: string): boolean {
  const segments = word.split("/");
  for (let at = 0; at < segments.length; at++) {
    if (segments[at] !== "devenv" || !isStateHomeSegment(segments, at)) continue;
    return segments.slice(at + 1).some((segment) => {
      if (!/[?*[]/.test(segment)) return false;
      const re = globRegExp(segment);
      return re !== null && GUARD_STATE_FILES.some((name) => re.test(name));
    });
  }
  return false;
}

/** True when the segment before index `at` is the config home, the state home, or a variable that names one. */
function isStateHomeSegment(segments: readonly string[], at: number): boolean {
  const prev = segments[at - 1] ?? "";
  if (prev === ".config" || /^\$\{?XDG_(CONFIG|STATE)_HOME\}?$/.test(prev)) return true;
  return prev === "state" && segments[at - 2] === ".local";
}

// A path that starts at the user's home or at a state-home variable: the only place the guard's directories live.
const HOME_ANCHOR = /^(~|\$\{?HOME\}?|\$\{?XDG_(CONFIG|STATE)_HOME\}?|\/home\/[^/]+|\/root|\/Users\/[^/]+)(\/|$)/;
const STATE_HOME_DIRECTORY = /(^|\/)(\.config|\.local\/state|\$\{?XDG_(CONFIG|STATE)_HOME\}?)\/?$/;

/** True when a path word is, or globs to, a directory that holds the guard's state files, so removing or moving it takes
 *  them along: the config or state home, or its `devenv` directory, reached from the user's home. A relative `.config`
 *  (a repository's own) is not the guard's. */
export function namesGuardStateDirectory(word: string): boolean {
  if (!HOME_ANCHOR.test(word)) return false;
  const trimmed = word.replace(/\/+$/, "");
  if (STATE_HOME_DIRECTORY.test(trimmed)) return true;
  const segments = trimmed.split("/");
  const last = segments[segments.length - 1] ?? "";
  if (last === "devenv") return STATE_HOME_DIRECTORY.test(segments.slice(0, -1).join("/"));
  // A glob in the last segment that could name `devenv` (`~/.config/*`, `~/.config/d*`).
  if (/[?*[]/.test(last)) {
    const re = globRegExp(last);
    if (re !== null && re.test("devenv") && STATE_HOME_DIRECTORY.test(segments.slice(0, -1).join("/"))) return true;
  }
  return false;
}

/** Programs that remove or move what they are given: the ones a directory word is judged for. */
export const REMOVERS: ReadonlySet<string> = new Set(["rm", "rmdir", "unlink", "shred", "mv", "truncate"]);

/** Programs that read their program from standard input when given no script word. */
export const STDIN_INTERPRETERS: ReadonlySet<string> = new Set(["node", "bash", "sh", "zsh", "dash", "python", "python3", "deno", "bun", "tsx", "ts-node", "ruby", "perl", "nodejs", "php", "ksh", "fish"]);
