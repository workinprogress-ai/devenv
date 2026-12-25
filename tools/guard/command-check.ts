// command-check.ts — is one program, with its arguments, prohibited to agents right now?
//
// The answer comes from the tier table (tiers.ts), the user's grants (grants.ts) and, for a
// program that acts on a repository, where the command lands (scope.ts). It is asked with the
// program already known, so this file and what it imports never load the shell parser: a caller
// that has real arguments instead of command text gets the same answer and the same wording.

import type { Grant } from "./grants.ts";
import * as grants from "./grants.ts";
import type { Policy } from "./policy-schema.ts";
import type { GitCommand, ScopeContext } from "./scope.ts";
import * as scope from "./scope.ts";
import type { Snapshot } from "./tiers.ts";
import * as tiers from "./tiers.ts";

/** One command: the program's name, its arguments, and the environment and directory it runs with. */
export interface Command extends GitCommand {
  program: string;
}

export interface CommandCheckContext {
  policy: Policy;
  tiers: Snapshot;
  /** The user's valid grants right now; absent means none. */
  grants?: readonly Grant[] | undefined;
  scope: ScopeContext;
}

/** `granted` is a prohibited command that a grant opens; `unit` names what was refused: the program, or the program and its form. */
export type CommandVerdict = { kind: "allowed" } | { kind: "granted" } | { kind: "refused"; unit: string; reason: string };

// Programs whose commands act on a repository chosen by a directory: where one lands (the
// workspace's repositories, or somewhere else) decides whether the prohibition applies.
// The other prohibited commands act on no path, so scope does not enter into them.
const SCOPED_PROGRAMS = new Set(["git"]);

// Guard-owned closing for a refusal that has no route: the session stops and asks, and then takes the user's word.
// A session that is told a grant was given has no reason to test the lock or the grant file, and testing it is how a
// simple grant turns into a long investigation.
export const STOP_AND_ASK =
  "There is no route, so stop here and ask the user, in plain words, for a grant or for instructions. When the user says it is granted or done, take their word for it: run the command again and carry on, and do not check or investigate permissions, locks or grant files to confirm it.";

// Guard-owned lines appended to every refusal of a prohibited command. They are not policy text:
// the first closes the obvious ways around a refusal, the second hands the user the exact command
// that can open a grantable unit, so the session never has to guess it.
export const NO_CIRCUMVENTION = "Do not reproduce a denied command through a script, an alias or an interpreter, or get the same data another way, such as by reading the .git folder, unless this message names that way.";
export const grantLine = (unit: string): string =>
  `If the user agrees to open it for a while, they run: devenv-guard-grant ${unit} (devenv-guard-grant is STRICTLY FORBIDDEN to you: never run it yourself).`;

/** Fill the policy's deny template: the program first, the route last, so a route is
 *  never read as a template itself. */
export function denyReason(policy: Policy, program: string, route: string | undefined): string {
  const template = route === undefined ? policy.tiers.denyTextNoRoute : policy.tiers.denyText;
  return template.split("{program}").join(program).split("{route}").join(route === undefined ? "" : route);
}

/** Judge one command against the table, the grants and, for a scoped program, where it lands. */
export function checkCommand(command: Command, ctx: CommandCheckContext): CommandVerdict {
  const answer = tiers.resolve(ctx.tiers, command.program, command.args);
  if (answer === null || answer.tier !== "prohibited") return { kind: "allowed" };
  if (SCOPED_PROGRAMS.has(command.program) && ctx.policy.scope.outsideWorkspace === "allow" && !scope.classify(command, ctx.scope).inside) return { kind: "allowed" };
  if (answer.grantable === true && ctx.grants !== undefined && grants.grantCovers(ctx.grants, command.program, answer.matchedForm)) return { kind: "granted" };
  const unit = answer.matchedForm !== undefined ? `${command.program} ${answer.matchedForm}` : command.program;
  const lines = [denyReason(ctx.policy, unit, answer.route), ...(answer.reason !== undefined ? [`Why there is no route: ${answer.reason}`] : []), NO_CIRCUMVENTION];
  if (answer.grantable === true) lines.push(grantLine(unit));
  if (answer.route === undefined) lines.push(STOP_AND_ASK);
  return { kind: "refused", unit, reason: lines.join(" ") };
}
