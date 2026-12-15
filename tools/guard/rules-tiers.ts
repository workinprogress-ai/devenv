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
const TOOL_HINT = /guard|ctl|unlisted|grant/;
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
const namesOptOut = spell(ctl.namesOptOutFile);
const mentionsOptOut = spell(ctl.mentionsOptOutFile);

const GRANT_TOOL_DENY =
  "devenv-guard-grant opens a command the guard refuses, so it is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never run it, copy it, reproduce what it does or have another program run it. There is no sanctioned substitute: ask the user to run it.";

const GRANT_FILE_DENY =
  "The guard's grant file is written only by devenv-guard-grant, which is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never write, create, copy, move or remove that file. There is no sanctioned substitute: ask the user to run the tool.";

/** True when the invocation writes the grants file: a redirection onto it, or a word of a program that is not a reader. */
function writesGrantFile(inv: Invocation): boolean {
  if (inv.redirects.some((r) => grants.mentionsGrantFile(r))) return true;
  return !isReading(inv) && inv.args.some((a) => grants.namesGrantFile(a) || grants.mentionsGrantFile(a));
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

const GUARD_CODE_DENY =
  "The guard's own code, rules, tier snapshot and hook file are changed only by the user. Never write, create, copy, move, truncate or remove them, and never redirect onto them. There is no sanctioned substitute: report the gap to the user and let them decide.";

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
// A program that writes only with one of these arguments.
const WRITES_WITH: Record<string, RegExp> = {
  sort: /^(--output(=|$)|-[A-Za-z]*o)/,
  shuf: /^(--output(=|$)|-[A-Za-z]*o)/,
  iconv: /^(--output(=|$)|-[A-Za-z]*o)/,
};
// A program whose operands after the first can be the file it writes (`uniq IN OUT`, `xxd IN OUT`), with the flags that take the next word as a value.
// A short cluster ending in one of the `valueLetters` (`uniq -cf 1`) takes the next word too.
const WRITES_SECOND_OPERAND: Record<string, { readonly valueFlags: ReadonlySet<string>; readonly valueLetters: string }> = {
  uniq: { valueFlags: new Set(["-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"]), valueLetters: "fsw" },
  xxd: { valueFlags: new Set(["-c", "-g", "-l", "-s", "-o", "-n", "-cols", "-seek", "-len", "-groupsize", "-offset", "-name", "-R"]), valueLetters: "" },
};

/** The operands of an invocation after the first: a bare `-` (stdin) is an operand, `--` ends the flags, and a flag that takes the next word hides it.
 *  A flag missing from the value lists leaves its value among the operands, which only widens what is refused. */
function operandsAfterFirst(args: readonly string[], rule: { readonly valueFlags: ReadonlySet<string>; readonly valueLetters: string }): string[] {
  const operands: string[] = [];
  let flags = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (flags && arg === "--") flags = false;
    else if (flags && rule.valueFlags.has(arg)) i++;
    else if (flags && /^-[A-Za-z]+$/.test(arg) && rule.valueLetters.includes(arg[arg.length - 1] as string)) i++;
    else if (!flags || arg === "-" || !arg.startsWith("-")) operands.push(arg);
  }
  return operands.slice(1);
}
const IN_PLACE = /^(--in-place(=|$)|-[A-Za-z]*i)/;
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

/** The words a `tar` writes: its archive and its `-C` directory; the files it archives are only read. */
function tarWrites(args: readonly string[]): string[] {
  const out: string[] = [];
  const cluster = args[0] !== undefined && !args[0].startsWith("-") ? args[0] : undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "-C" || arg === "--directory" || arg === "-f" || arg === "--file") out.push(args[i + 1] ?? "");
    else if (arg.startsWith("--directory=") || arg.startsWith("--file=")) out.push(arg.slice(arg.indexOf("=") + 1));
    else if (/^-[A-Za-z]*f$/.test(arg)) out.push(args[i + 1] ?? "");
  }
  if (cluster !== undefined && cluster.includes("f")) out.push(args[1] ?? "");
  return out;
}

