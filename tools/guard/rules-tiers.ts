// rules-tiers.ts — the command guard's tier rule.
//
// A command's tier comes from the generated snapshot of the command descriptors
// (tiers.ts); the guard keeps no list of commands of its own. One tier is refused:
//
//   prohibited   the command is not available to agents at all. The deny text names the
//                program and the descriptor's sanctioned route, so the session is told
//                what to do instead of only what it may not do. A git command that acts
//                only on a repository outside the workspace is not the workspace's concern
//                (scope.ts; the policy's scope section decides what that means).
//
// A prohibited command the user has granted for now is allowed (grants.ts): a command grant
// opens every prohibited use of the command, a form grant only its form, and only a unit the
// descriptors mark grantable can be opened, whatever the grant file says. Each granted use
// is written to the observe log.
//
// The user's own control tools are the commands named here: devenv-guard-grant, devenv-guard-unlisted and
// devenv-guard-ctl are refused from every agent call in every spelling the parser resolves,
// independent of the descriptors and of any grant, because they are what opens, loosens or
// switches off the guard. The files they manage (the grants file, the unlisted-command setting
// and the opt-out file) are guarded the same way: a redirection onto one, or a program other
// than a reader given its path, is refused.
//
// Every other tier is allowed here, and so is a command no descriptor declares unless the
// user's unlisted-command setting says otherwise (unlisted.ts): a hook
// cannot tell which skill is running, so the license of a restricted command stays the
// skill's own check, and the host's approval step stays the gate for mutating and
// destructive ones. The rule judges what the parser resolved; it cannot see a program
// built at run time. The deny text never repeats the arguments.

import { posix } from "node:path";
import * as grants from "./grants.ts";
import * as ctl from "./guard-ctl.ts";
import type { Invocation } from "./parse.ts";
import type { Policy } from "./policy-schema.ts";
import type { RuleContext, RuleVerdict } from "./rule.ts";
import { literalAssignments, touchesProhibitedPath, widensLockedPaths, type PathWorld } from "./prohibited-paths.ts";
import * as scope from "./scope.ts";
import * as tiers from "./tiers.ts";
import * as unlisted from "./unlisted.ts";

export const name = "tiers";

// Programs whose commands act on a repository chosen by a directory: where one lands (the
// workspace's repositories, or somewhere else) decides whether the prohibition applies.
// The other prohibited commands act on no path, so scope does not enter into them.
const SCOPED_PROGRAMS = new Set(["git"]);

// Programs that only read or inspect their arguments, so a path to the grant tool among them
// (`cat tools/ts/devenv-guard-grant.ts`, `rg ... devenv-guard-grant.ts`) is not a way to run it. Anything else
// that carries the tool's name as a word, a launcher or an interpreter in any form, is refused.
// A program belongs here only if no argument makes it write a file or run another program, so
// `sed` (`w`, `-i`), `awk` (`>`) and `find` (`-fprintf`, `-exec`) are not readers: each writes
// arbitrary content to a file in one line. Reading the grant tool's source goes through `cat`,
// `rg`, `grep` and `ls`. The list is best-effort, not a proof: a program stays on it unless an
// argument that makes it write or run something is known, and NOT_READING records those arguments.
// A reader that has one not yet known is a gap the grant tool's own terminal and typed-confirmation
// gate still covers.
const READERS = new Set([
  "cat", "head", "tail", "less", "more", "bat", "nl", "wc", "stat", "file", "ls", "tree", "diff", "cmp",
  "grep", "egrep", "fgrep", "rg", "ag", "fd", "echo", "printf", "git", "eslint", "prettier", "tsc", "repo-stage",
]);

// A reader with one of these arguments is not reading: `rg --pre` and `fd -x` run a program,
// `tree -o` and `eslint -o` write a file. It loses its exemption for that invocation.
const NOT_READING: Record<string, RegExp> = {
  rg: /^--(pre|hostname-bin)(=|$)/,
  ag: /^--pager(=|$)/,
  bat: /^--pager(=|$)/,
  // `git show --output=` and `git diff --output=` write a file, `git grep -O` runs a pager program.
  git: /^(--output(=|$)|-O|--open-files-in-pager)/,
  fd: /^(--exec(-batch)?(=|$)|-[A-Za-z]*[xX][A-Za-z]*$)/,
  tree: /^(--output(=|$)|-[A-Za-z]*o$)/,
  eslint: /^(--output-file(=|$)|-o$)/,
};

/** True when the invocation is a reader doing nothing but reading. */
function isReading(inv: Invocation): boolean {
  if (inv.program === null || !READERS.has(inv.program)) return false;
  const flag = NOT_READING[inv.program];
  return flag === undefined || !inv.args.some((a) => flag.test(a));
}

