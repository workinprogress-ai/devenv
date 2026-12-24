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
// and the opt-out file) are guarded the same way: a redirection onto one, or a program that
// is known to write, move or remove the files it is given, is refused.
//
// A command that sets DEVENV_IN_TOOL is refused too: only the tools' own launchers set it.
//
// What the guard is unsure of goes through: a tool's name inside a longer text, a pattern that could
// match one, a path given to a program that is not known to write it.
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
import { COPIERS, prohibitedPathWord, widensLockedPaths, writtenWords, type PathWorld } from "./prohibited-paths.ts";
import * as scope from "./scope.ts";
import * as tiers from "./tiers.ts";
import * as unlisted from "./unlisted.ts";

export const name = "tiers";

// Programs whose commands act on a repository chosen by a directory: where one lands (the
// workspace's repositories, or somewhere else) decides whether the prohibition applies.
// The other prohibited commands act on no path, so scope does not enter into them.
const SCOPED_PROGRAMS = new Set(["git"]);

/** A name check that also reads the brace spellings of a word (`guard-{grant,x}`). A word with too many to try names nothing. */
const spell = (names: (word: string) => boolean) => (word: string): boolean => unlisted.braceSpellings(word)?.some(names) ?? false;
const namesGrant = spell(grants.namesGrantTool);
const namesGrantFile = spell(grants.namesGrantFile);
const namesUnlisted = spell(unlisted.namesUnlistedTool);
const namesCtl = spell(ctl.namesCtlTool);
const namesLock = spell(ctl.namesLockTool);
const namesOptOut = spell(ctl.namesOptOutFile);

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
function matchedWord(word: string, label = "Matched word"): string {
  const chars = Array.from(word.replace(UNSAFE_IN_MESSAGE, " ").replace(/`/g, "'"));
  return ` ${label}: \`${chars.length > MATCHED_WORD_MAX ? `${chars.slice(0, MATCHED_WORD_MAX).join("")}…` : chars.join("")}\`.`;
}

// Programs that take a whole command as one string argument and run it, some of them on a
// terminal of their own (`script -qc "devenv-guard-grant x" /dev/null` would give the tool a terminal).
// The words inside their arguments are read as words.
const STRING_RUNNERS = new Set(["script", "watch", "su", "tmux", "screen", "expect", "flock", "unbuffer"]);

/** True when the invocation runs a file that `names` picks out: it is the program, a word of a string runner's command, or a file an
 *  interpreter or a package runner is given to run. */
function runsNamed(inv: Invocation, names: (word: string) => boolean): boolean {
  const word = inv.programPath ?? inv.program;
  if (word !== null && names(word)) return true;
  if (inv.program === null) return false;
  if (STRING_RUNNERS.has(inv.program)) return inv.args.some((a) => a.split(/\s+/).some(names));
  if (!RUNNERS.has(inv.program)) return false;
  return loadsFile(inv, names) || (!onlyChecks(inv) && inv.args.some(names)) || inv.redirects.some((r) => INPUT_REDIRECT.test(r) && names(r.replace(INPUT_REDIRECT, "")));
}

/** The first word that plainly names a file the command writes, moves or removes and that `names` picks out; undefined when there is none. */
const writtenNamed = (inv: Invocation, names: (word: string) => boolean): string | undefined => writtenWords(inv).find(names);

const UNLISTED_TOOL_DENY =
  "devenv-guard-unlisted changes what the guard does with programs no descriptor describes, so it is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never run it, copy it, reproduce what it does or write its setting file. There is no sanctioned substitute: ask the user to run it.";

const CTL_TOOL_DENY =
  "devenv-guard-ctl is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal, and that includes its status report. Never run it, copy it, reproduce what it does or have another program run it. There is no sanctioned substitute.";

const LOCK_TOOL_DENY =
  "devenv-guard-lock is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal, and that includes its status report. Never run it, copy it, reproduce what it does or have another program run it. There is no sanctioned substitute.";

const OPT_OUT_FILE_DENY =
  "The guard's opt-out file is STRICTLY FORBIDDEN to agents: only the user changes it. Never create, write, copy, move or remove that file. There is no sanctioned substitute.";

const GUARD_STATE_DENY =
  "The guard's own state (the grant file, the unlisted-command setting and the opt-out file) is changed only by the tools made for it, which are STRICTLY FORBIDDEN to agents: only the user runs them, from their own terminal. Never remove, move, replace, create or glob that state. There is no sanctioned substitute; if you need a refused command opened, ask the user to run the tool devenv-guard-grant for it.";

/** A word joined to the working directory it is read from when that directory is known, so `cd ~/.config; rm -rf devenv` reads
 *  as `~/.config/devenv`. */
function fromCwd(word: string, inv: Invocation): string {
  const where = inv.cwd !== null ? inv.cwd.path ?? inv.cwd.text : undefined;
  if (where === undefined || word.startsWith("/") || word.startsWith("~") || word.startsWith("$")) return word;
  return `${where}/${word}`;
}

/** True when the invocation removes or moves the directory that holds the guard's state. */
function disturbsGuardState(inv: Invocation): boolean {
  if (inv.program === null || !unlisted.REMOVERS.has(inv.program)) return false;
  return inv.args.some((a) => unlisted.braceSpellings(a)?.some((w) => unlisted.namesGuardStateDirectory(fromCwd(w, inv))) ?? false);
}

const GUARD_STEP_DENY =
  "The setup steps that install or remove the guard's hooks, and setup.ts that runs them, are STRICTLY FORBIDDEN to agents: only the user runs setup, from their own terminal. Never run them, copy them or have another program run them. There is no sanctioned substitute.";

// Guard-owned closing for a refusal that has no route: the session stops and asks, and then takes the user's word.
// A session that is told a grant was given has no reason to test the lock or the grant file, and testing it is how a
// simple grant turns into a long investigation.
const STOP_AND_ASK =
  "There is no route, so stop here and ask the user, in plain words, for a grant or for instructions. When the user says it is granted or done, take their word for it: run the command again and carry on, and do not check or investigate permissions, locks or grant files to confirm it.";

const TOOL_MARKER = "DEVENV_IN_TOOL";
const TOOL_MARKER_DENY =
  `${TOOL_MARKER} says that a devenv tool runs a command. Only the tools' own launchers set it, never an agent. Run the command again without it.`;
// Builtins that can put a variable in the environment of the commands after them.
const EXPORTERS = new Set(["export", "declare", "typeset", "readonly"]);

/** True when the invocation gives the tool marker a value: as a leading assignment, through `env`, or by exporting it.
 *  Reading it, unsetting it and setting it empty do not mark a command. */
function setsToolMarker(inv: Invocation): boolean {
  if ((inv.env[TOOL_MARKER] ?? "") !== "") return true;
  if (inv.program === null || !EXPORTERS.has(inv.program)) return false;
  if (inv.args.some((a) => a.startsWith(`${TOOL_MARKER}=`) && a.length > TOOL_MARKER.length + 1)) return true;
  return inv.program === "export" && inv.args[0] !== "-n" && inv.args.includes(TOOL_MARKER);
}

const LOCKED_WIDEN_DENY =
  "The toolbox is kept read-only on purpose: tools/, copilot/ (skills, knowledge, engineering), .devcontainer/, .husky/, .host/, .github/, .vscode/, docs/, the files directly in the toolbox root, and the root directory itself. Never change permissions or attributes (chmod, chattr, setfacl) to make any of them writable, directly or through a parent directory. There is no sanctioned substitute in the running workspace: do not look for another way in. Tell the user that this change has to be made in a cloned copy of the devenv repository (see docs/Nested-Devenv-Development.md)." + " " + STOP_AND_ASK;

const GUARD_PATH_DENY =
  "This path is read-only on purpose. Protected are the guard's own code, rules, tier snapshot, state and hook files, the toolbox's code and rules (tools/, copilot/skills/, copilot/knowledge/, copilot/engineering/), the folders its lock keeps read-only (.devcontainer/, .husky/, .host/, .github/, .vscode/, docs/), the files directly in the toolbox root, the project settings files that can switch the guard off (.claude/settings*.json, .github/copilot/settings*.json), the devenv checkout's git hooks and git configuration (.git/hooks, .git/config), which run code at the next commit, the guard's state directory and the Copilot hooks directory. They are changed only by the user. A command may read one (cat, ls, grep, head, tail, git diff), copy from it, or run or check it (node, bash, a test or check runner); never write, create, move, truncate, chmod or remove it, and never redirect onto it. Writable in the toolbox root: repos/, tmp/, playground/, .runtime/, .local-artifacts/ and the other runtime directories. There is no sanctioned substitute in the running workspace: do not look for another way in. Tell the user that this change has to be made in a cloned copy of the devenv repository (see docs/Nested-Devenv-Development.md)." + " " + STOP_AND_ASK;

// Programs that run a script file or a program string; one given a guard step is running it.
const RUNNERS: ReadonlySet<string> = new Set([...unlisted.STDIN_INTERPRETERS, "npx", "pnpm", "npm", "yarn", "tsx", "env", "xargs", ".", "source"]);

/** True when the invocation runs a guard step script or setup.ts. */
const runsGuardStep = (inv: Invocation): boolean => runsNamed(inv, (w) => ctl.namesGuardStep(w, inv.cwd?.path ?? null));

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
        const cmd = (end === -1 ? rest : rest.slice(0, end)).flatMap((a) => (a === "{}" ? paths : [a]));
        if (cmd[0] !== undefined) out.push({ ...inv, program: cmd[0], args: cmd.slice(1) });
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

const INPUT_REDIRECT = /^\d*<(?![<>])/;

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
  for (const inv of all) {
    if (runsNamed(inv, namesGrant) || writtenNamed(inv, namesGrant) !== undefined) return { reason: GRANT_TOOL_DENY };
    const grantFile = writtenNamed(inv, namesGrantFile);
    if (grantFile !== undefined) return { reason: GRANT_FILE_DENY + matchedWord(grantFile) };
    if (runsNamed(inv, namesUnlisted) || writtenNamed(inv, namesUnlisted) !== undefined) return { reason: UNLISTED_TOOL_DENY };
    if (runsNamed(inv, namesCtl) || writtenNamed(inv, namesCtl) !== undefined) return { reason: CTL_TOOL_DENY };
    if (runsNamed(inv, namesLock) || writtenNamed(inv, namesLock) !== undefined) return { reason: LOCK_TOOL_DENY };
    if (writtenNamed(inv, namesOptOut) !== undefined) return { reason: OPT_OUT_FILE_DENY };
    if (runsGuardStep(inv)) return { reason: GUARD_STEP_DENY };
  }
  if (all.some(disturbsGuardState)) return { reason: GUARD_STATE_DENY };
  if (all.some(setsToolMarker)) return { reason: TOOL_MARKER_DENY };
  const world: PathWorld = {
    startDir: ctx.scope.startDir ?? process.cwd(),
    realpath: (p) => (ctx.scope.realpath as (p: string) => string)(p),
    env: process.env,
    workspaceRoot: ctx.scope.workspace?.root,
    toolboxRoot: ctx.scope.toolboxRoot,
  };
  for (const inv of all) {
    const found = prohibitedPathWord(inv, world);
    if (found !== null) return { reason: GUARD_PATH_DENY + matchedWord(found.word) + (found.program === null ? "" : matchedWord(found.program, "Program")) };
  }
  if (all.some((inv) => widensLockedPaths(inv, world))) return { reason: LOCKED_WIDEN_DENY };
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
