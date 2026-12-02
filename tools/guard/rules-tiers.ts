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
// Every other tier, and every command no descriptor declares, is allowed here: a hook
// cannot tell which skill is running, so the license of a restricted command stays the
// skill's own check, and the host's approval step stays the gate for mutating and
// destructive ones. The rule judges what the parser resolved; it cannot see a program
// built at run time. The deny text never repeats the arguments.

import type { Invocation } from "./parse.ts";
import type { Policy } from "./policy-schema.ts";
import type { RuleContext, RuleVerdict } from "./rule.ts";
import * as scope from "./scope.ts";
import * as tiers from "./tiers.ts";

export const name = "tiers";

// Programs whose commands act on a repository chosen by a directory: where one lands (the
// workspace's repositories, or somewhere else) decides whether the prohibition applies.
// The other prohibited commands act on no path, so scope does not enter into them.
const SCOPED_PROGRAMS = new Set(["git"]);

/** Fill the policy's deny template: the program first, the route last, so a route is
 *  never read as a template itself. */
export function denyReason(policy: Policy, program: string, route: string | undefined): string {
  const template = route === undefined ? policy.tiers.denyTextNoRoute : policy.tiers.denyText;
  return template.split("{program}").join(program).split("{route}").join(route === undefined ? "" : route);
}

export function evaluate(invocations: readonly Invocation[], ctx: RuleContext): RuleVerdict | null {
  for (const inv of invocations) {
    if (inv.program === null) continue;
    const answer = tiers.resolve(ctx.tiers, inv.program, inv.args);
    if (answer !== null && answer.tier === "prohibited") {
      if (SCOPED_PROGRAMS.has(inv.program) && ctx.policy.scope.outsideWorkspace === "allow" && !scope.classify(inv, ctx.scope).inside) continue;
      return { reason: denyReason(ctx.policy, inv.program, answer.route) };
    }
  }
  return null;
}