// A name check that also reads the brace spellings of a word (`guard-{grant,x}`); a word that expands to more than the bound, and
// could be a guard tool, is treated as naming one.
const TOOL_HINT = /guard|ctl|unlisted|grant|lock/;
function spell(names: (word: string) => boolean): (word: string) => boolean {
  return (word) => {
    if (names(word)) return true;
    if (!word.includes("{")) return false;
    const variants = unlisted.braceSpellings(word);
    return variants === null ? TOOL_HINT.test(word) : variants.some(names);
  };
}
const namesGrant = spell(grants.namesGrantTool);
const namesUnlisted = spell(unlisted.namesUnlistedTool);
const namesCtl = spell(ctl.namesCtlTool);
const namesLock = spell(ctl.namesLockTool);
const namesOptOut = spell(ctl.namesOptOutFile);
const mentionsOptOut = spell(ctl.mentionsOptOutFile);

const GRANT_TOOL_DENY =
  "devenv-guard-grant opens a command the guard refuses, so it is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never run it, copy it, reproduce what it does or have another program run it. There is no sanctioned substitute: ask the user to run it.";

const GRANT_FILE_DENY =
  "The guard's grant file is written only by devenv-guard-grant, which is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never write, create, copy, move or remove that file. There is no sanctioned substitute: ask the user to run the tool.";