/** True when the invocation writes a file that holds the guard's own code, tier resolver, descriptors or hook: a redirection onto
 *  one, or a program that writes files given its path. Reading it, and running the engine to test it, are not writes. */
function writesGuardCode(inv: Invocation): boolean {
  const known = inv.cwd === null ? undefined : (inv.cwd.path ?? inv.cwd.text);
  const cwd = known !== undefined && !/[$`]/.test(known) ? known : null;
  if (inv.redirects.some((r) => !INPUT_REDIRECT.test(r) && ctl.namesGuardCode(r.replace(REDIRECT_OPERATOR, ""), cwd))) return true;
  const program = inv.program;
  if (program === null) return false;
  if (program === "sed" || program === "perl") {
    if (inv.args.some((a) => IN_PLACE.test(a))) return inv.args.some((a) => ctl.namesGuardCode(a, cwd));
    // A script that writes (`w file`, `print > "file"`) names the file inside a string with spaces.
    return inv.args.some((a) => /\s/.test(a) && /tools\/guard/.test(a));
  }
  const flag = WRITES_WITH[program];
  if (flag !== undefined) return inv.args.some((a) => flag.test(a)) && inv.args.some((a) => ctl.namesGuardCode(a, cwd) || (/\s/.test(a) && /tools\/guard/.test(a)));
  if (program === "awk" || program === "gawk") {
    // In place, or a program that redirects into a guard file (`print "x" > "tools/guard/engine.ts"`).
    if (inv.args.some((a) => /^(-i|--inplace|inplace)$|^-i/.test(a))) return inv.args.some((a) => ctl.namesGuardCode(a, cwd));
    return inv.args.some((a) => /\s/.test(a) && />/.test(a) && /tools\/guard/.test(a));
  }
  const secondOut = WRITES_SECOND_OPERAND[program];
  if (secondOut !== undefined) {
    return operandsAfterFirst(inv.args, secondOut).some((a) => ctl.namesGuardCode(a, cwd));
  }
  if (program === "tar") return tarWrites(inv.args).some((a) => ctl.namesGuardCode(a, cwd));
  if (COPIERS.has(program)) return destinations(program, inv.args).some((a) => ctl.namesGuardCode(a, cwd));
  if (program === "find") return findWritesGuardCode(inv.args, cwd);
  return FILE_WRITERS.has(program) && inv.args.some((a) => ctl.namesGuardCode(a, cwd));
}

const FIND_DELETES = /^-(delete|fprint0?|fprintf|fls)$/;
// A name that points at guard code: a find rooted above the guard, restricted to one, still reaches it.
const GUARDISH = /guard|adapter-|engine\.|grants\.|heredoc\.|observe\.|parse\.|policy|replay-corpus|rule\.|rules-tiers|scope\.|tier|unlisted\.|command-descriptors/;

/** True when a `find` deletes or runs a writer (`-exec rm`) and reaches guard code: a start path names it, or a start path above
 *  it (`.`, `..`, `tools`, an absolute root) is narrowed by a name that points at it. A read-only `-exec` is not a write. */
function findWritesGuardCode(args: readonly string[], cwd: string | null): boolean {
  const at = args.findIndex((a) => /^-(exec|execdir|ok|okdir)$/.test(a));
  const execWrites = at !== -1 && WRAPPED.has(args[at + 1] ?? "");
  if (!args.some((a) => FIND_DELETES.test(a)) && !execWrites) return false;
  const paths: string[] = [];
  for (const a of args) {
    if (a.startsWith("-") || a === "(" || a === "!") break;
    paths.push(a);
  }
  if (paths.some((a) => ctl.namesGuardCode(a, cwd))) return true;
  const above = paths.some((a) => /^(\.|\.\.|\/|~)$/.test(a) || /(^|\/)tools\/?$/.test(a) || (/^(\/|~\/)[^*?[]*$/.test(a) && !a.startsWith("/tmp")));
  return above && args.some((a) => !paths.includes(a) && !a.startsWith("-") && GUARDISH.test(a));
}

// Programs that run the command they are given as an argument: it is judged as if it stood alone, in the directory they set.
const WRAPPERS: ReadonlySet<string> = new Set(["xargs", "env", "nice", "nohup", "time", "timeout", "stdbuf", "command", "exec", "sudo", "setsid", "ionice", "flock", "busybox"]);
const WRAPPED: ReadonlySet<string> = new Set([...FILE_WRITERS, ...COPIERS, ...Object.keys(WRITES_SECOND_OPERAND), ...unlisted.REMOVERS, "sed", "perl", "sort", "awk", "gawk", "find"]);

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
];
const GLOB_DENY = "A pattern in this command could expand to a tool the guard refuses; name the files in full instead of a pattern. ";
const TOOL_EXT = /\.(ts|js|mjs|cjs|sh)$/;

/** The refusal for a glob that could expand to a user-only tool: as the program word, as a word of a string runner
 *  (`script -qc "./tools/devenv-guard-c* --disable"`), as a word of an interpreter, runner or copier, or as a word of another
 *  program that is not a reader. A pattern run directly needs one literal character to be meant; one a program merely carries needs
 *  three, or eight when it names no `tools` directory, so a loose pattern (`guard*` in a build command) is not a call. Only the
 *  part before a script extension counts: `*.ts` names no tool. A program path with a pattern only in a directory name still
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
      if (inv.program === null && word === inv.programPath) for (const t of GLOB_TOOL_NAMES) if (t.names(base)) return t.reason;
      continue;
    }
    const literal = base.replace(TOOL_EXT, "").replace(/[*[\]]/g, "").length;
    const dir = word.slice(0, Math.max(0, word.lastIndexOf("/")));
    const inTools = /(^|\/)tools(\/ts)?$/.test(dir);
    if (literal < (inTools ? Math.min(need, 2) : need)) continue;
    const re = globRegExp(base);
    if (re === null) continue;
    for (const t of GLOB_TOOL_NAMES) if ([t.name, ...["ts", "js", "mjs", "cjs", "sh"].map((e) => `${t.name}.${e}`)].some((n) => re.test(n))) return need === 1 ? t.reason : GLOB_DENY + t.reason;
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
    const lines = [ctx.policy.unlisted.denyText.split("{program}").join(inv.program), NO_CIRCUMVENTION, grantLine(inv.program)];
    if (setting.problem !== null) lines.push(`The unlisted-command setting is invalid (${setting.problem}), so it is treated as deny. Tell the user to repair it: run devenv-guard-unlisted allow or devenv-guard-unlisted deny from their own terminal.`);
    return { reason: lines.join(" ") };
  }
  return null;
}

export function evaluate(invocations: readonly Invocation[], ctx: RuleContext): RuleVerdict | null {
  const all = [...invocations, ...wrappedInvocations(invocations)];
  if (all.some(runsGrantTool)) return { reason: GRANT_TOOL_DENY };
  if (all.some(writesGrantFile)) return { reason: GRANT_FILE_DENY };
  if (all.some(changesUnlistedSetting)) return { reason: UNLISTED_TOOL_DENY };
  if (all.some(runsCtlTool)) return { reason: CTL_TOOL_DENY };
  if (all.some(writesOptOutFile)) return { reason: OPT_OUT_FILE_DENY };
  if (all.some(runsGuardStep)) return { reason: GUARD_STEP_DENY };
  if (all.some(writesGuardCode)) return { reason: GUARD_CODE_DENY };
  for (const tool of GUARDED_TOOLS) if (feedsInterpreter(invocations, tool)) return { reason: tool.reason };
  if (all.some(disturbsGuardState)) return { reason: GUARD_STATE_DENY };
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
      return { reason: lines.join(" ") };
    }
  }
  return judgeUnlisted(invocations, ctx);
}
