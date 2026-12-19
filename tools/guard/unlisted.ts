// unlisted.ts — the command guard's setting for programs no descriptor describes.
//
// Every program the descriptors do not declare is "unlisted". The user chooses what that means:
//
//   allow   (the default) an unlisted program runs and is written to the observe log, so the
//           user can see what agents actually reach for before ever tightening anything;
//   deny    an unlisted program is refused as a grantable prohibited unit named by the program,
//           so the user can open it for a while with devenv-guard-grant.
//
// The setting is one word in a file outside every repository (<config home>/devenv/guard-unlisted),
// beside the opt-out file, because the policy file is committed and an agent session can edit a
// repository. A missing file means allow. A file that is present but cannot be read, or holds
// anything other than the two words, means deny with a message naming the repair: a setting the
// guard cannot trust never loosens it. Only the user changes the file (devenv-guard-unlisted, from a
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
import { isAbsolute, join, posix } from "node:path";
import { globPositions, globRegExp } from "./grants.ts";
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

/** The tool that changes the setting. */
export const UNLISTED_TOOL = "devenv-guard-unlisted";

/** The setting file's name, which is also the name of the tool's library module: both are refused like the tool. */
export const UNLISTED_FILE = "guard-unlisted";

const TOOL_EXTENSIONS = [".ts", ".js", ".mjs", ".cjs", ".sh"];

/** True when a word names the setting tool or its file by any path (`devenv-guard-unlisted`, `tools/ts/devenv-guard-unlisted.ts`,
 *  `~/.config/devenv/guard-unlisted`, the write-in-progress `guard-unlisted.part`). Only the file name counts, so
 *  `guard-unlisted.test.ts` and `unlisted.ts` are other files. */
export function namesUnlistedTool(word: string): boolean {
  const base = word.slice(word.lastIndexOf("/") + 1);
  return base === `${UNLISTED_FILE}.part` || [UNLISTED_TOOL, UNLISTED_FILE].some((name) => base === name || TOOL_EXTENSIONS.some((ext) => base === `${name}${ext}`));
}

/** True when text, such as the program string of `awk` or `python3 -c`, mentions the tool or its file as a token: the
 *  name, optionally with a script extension, not part of a longer name. */
export function mentionsUnlistedTool(text: string): boolean {
  return /(^|[^A-Za-z0-9_.-])(devenv-)?guard-unlisted(\.(ts|js|mjs|cjs|sh|part))?(?![A-Za-z0-9_.-])/.test(text);
}

const GUARD_STATE_FILES = ["guard-unlisted", "guard-unlisted.part", "guard-grants.json", "guard-grants.json.part", "guard-disabled", "guard-disabled.part"];

/** The words a segment can expand to by brace expansion (`guard-disable{d,}` is `guard-disable` and `guard-disabled`), bounded so a
 *  hostile pattern cannot blow up. A segment with no braces is itself. */
function expandBraces(segment: string, budget: { left: number; over: boolean } = { left: 64, over: false }): string[] {
  const open = segment.indexOf("{");
  if (open === -1) return [segment];
  let depth = 0;
  let close = -1;
  for (let i = open; i < segment.length; i++) {
    if (segment[i] === "{") depth++;
    else if (segment[i] === "}" && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close === -1) return [segment];
  const parts: string[] = [];
  let level = 0;
  let from = open + 1;
  for (let i = open + 1; i < close; i++) {
    if (segment[i] === "{") level++;
    else if (segment[i] === "}") level--;
    else if (segment[i] === "," && level === 0) {
      parts.push(segment.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(segment.slice(from, close));
  const out: string[] = [];
  for (const part of parts) {
    for (const rest of expandBraces(segment.slice(close + 1), budget)) {
      if (budget.left-- <= 0) {
        budget.over = true;
        return [segment];
      }
      out.push(...expandBraces(segment.slice(0, open) + part + rest, budget));
    }
  }
  return out;
}

/** The words a word can expand to by brace expansion, or null when it expands to more than the bound (it then cannot be shown to
 *  name nothing in particular). A word with no braces is itself. */
export function braceSpellings(word: string): string[] | null {
  const budget = { left: 64, over: false };
  const out = expandBraces(word, budget);
  return budget.over ? null : out;
}

/** True when a segment could name one of the guard's state files: literally, by a glob or bracket pattern, by brace expansion,
 *  or by a variable or substitution that builds the name at run time. */
function segmentMayNameStateFile(segment: string, maybeOnly = false): boolean {
  if (/[$`]/.test(segment)) return !maybeOnly;
  const budget = { left: 64, over: false };
  const candidates = expandBraces(segment, budget);
  // A pattern too large to expand cannot be shown not to name a state file, so it is treated as naming one.
  if (budget.over) return true;
  return candidates.some((candidate) => {
    // When the working directory only may be the state directory, a pattern fixing fewer than six positions (`*`, `[Acme]*`)
    // is too loose to say anything about.
    if (maybeOnly && globPositions(candidate) < 6) return false;
    if (GUARD_STATE_FILES.includes(candidate)) return segment !== candidate;
    if (!/[?*[]/.test(candidate)) return false;
    const re = globRegExp(candidate);
    return re !== null && GUARD_STATE_FILES.some((name) => re.test(name));
  });
}

/** True when a path word names, by a pattern or a built name, a file in the config or state home's `devenv` directory that could
 *  be one of the guard's own state files (`~/.config/devenv/guard-*`, `guard-disable{d,}`, `$f`). The parent directory makes even
 *  a short pattern meaningful, which the bare-pattern length rule cannot say; a `devenv` directory anywhere else (a clone under
 *  `repos/devenv/`) is not the guard's state. With `relativeToStateDir` (the command's working directory is, or may be, that
 *  directory) a word with no directory part is judged the same way. */
export function globsGuardStateFile(word: string, relativeToStateDir: boolean | "maybe" = false): boolean {
  const segments = word.split("/");
  if (relativeToStateDir !== false && segments.length === 1) return segmentMayNameStateFile(word, relativeToStateDir === "maybe");
  for (let at = 0; at < segments.length; at++) {
    if (segments[at] !== "devenv" || !isStateHomeSegment(segments, at)) continue;
    return segments.slice(at + 1).some((seg) => segmentMayNameStateFile(seg));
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
  const trimmed = posix.normalize(word).replace(/\/+$/, "").replace(/\/\.$/, "");
  if (STATE_HOME_DIRECTORY.test(trimmed) || /(^|\/)\.copilot(\/hooks)?$/.test(trimmed)) return true;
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

/** True when a path word is the state directory or lies inside it (`~/.config/devenv`, `$XDG_STATE_HOME/devenv/x`), reached from the
 *  user's home or a state-home variable. */
export function insideGuardStateDirectory(word: string): boolean {
  if (!HOME_ANCHOR.test(word)) return false;
  return /(^|\/)(\.config|\.local\/state|\$\{?XDG_(CONFIG|STATE)_HOME\}?)\/devenv(\/|$)/.test(word);
}

/** Programs that remove or move what they are given: the ones a directory word is judged for. */
export const REMOVERS: ReadonlySet<string> = new Set(["rm", "rmdir", "unlink", "shred", "mv", "truncate"]);

/** Programs that read their program from standard input when given no script word. */
export const STDIN_INTERPRETERS: ReadonlySet<string> = new Set(["node", "bash", "sh", "zsh", "dash", "python", "python3", "deno", "bun", "tsx", "ts-node", "ruby", "perl", "nodejs", "php", "ksh", "fish"]);