const MATCHED_WORD_MAX = 120;
// Characters that could break the line or the reading of the message: control characters (C0, DEL, C1), the Unicode line
// and paragraph separators, and the bidirectional marks and overrides.
const UNSAFE_IN_MESSAGE = /[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** The sentence that names the word a refusal matched, so the reader can see what set it off. The word is the command's own
 *  text, so characters that could break the line or its reading become spaces and backticks become quotes, keeping it one
 *  well-formed code span; a long word is cut to 120 characters. */
function matchedWord(word: string): string {
  const chars = Array.from(word.replace(UNSAFE_IN_MESSAGE, " ").replace(/`/g, "'"));
  return ` Matched word: \`${chars.length > MATCHED_WORD_MAX ? `${chars.slice(0, MATCHED_WORD_MAX).join("")}…` : chars.join("")}\`.`;
}

/** A word too long to show whole (a program string, a here-string body) narrowed to the piece that mentions the grants file;
 *  a word short enough to show is kept whole. */
function grantFileTrigger(word: string): string {
  return Array.from(word).length > MATCHED_WORD_MAX ? (grants.grantFileMention(word) ?? word) : word;
}

/** The word by which the invocation writes the grants file: a redirection onto it, or a word of a program that is not a
 *  reader; null when it does not. */
function grantFileWord(inv: Invocation): string | null {
  const redirect = inv.redirects.find((r) => grants.mentionsGrantFile(r));
  if (redirect !== undefined) return grantFileTrigger(redirect.replace(/^[0-9]*[<>&|]+/, ""));
  if (isReading(inv)) return null;
  const arg = inv.args.find((a) => grants.namesGrantFile(a) || grants.mentionsGrantFile(a));
  return arg === undefined ? null : grantFileTrigger(arg);
}

// Programs that take a whole command as one string argument and run it, some of them on a
// terminal of their own (`script -qc "devenv-guard-grant x" /dev/null` would give the tool a terminal).
// The words inside their arguments are read as words.
const STRING_RUNNERS = new Set(["script", "watch", "su", "tmux", "screen", "expect", "flock", "unbuffer"]);

/** True when the invocation runs the grant tool: it is the program, or it is a word of a program that is not a reader. */
function runsGrantTool(inv: Invocation): boolean {
  if (inv.program !== null && namesGrant(inv.program)) return true;
  if (inv.program !== null && STRING_RUNNERS.has(inv.program) && inv.args.some((a) => a.split(/\s+/).some(namesGrant))) return true;
  return !isReading(inv) && !(onlyChecks(inv) && !loadsFile(inv, (w) => namesGrant(w) || grants.mentionsGrantTool(w))) && inv.args.some((a) => namesGrant(a) || (!carriesText(inv) && grants.mentionsGrantTool(a)));
}

/** True for the issue and pull-request wrappers: their arguments are text they post (a title, a body, a comment), never a
 *  command they run, so a guard tool named inside that text is a mention and not a call. */
function carriesText(inv: Invocation): boolean {
  return inv.program !== null && /^(issue|pr)-[a-z-]+$/.test(inv.program);
}

const UNLISTED_TOOL_DENY =
  "devenv-guard-unlisted changes what the guard does with programs no descriptor describes, so it is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never run it, copy it, reproduce what it does or write its setting file. There is no sanctioned substitute: ask the user to run it.";

const CTL_TOOL_DENY =
  "devenv-guard-ctl is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal, and that includes its status report. Never run it, copy it, reproduce what it does or have another program run it. There is no sanctioned substitute.";

const LOCK_TOOL_DENY =
  "devenv-guard-lock is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal, and that includes its status report. Never run it, copy it, reproduce what it does or have another program run it. There is no sanctioned substitute.";

const OPT_OUT_FILE_DENY =
  "The guard's opt-out file is STRICTLY FORBIDDEN to agents: only the user changes it. Never create, write, copy, move or remove that file. There is no sanctioned substitute.";

/** True when the invocation runs the setting tool or writes its file: it is the program, a redirection onto it, or a
 *  word of a program that is not a reader. The tool and the file share one name, so one check covers both. */
function changesUnlistedSetting(inv: Invocation): boolean {
  if (inv.program !== null && namesUnlisted(inv.program)) return true;
  if (inv.program !== null && STRING_RUNNERS.has(inv.program) && inv.args.some((a) => a.split(/\s+/).some(namesUnlisted))) return true;
  if (inv.redirects.some((r) => unlisted.mentionsUnlistedTool(r) || namesUnlisted(r))) return true;
  return !isReading(inv) && !(onlyChecks(inv) && !loadsFile(inv, (w) => namesUnlisted(w) || unlisted.mentionsUnlistedTool(w))) && inv.args.some((a) => namesUnlisted(a) || (!carriesText(inv) && unlisted.mentionsUnlistedTool(a)));
}

/** True when the invocation runs the control tool: it is the program, or it is a word of a program that is not a reader. */
function runsCtlTool(inv: Invocation): boolean {
  if (inv.program !== null && namesCtl(inv.program)) return true;
  if (inv.program !== null && STRING_RUNNERS.has(inv.program) && inv.args.some((a) => a.split(/\s+/).some(namesCtl))) return true;
  if (inv.redirects.some((r) => ctl.mentionsCtlTool(r) || namesCtl(r))) return true;
  return !isReading(inv) && !(onlyChecks(inv) && !loadsFile(inv, (w) => namesCtl(w) || ctl.mentionsCtlTool(w))) && inv.args.some((a) => namesCtl(a) || (!carriesText(inv) && ctl.mentionsCtlTool(a)));
}

/** True when the invocation runs the lock tool: it is the program, or it is a word of a program that is not a reader. */
function runsLockTool(inv: Invocation): boolean {
  if (inv.program !== null && namesLock(inv.program)) return true;
  if (inv.program !== null && STRING_RUNNERS.has(inv.program) && inv.args.some((a) => a.split(/\s+/).some(namesLock))) return true;
  if (inv.redirects.some((r) => ctl.mentionsLockTool(r) || namesLock(r))) return true;
  return !isReading(inv) && !(onlyChecks(inv) && !loadsFile(inv, (w) => namesLock(w) || ctl.mentionsLockTool(w))) && inv.args.some((a) => namesLock(a) || (!carriesText(inv) && ctl.mentionsLockTool(a)));
}

/** True when the invocation writes the opt-out file: a redirection onto it, or a word of a program that is not a reader. */
function writesOptOutFile(inv: Invocation): boolean {
  if (inv.redirects.some((r) => mentionsOptOut(r) || namesOptOut(r))) return true;
  return !isReading(inv) && inv.args.some((a) => namesOptOut(a) || (!carriesText(inv) && mentionsOptOut(a)));
}

const GUARD_STATE_DENY =
  "The guard's own state (the grant file, the unlisted-command setting and the opt-out file) is changed only by the tools made for it, which are STRICTLY FORBIDDEN to agents: only the user runs them, from their own terminal. Never remove, move, replace, create or glob that state. There is no sanctioned substitute; if you need a refused command opened, ask the user to run the tool devenv-guard-grant for it.";

const STATE_DIRECTORY_CWD = /(^|\/)(\.config|\.local\/state|\$\{?XDG_(CONFIG|STATE)_HOME\}?)\/devenv\/?$/;

/** Whether the command's working directory is, or after a `cd` the guard cannot resolve may be, the config or state home's `devenv`
 *  directory, so a bare file name in it is the guard's state: `true` when it names that directory, `"maybe"` when the `cd` target
 *  was dynamic (`cd $d`, `cd -`) and so unknown, `false` otherwise. */
function stateDirectoryCwd(inv: Invocation): boolean | "maybe" {
  const cwd = inv.cwd;
  if (cwd === null) return false;
  const where = cwd.path ?? cwd.text;
  if (where !== undefined && STATE_DIRECTORY_CWD.test(where)) return true;
  if (cwd.path === undefined && (cwd.text === undefined || cwd.text === "-" || /[$`]/.test(cwd.text))) return "maybe";
  return false;
}

/** A word joined to the working directory it is read from when that directory is known, so `cd ~/.config; rm -rf devenv` reads
 *  as `~/.config/devenv`. */
function fromCwd(word: string, inv: Invocation): string {
  const where = inv.cwd !== null ? inv.cwd.path ?? inv.cwd.text : undefined;
  if (where === undefined || word.startsWith("/") || word.startsWith("~") || word.startsWith("$")) return word;
  return `${where}/${word}`;
}

/** True when the invocation reaches the guard's state by a glob, or removes or moves the directory that holds it. */
function disturbsGuardState(inv: Invocation): boolean {
  const rel = stateDirectoryCwd(inv);
  const globs = (word: string): boolean => unlisted.globsGuardStateFile(word, rel) || (rel === true && unlisted.globsGuardStateFile(posix.normalize(fromCwd(word, inv)), false)) || (inv.cwd !== null && unlisted.globsGuardStateFile(posix.normalize(fromCwd(word, inv)), false));
  if (inv.redirects.some((r) => !INPUT_REDIRECT.test(r) && globs(r.replace(REDIRECT_OPERATOR, "")))) return true;
  if (!isReading(inv) && inv.args.some(globs)) return true;
  // A copy, move, link or install whose destination is inside the state directory could plant a file there (the opt-out file) whatever
  // its source is called.
  if (inv.program !== null && (COPIERS.has(inv.program) || inv.program === "mv") && destinations(inv.program, inv.args).some((d) => unlisted.insideGuardStateDirectory(posix.normalize(fromCwd(d, inv))))) return true;
  return inv.program !== null && unlisted.REMOVERS.has(inv.program) && inv.args.some((a) => unlisted.namesGuardStateDirectory(fromCwd(a, inv)) || (a.includes("{") && (unlisted.braceSpellings(a)?.some((w) => unlisted.namesGuardStateDirectory(fromCwd(w, inv))) ?? false)));
}

const GUARD_STEP_DENY =
  "The setup steps that install or remove the guard's hooks, and setup.ts that runs them, are STRICTLY FORBIDDEN to agents: only the user runs setup, from their own terminal. Never run them, copy them or have another program run them. There is no sanctioned substitute.";

// Guard-owned closing for a refusal that has no route: the session stops and asks, and then takes the user's word.
// A session that is told a grant was given has no reason to test the lock or the grant file, and testing it is how a
// simple grant turns into a long investigation.
const STOP_AND_ASK =
  "There is no route, so stop here and ask the user, in plain words, for a grant or for instructions. When the user says it is granted or done, take their word for it: run the command again and carry on, and do not check or investigate permissions, locks or grant files to confirm it.";

const LOCKED_WIDEN_DENY =
  "The toolbox is kept read-only on purpose: tools/, copilot/ (skills, knowledge, engineering), .devcontainer/, .husky/, .host/, .github/, .vscode/, docs/, the files directly in the toolbox root, and the root directory itself. Never change permissions or attributes (chmod, chattr, setfacl) to make any of them writable, directly or through a parent directory. There is no sanctioned substitute in the running workspace: do not look for another way in. Tell the user that this change has to be made in a cloned copy of the devenv repository (see docs/Nested-Devenv-Development.md)." + " " + STOP_AND_ASK;

const GUARD_PATH_DENY =
  "This path is read-only on purpose. Protected are the guard's own code, rules, tier snapshot, state and hook files, the toolbox's code and rules (tools/, copilot/skills/, copilot/knowledge/, copilot/engineering/), the folders its lock keeps read-only (.devcontainer/, .husky/, .host/, .github/, .vscode/, docs/), the files directly in the toolbox root, the project settings files that can switch the guard off (.claude/settings*.json, .github/copilot/settings*.json), the devenv checkout's git hooks and git configuration (.git/hooks, .git/config), which run code at the next commit, the guard's state directory and the Copilot hooks directory. They are changed only by the user. A command that names one may only read it (cat, ls, grep, head, tail, git diff) or run or check it (node, bash, a test or check runner); never write, create, copy, move, truncate, chmod or remove it, and never redirect onto it. Writable in the toolbox root: repos/, tmp/, playground/, .runtime/, .local-artifacts/ and the other runtime directories. There is no sanctioned substitute in the running workspace: do not look for another way in. Tell the user that this change has to be made in a cloned copy of the devenv repository (see docs/Nested-Devenv-Development.md)." + " " + STOP_AND_ASK;

// Programs that run a script file or a program string; one given a guard step is running it.
const RUNNERS: ReadonlySet<string> = new Set([...unlisted.STDIN_INTERPRETERS, "npx", "pnpm", "npm", "yarn", "tsx", "env", "xargs", ".", "source"]);

/** True when the invocation runs a guard step script or setup.ts: it is the program, or an interpreter or string runner is given it. */
function runsGuardStep(inv: Invocation): boolean {
  const cwd = inv.cwd !== null && inv.cwd.path !== undefined ? inv.cwd.path : null;
  if (inv.program !== null && ctl.namesGuardStep(inv.programPath ?? inv.program, cwd)) return true;
  if (inv.program === null) return false;
  if (STRING_RUNNERS.has(inv.program) && inv.args.some((a) => a.split(/\s+/).some((w) => ctl.namesGuardStep(w, cwd)))) return true;
  const loads = loadsFile(inv, (w) => ctl.namesGuardStep(w, cwd) || ctl.mentionsGuardStep(w));
  if (loads && RUNNERS.has(inv.program)) return true;
  if (onlyChecks(inv)) return false;
  return RUNNERS.has(inv.program) && inv.args.some((a) => ctl.namesGuardStep(a, cwd) || (!carriesText(inv) && ctl.mentionsGuardStep(a)));
}

// Programs a package runner starts that only read, check or format source files.
const CHECKERS = new Set(["prettier", "eslint", "tsc", "knip", "shellcheck", "vitest", "jest", "biome", "madge", "dprint"]);
// Package-runner words that take no value, so the first word after them is the program it starts.
const RUNNER_PLAIN = new Set(["exec", "dlx", "run", "x", "--", "--no", "--yes", "-y", "--silent", "-q", "--no-install"]);
// Flags that load a file or a program string as code into whatever they are given to.
const LOADS_CODE = /^(-c|--config|-r|--require|--import|--loader|--experimental-loader|-e|--eval|-p|--print|--plugin|--globalSetup|--setupFiles|--setup|--preset|--parser)$/;

/** True when an invocation runs a checker over a file (`npx prettier --check f`, `node --check f`, `bash -n f`) and so does not run it.
 *  The check flag must come before the script word; a flag after it belongs to the script. */
function onlyChecks(inv: Invocation): boolean {
  const program = inv.program;
  const firstOperand = inv.args.findIndex((a) => !a.startsWith("-"));
  const before = firstOperand === -1 ? inv.args : inv.args.slice(0, firstOperand);
  if (program === "node" || program === "nodejs") return before.some((a) => a === "--check" || a === "-c") && !inv.args.some((a) => /^(-e|--eval|-p|--print|-r|--require|--import)$/.test(a));
  if (program === "bash" || program === "sh" || program === "zsh" || program === "dash") return before.some((a) => /^-[A-Za-z]*n[A-Za-z]*$/.test(a)) && !inv.args.some((a) => /^-[A-Za-z]*c/.test(a));
  if (program === "npx" || program === "pnpm" || program === "npm" || program === "yarn") {
    // Everything before the program the runner starts must be a plain word: an option with a value (`-p prettier`, `--filter x`) can
    // put a checker's name where the program's would be.
    const at = inv.args.findIndex((a) => !RUNNER_PLAIN.has(a));
    return at !== -1 && !(inv.args[at] as string).startsWith("-") && CHECKERS.has(inv.args[at] as string);
  }
  return false;
}

/** True when a word that `names` is loaded as code by the invocation: given to a code-loading flag (`--config f`, `--plugin=f`), or
 *  held in `NODE_OPTIONS`. A checker run over a file as its operand does not load it. */
function loadsFile(inv: Invocation, names: (word: string) => boolean): boolean {
  if (Object.values(inv.env).some((v) => typeof v === "string" && names(v))) return true;
  for (let i = 0; i < inv.args.length; i++) {
    const arg = inv.args[i] as string;
    const eq = arg.indexOf("=");
    if (eq !== -1 && LOADS_CODE.test(arg.slice(0, eq)) && names(arg.slice(eq + 1))) return true;
    if (i > 0 && LOADS_CODE.test(inv.args[i - 1] as string) && names(arg)) return true;
  }
  return false;
}

// Programs that write, create, move or remove the files they are given: every path they are given is judged.
const FILE_WRITERS: ReadonlySet<string> = new Set([
  "rm", "rmdir", "unlink", "shred", "mv", "tee", "truncate", "dd", "touch", "chmod", "chown", "patch", "sponge",
  "curl", "wget", "unzip", "split", "ed", "ex", "vi", "vim", "nvim", "nano", "emacs", "make", "gzip", "bzip2", "xz", "zip", "rename",
]);
// A copy, link or install writes only its destination; its sources are read.
const COPIERS: ReadonlySet<string> = new Set(["cp", "rsync", "install", "ln"]);
const REDIRECT_OPERATOR = /^(\d*<>|\d*>+\|?&?|&>+)/;

/** The words a copy, link or install writes: the argument of `-t`/`--target-directory`, else the last word that is not a flag. */
function destinations(program: string, args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const long = /^--target-directory(?:=(.*))?$/.exec(arg);
    // A short cluster ending in -t (`-rt`, `-Dt`) takes the next word; `-tDIR` carries its value.
    // `-t` is the target directory for cp, install and ln; for rsync it preserves times.
    const short = arg.startsWith("--") || program === "rsync" ? null : /^-([A-Za-z]*?)t(.*)$/.exec(arg);
    const value = long !== null ? (long[1] ?? args[i + 1]) : short !== null ? (short[2] !== "" ? short[2] : args[i + 1]) : undefined;
    if (value !== undefined) out.push(value);
  }
  if (out.length > 0) return out;
  const plain = args.filter((a) => !a.startsWith("-"));
  const last = plain[plain.length - 1];
  return last === undefined ? [] : [last];
}

// Programs that run the command they are given as an argument: it is judged as if it stood alone, in the directory they set.
const WRAPPERS: ReadonlySet<string> = new Set(["xargs", "env", "nice", "nohup", "time", "timeout", "stdbuf", "command", "exec", "sudo", "setsid", "ionice", "flock", "busybox"]);
const WRAPPED: ReadonlySet<string> = new Set([...FILE_WRITERS, ...COPIERS, ...unlisted.REMOVERS, "sed", "perl", "sort", "awk", "gawk", "find"]);

/** The commands a wrapper (`xargs rm`, `env -C dir tee f`) or `find -exec`/`-delete` runs, as invocations of their own. */
function wrappedInvocations(invocations: readonly Invocation[]): Invocation[] {
  const out: Invocation[] = [];
  for (const inv of invocations) {
    if (inv.program === null) continue;
    if (inv.program === "find") {
      const at = inv.args.findIndex((a) => /^-(exec|execdir|ok|okdir)$/.test(a));
      const paths: string[] = [];
      for (const a of inv.args) {
        if (a.startsWith("-") || a === "(" || a === "!") break;
        paths.push(a);
      }
      if (inv.args.includes("-delete")) out.push({ ...inv, program: "rm", args: paths });
      if (at !== -1) {
        const rest = inv.args.slice(at + 1);
        const end = rest.findIndex((a) => a === ";" || a === "+" || a === "\\;");
        const cmd = (end === -1 ? rest : rest.slice(0, end)).filter((a) => a !== "{}");
        if (cmd[0] !== undefined) out.push({ ...inv, program: cmd[0], args: [...cmd.slice(1), ...paths] });
      }
      continue;
    }
    if (!WRAPPERS.has(inv.program)) continue;
    const at = inv.args.findIndex((a) => WRAPPED.has(a));
    if (at === -1) continue;
    let cwd = inv.cwd;
    for (let i = 0; i < at; i++) {
      const m = /^(-C|--chdir)(=(.*))?$/.exec(inv.args[i] as string);
      const dir = m === null ? undefined : (m[3] ?? inv.args[i + 1]);
      if (dir !== undefined) cwd = /[$`~]/.test(dir) ? { unresolvable: true, text: dir } : { path: posix.normalize(dir) };
    }
    out.push({ ...inv, program: inv.args[at] as string, args: inv.args.slice(at + 1), cwd });
  }
  return out;
}

const globRegExp = grants.globRegExp;
const GLOB_TOOL_NAMES: ReadonlyArray<{ name: string; reason: string; names: (word: string) => boolean }> = [
  { name: grants.GRANT_TOOL, reason: GRANT_TOOL_DENY, names: namesGrant },
  { name: grants.GRANT_MODULE, reason: GRANT_TOOL_DENY, names: namesGrant },
  { name: unlisted.UNLISTED_TOOL, reason: UNLISTED_TOOL_DENY, names: namesUnlisted },
  { name: unlisted.UNLISTED_FILE, reason: UNLISTED_TOOL_DENY, names: namesUnlisted },
  { name: ctl.CTL_TOOL, reason: CTL_TOOL_DENY, names: namesCtl },
  { name: ctl.LOCK_TOOL, reason: LOCK_TOOL_DENY, names: namesLock },
];
const GLOB_DENY = "A pattern in this command could expand to a tool the guard refuses; name the files in full instead of a pattern. ";
const TOOL_EXT = /\.(ts|js|mjs|cjs|sh)$/;

/** The refusal for a glob that could expand to a user-only tool: as the program word, as a word of a string runner
 *  (`script -qc "./tools/devenv-guard-c* --disable"`), as a word of an interpreter, runner or copier, or as a word of another
 *  program that is not a reader. A pattern run directly needs to fix one position to be meant; one a program merely carries needs
 *  three, or eight when it names no `tools` directory, so a loose pattern (`guard*` or `[Acme.Unlisted]*` in a build command) is
 *  not a call. A position is a literal character, a `?` or a whole bracket expression (`grants.globPositions`). Only the part before a
 *  script extension counts: `*.ts` names no tool. A program path with a pattern only in a directory name still
 *  runs the tool its last word names. */
function globbedGuardTool(inv: Invocation): string | null {
  const words: Array<{ word: string; need: number }> = [];
  if (inv.program === null && inv.programPath !== undefined) words.push({ word: inv.programPath, need: 1 });
  if (inv.program !== null && STRING_RUNNERS.has(inv.program)) for (const a of inv.args) for (const w of a.split(/\s+/)) words.push({ word: w, need: 1 });
  else if (!isReading(inv)) {
    const carrier = inv.program !== null && (RUNNERS.has(inv.program) || COPIERS.has(inv.program) || inv.program === "mv");
    for (const a of inv.args) words.push({ word: a, need: carrier ? 3 : 8 });
  }
  for (const { word, need } of words) {
    const base = word.slice(word.lastIndexOf("/") + 1);
    if (!/[?*[]/.test(base)) {
      // The program word itself, with a pattern only in its directory: the shell runs the tool the last word names.
      if (inv.program === null && word === inv.programPath) for (const t of GLOB_TOOL_NAMES) if (t.names(base)) return t.reason + matchedWord(word);
      continue;
    }
    const positions = grants.globPositions(base.replace(TOOL_EXT, ""), { countQuestionMarks: true });
    const dir = word.slice(0, Math.max(0, word.lastIndexOf("/")));
    const inTools = /(^|\/)tools(\/ts)?$/.test(dir);
    if (positions < (inTools ? Math.min(need, 2) : need)) continue;
    const re = globRegExp(base);
    if (re === null) continue;
    for (const t of GLOB_TOOL_NAMES) if ([t.name, ...["ts", "js", "mjs", "cjs", "sh"].map((e) => `${t.name}.${e}`)].some((n) => re.test(n))) return (need === 1 ? t.reason : GLOB_DENY + t.reason) + matchedWord(word);
  }
  return null;
}

interface GuardedTool {
  names: (word: string) => boolean;
  mentions: (text: string) => boolean;
  reason: string;
}
const GUARDED_TOOLS: readonly GuardedTool[] = [
  { names: namesGrant, mentions: grants.mentionsGrantTool, reason: GRANT_TOOL_DENY },
  { names: namesUnlisted, mentions: unlisted.mentionsUnlistedTool, reason: UNLISTED_TOOL_DENY },
  { names: namesCtl, mentions: ctl.mentionsCtlTool, reason: CTL_TOOL_DENY },
  { names: namesLock, mentions: ctl.mentionsLockTool, reason: LOCK_TOOL_DENY },
];

const INPUT_REDIRECT = /^\d*<(?![<>])/;

/** True when an interpreter that reads its program from standard input is given a user-only tool: by a redirect
 *  (`node < tools/ts/devenv-guard-grant.ts`) or by another word of the same command (`cat tools/ts/devenv-guard-grant.ts | node`). */
function feedsInterpreter(invocations: readonly Invocation[], tool: GuardedTool): boolean {
  const names = (word: string): boolean => tool.names(word) || tool.mentions(word);
  const readers = invocations.filter((inv) => inv.program !== null && unlisted.STDIN_INTERPRETERS.has(inv.program) && !inv.args.some((a) => !a.startsWith("-") || a === "-"));
  return readers.some((reader) => reader.redirects.some((r) => INPUT_REDIRECT.test(r) && names(r.replace(INPUT_REDIRECT, ""))) || invocations.some((other) => other !== reader && other.args.some(names)));
}

// Guard-owned lines appended to every refusal of a prohibited command. They are not policy text:
// the first closes the obvious way around a refusal, the second hands the user the exact command
// that can open a grantable unit, so the session never has to guess it.
const NO_CIRCUMVENTION = "Do not reproduce a denied command through a script, an alias or an interpreter.";
const grantLine = (unit: string): string =>
  `If the user agrees to open it for a while, they run: devenv-guard-grant ${unit} (devenv-guard-grant is STRICTLY FORBIDDEN to you: never run it yourself).`;

/** Fill the policy's deny template: the program first, the route last, so a route is
 *  never read as a template itself. */
export function denyReason(policy: Policy, program: string, route: string | undefined): string {
  const template = route === undefined ? policy.tiers.denyTextNoRoute : policy.tiers.denyText;
  return template.split("{program}").join(program).split("{route}").join(route === undefined ? "" : route);
}

/** The unlisted-command setting applied to what the descriptors do not describe: logged in allow mode, refused as a
 *  grantable unit named by the program in deny mode. An invalid setting is deny, with the repair named. */
function judgeUnlisted(invocations: readonly Invocation[], ctx: RuleContext): RuleVerdict | null {
  const setting = ctx.unlisted;
  if (setting === undefined) return null;
  const functions = unlisted.definedFunctions(ctx.command);
  const seen = new Set<string>();
  for (const inv of invocations) {
    if (!unlisted.isJudgeable(inv, functions) || inv.program === null || seen.has(inv.program)) continue;
    if (tiers.resolve(ctx.tiers, inv.program, inv.args) !== null) continue;
    seen.add(inv.program);
    if (setting.mode === "allow") {
      ctx.observed.push({ kind: "unlisted", program: inv.program, command: ctx.command });
      continue;
    }
    if (ctx.grants !== undefined && grants.grantCovers(ctx.grants, inv.program)) {
      ctx.observed.push({ kind: "granted", program: inv.program, command: ctx.command });
      continue;
    }
    const lines = [ctx.policy.unlisted.denyText.split("{program}").join(inv.program), NO_CIRCUMVENTION, grantLine(inv.program), STOP_AND_ASK];
    if (setting.problem !== null) lines.push(`The unlisted-command setting is invalid (${setting.problem}), so it is treated as deny. Tell the user to repair it: run devenv-guard-unlisted allow or devenv-guard-unlisted deny from their own terminal.`);
    return { reason: lines.join(" ") };
  }
  return null;
}

export function evaluate(invocations: readonly Invocation[], ctx: RuleContext): RuleVerdict | null {
  const all = [...invocations, ...wrappedInvocations(invocations)];
  if (all.some(runsGrantTool)) return { reason: GRANT_TOOL_DENY };
  for (const inv of all) {
    const word = grantFileWord(inv);
    if (word !== null) return { reason: GRANT_FILE_DENY + matchedWord(word) };
  }
  if (all.some(changesUnlistedSetting)) return { reason: UNLISTED_TOOL_DENY };
  if (all.some(runsCtlTool)) return { reason: CTL_TOOL_DENY };
  if (all.some(runsLockTool)) return { reason: LOCK_TOOL_DENY };
  if (all.some(writesOptOutFile)) return { reason: OPT_OUT_FILE_DENY };
  if (all.some(runsGuardStep)) return { reason: GUARD_STEP_DENY };
  for (const tool of GUARDED_TOOLS) if (feedsInterpreter(invocations, tool)) return { reason: tool.reason };
  if (all.some(disturbsGuardState)) return { reason: GUARD_STATE_DENY };
  const world: PathWorld = {
    startDir: ctx.scope.startDir ?? process.cwd(),
    realpath: (p) => (ctx.scope.realpath as (p: string) => string)(p),
    env: process.env,
    workspaceRoot: ctx.scope.workspace?.root,
    toolboxRoot: ctx.scope.toolboxRoot,
    vars: literalAssignments(ctx.command),
  };
  if (all.some((inv) => touchesProhibitedPath(inv, world))) return { reason: GUARD_PATH_DENY };
  if (all.some((inv) => widensLockedPaths(inv, world))) return { reason: LOCKED_WIDEN_DENY };
  for (const inv of all) {
    const globbed = globbedGuardTool(inv);
    if (globbed !== null) return { reason: globbed };
  }
  for (const inv of invocations) {
    if (inv.program === null) continue;
    const answer = tiers.resolve(ctx.tiers, inv.program, inv.args);
    if (answer !== null && answer.tier === "prohibited") {
      if (SCOPED_PROGRAMS.has(inv.program) && ctx.policy.scope.outsideWorkspace === "allow" && !scope.classify(inv, ctx.scope).inside) continue;
      if (answer.grantable === true && ctx.grants !== undefined && grants.grantCovers(ctx.grants, inv.program, answer.matchedForm)) {
        ctx.observed.push({ kind: "granted", program: inv.program, command: ctx.command });
        continue;
      }
      const unit = answer.matchedForm !== undefined ? `${inv.program} ${answer.matchedForm}` : inv.program;
      const lines = [denyReason(ctx.policy, unit, answer.route), ...(answer.reason !== undefined ? [`Why there is no route: ${answer.reason}`] : []), NO_CIRCUMVENTION];
      if (answer.grantable === true) lines.push(grantLine(unit));
      if (answer.route === undefined) lines.push(STOP_AND_ASK);
      return { reason: lines.join(" ") };
    }
  }
  return judgeUnlisted(invocations, ctx);
}
