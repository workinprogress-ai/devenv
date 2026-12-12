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
// The user's own control tools are the commands named here: guard-grant, guard-unlisted and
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
// (`cat tools/ts/guard-grant.ts`, `rg ... guard-grant.ts`) is not a way to run it. Anything else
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
  "grep", "egrep", "fgrep", "rg", "ag", "fd", "echo", "printf", "git", "eslint", "prettier", "tsc",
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

const GRANT_TOOL_DENY =
  "guard-grant opens a command the guard refuses, so it is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never run it, copy it, reproduce what it does or have another program run it. There is no sanctioned substitute: ask the user to run it.";

const GRANT_FILE_DENY =
  "The guard's grant file is written only by guard-grant, which is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never write, create, copy, move or remove that file. There is no sanctioned substitute: ask the user to run the tool.";

/** True when the invocation writes the grants file: a redirection onto it, or a word of a program that is not a reader. */
function writesGrantFile(inv: Invocation): boolean {
  if (inv.redirects.some((r) => grants.mentionsGrantFile(r))) return true;
  return !isReading(inv) && inv.args.some((a) => grants.namesGrantFile(a) || grants.mentionsGrantFile(a));
}

// Programs that take a whole command as one string argument and run it, some of them on a
// terminal of their own (`script -qc "guard-grant x" /dev/null` would give the tool a terminal).
// The words inside their arguments are read as words.
const STRING_RUNNERS = new Set(["script", "watch", "su", "tmux", "screen", "expect", "flock", "unbuffer"]);

/** True when the invocation runs the grant tool: it is the program, or it is a word of a program that is not a reader. */
function runsGrantTool(inv: Invocation): boolean {
  if (inv.program !== null && grants.namesGrantTool(inv.program)) return true;
  if (inv.program !== null && STRING_RUNNERS.has(inv.program) && inv.args.some((a) => a.split(/\s+/).some(grants.namesGrantTool))) return true;
  return !isReading(inv) && inv.args.some((a) => grants.namesGrantTool(a) || (!carriesText(inv) && grants.mentionsGrantTool(a)));
}

/** True for the issue and pull-request wrappers: their arguments are text they post (a title, a body, a comment), never a
 *  command they run, so a guard tool named inside that text is a mention and not a call. */
function carriesText(inv: Invocation): boolean {
  return inv.program !== null && /^(issue|pr)-[a-z-]+$/.test(inv.program);
}

const UNLISTED_TOOL_DENY =
  "guard-unlisted changes what the guard does with programs no descriptor describes, so it is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never run it, copy it, reproduce what it does or write its setting file. There is no sanctioned substitute: ask the user to run it.";

const CTL_TOOL_DENY =
  "devenv-guard-ctl turns the command guard on or off, and switching the guard off removes every other protection, so it is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal, and that includes its status report. Never run it, copy it, reproduce what it does or have another program run it. It is the user's emergency switch alone; there is no sanctioned substitute.";

const OPT_OUT_FILE_DENY =
  "The guard's opt-out file switches the command guard off, and only devenv-guard-ctl, which is STRICTLY FORBIDDEN to agents and which only the user runs from their own terminal, may change it. Never create, write, copy, move or remove that file. It is the user's emergency switch alone; there is no sanctioned substitute.";

/** True when the invocation runs the setting tool or writes its file: it is the program, a redirection onto it, or a
 *  word of a program that is not a reader. The tool and the file share one name, so one check covers both. */
function changesUnlistedSetting(inv: Invocation): boolean {
  if (inv.program !== null && unlisted.namesUnlistedTool(inv.program)) return true;
  if (inv.program !== null && STRING_RUNNERS.has(inv.program) && inv.args.some((a) => a.split(/\s+/).some(unlisted.namesUnlistedTool))) return true;
  if (inv.redirects.some((r) => unlisted.mentionsUnlistedTool(r) || unlisted.namesUnlistedTool(r))) return true;
  return !isReading(inv) && inv.args.some((a) => unlisted.namesUnlistedTool(a) || (!carriesText(inv) && unlisted.mentionsUnlistedTool(a)));
}

