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
// beside the enable flag, because the policy file is committed and an agent session can edit a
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
import type { Invocation } from "./parse.ts";

export type UnlistedMode = "allow" | "deny";

export interface UnlistedSetting {
  mode: UnlistedMode;
  /** Why the setting could not be trusted (and so is deny), or null when it is valid or absent. */
  problem: string | null;
}

/** Where the setting lives: <config home>/devenv/guard-unlisted, the enable flag's directory. */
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
