// rules-tiers.cjs — the command guard's tier rule.
//
// A command's tier comes from the generated snapshot of the command descriptors
// (tiers.cjs); the guard keeps no list of commands of its own. One tier is refused:
//
//   prohibited   the command is not available to agents at all. The deny text names the
//                program and the descriptor's sanctioned route, so the session is told
//                what to do instead of only what it may not do. A git command that acts
//                only on a repository outside the workspace is not the workspace's concern
//                (scope.cjs; the policy's scope section decides what that means).
//
// Every other tier, and every command no descriptor declares, is allowed here: a hook
// cannot tell which skill is running, so the license of a restricted command stays the
// skill's own check, and the host's approval step stays the gate for mutating and
// destructive ones. The rule judges what the parser resolved; it cannot see a program
// built at run time. The deny text never repeats the arguments.
//
// CommonJS with no dependencies.
"use strict";

const tiers = require("./tiers.cjs");
const scope = require("./scope.cjs");

const NAME = "tiers";

// Programs whose commands act on a repository chosen by a directory: where one lands (the
// workspace's repositories, or somewhere else) decides whether the prohibition applies.
// The other prohibited commands act on no path, so scope does not enter into them.
const SCOPED_PROGRAMS = new Set(["git"]);

/** Fill the policy's deny template: the program first, the route last, so a route is
 *  never read as a template itself. */
function denyReason(policy, program, route) {
  const template = route === undefined ? policy.tiers.denyTextNoRoute : policy.tiers.denyText;
  return template.split("{program}").join(program).split("{route}").join(route === undefined ? "" : route);
}

function evaluate(invocations, ctx) {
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

module.exports = { name: NAME, evaluate, denyReason };