/** True when the invocation runs the control tool: it is the program, or it is a word of a program that is not a reader. */
function runsCtlTool(inv: Invocation): boolean {
  if (inv.program !== null && ctl.namesCtlTool(inv.program)) return true;
  if (inv.program !== null && STRING_RUNNERS.has(inv.program) && inv.args.some((a) => a.split(/\s+/).some(ctl.namesCtlTool))) return true;
  if (inv.redirects.some((r) => ctl.mentionsCtlTool(r) || ctl.namesCtlTool(r))) return true;
  return !isReading(inv) && inv.args.some((a) => ctl.namesCtlTool(a) || (!carriesText(inv) && ctl.mentionsCtlTool(a)));
}

/** True when the invocation writes the opt-out file: a redirection onto it, or a word of a program that is not a reader. */
function writesOptOutFile(inv: Invocation): boolean {
  if (inv.redirects.some((r) => ctl.mentionsOptOutFile(r) || ctl.namesOptOutFile(r))) return true;
  return !isReading(inv) && inv.args.some((a) => ctl.namesOptOutFile(a) || (!carriesText(inv) && ctl.mentionsOptOutFile(a)));
}

const GUARD_STATE_DENY =
  "The guard's own state (the grant file, the unlisted-command setting and the opt-out file) is changed only by the tools made for it, which are STRICTLY FORBIDDEN to agents: only the user runs them, from their own terminal. Never remove, move, replace, create or glob that state. There is no sanctioned substitute; if you need a refused command opened, ask the user to run the tool guard-grant for it.";

/** True when the invocation reaches the guard's state by a glob, or removes or moves the directory that holds it. */
function disturbsGuardState(inv: Invocation): boolean {
  if (inv.redirects.some((r) => !INPUT_REDIRECT.test(r) && unlisted.globsGuardStateFile(r))) return true;
  if (!isReading(inv) && inv.args.some(unlisted.globsGuardStateFile)) return true;
  return inv.program !== null && unlisted.REMOVERS.has(inv.program) && inv.args.some(unlisted.namesGuardStateDirectory);
}

interface GuardedTool {
  names: (word: string) => boolean;
  mentions: (text: string) => boolean;
  reason: string;
}
const GUARDED_TOOLS: readonly GuardedTool[] = [
  { names: grants.namesGrantTool, mentions: grants.mentionsGrantTool, reason: GRANT_TOOL_DENY },
  { names: unlisted.namesUnlistedTool, mentions: unlisted.mentionsUnlistedTool, reason: UNLISTED_TOOL_DENY },
  { names: ctl.namesCtlTool, mentions: ctl.mentionsCtlTool, reason: CTL_TOOL_DENY },
];

const INPUT_REDIRECT = /^\d*<(?!<)/;

/** True when an interpreter that reads its program from standard input is given a user-only tool: by a redirect
 *  (`node < tools/ts/guard-grant.ts`) or by another word of the same command (`cat tools/ts/guard-grant.ts | node`). */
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
  `If the user agrees to open it for a while, they run: guard-grant ${unit} (guard-grant is STRICTLY FORBIDDEN to you: never run it yourself).`;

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
    if (setting.problem !== null) lines.push(`The unlisted-command setting is invalid (${setting.problem}), so it is treated as deny. Tell the user to repair it: run guard-unlisted allow or guard-unlisted deny from their own terminal.`);
    return { reason: lines.join(" ") };
  }
  return null;
}

export function evaluate(invocations: readonly Invocation[], ctx: RuleContext): RuleVerdict | null {
  if (invocations.some(runsGrantTool)) return { reason: GRANT_TOOL_DENY };
  if (invocations.some(writesGrantFile)) return { reason: GRANT_FILE_DENY };
  if (invocations.some(changesUnlistedSetting)) return { reason: UNLISTED_TOOL_DENY };
  if (invocations.some(runsCtlTool)) return { reason: CTL_TOOL_DENY };
  if (invocations.some(writesOptOutFile)) return { reason: OPT_OUT_FILE_DENY };
  for (const tool of GUARDED_TOOLS) if (feedsInterpreter(invocations, tool)) return { reason: tool.reason };
  if (invocations.some(disturbsGuardState)) return { reason: GUARD_STATE_DENY };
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
      const lines = [denyReason(ctx.policy, unit, answer.route), NO_CIRCUMVENTION];
      if (answer.grantable === true) lines.push(grantLine(unit));
      return { reason: lines.join(" ") };
    }
  }
  return judgeUnlisted(invocations, ctx);
}
