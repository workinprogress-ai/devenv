// heredoc.ts — the command guard's heredoc rule: what reads a heredoc, and whether the
// guard can see what it will run.
//
// A heredoc hands a body of text to the command that reads it, so the question is what
// that command does with it, and the consumer decides:
//
//   data         the body is text for a program that only handles text (cat, tee, sed,
//                grep, jq ...). Nothing in it runs.
//   shell        the body is a script for a shell. The parser already reads it as commands
//                (a `bash <<EOF` body is judged like any other command), so it is not hidden.
//   interpreter  the body is a program in another language (python, node, ruby ...). The
//                guard cannot read it, so a command that matters can be inside it unseen.
//   other        a program the policy lists in neither group (psql, kubectl apply -f -,
//                ssh). What it does with the body is unknown.
//
// The policy's heredoc section sets the stance toward the two that are hidden. `observe`
// (the default) allows them and records an observation, so the people who own the guard can
// measure how much real work depends on them before deciding anything stricter. `deny`
// refuses an interpreter heredoc, with instruction-style text; it never refuses a shell or a
// data heredoc, and `other` is only ever observed. The observation carries the kind and the
// program; the observe log (observe.ts) redacts the command before it is written.

import { SHELLS, type Invocation } from "./parse.ts";
import type { Policy } from "./policy-schema.ts";
import type { RuleContext, RuleVerdict } from "./rule.ts";

export type HeredocKind = "data" | "shell" | "interpreter" | "other";

export const name = "heredoc";

// `python3.12`, `node22` and `python3` are one family: compare names without a version suffix.
const family = (name: string): string => name.replace(/\d+(?:\.\d+)*$/, "");

/** What reads this heredoc: "data" | "shell" | "interpreter" | "other". */
export function consumerKind(program: string, policy: Policy["heredoc"]): HeredocKind {
  if (SHELLS.has(program)) return "shell";
  if (policy.dataConsumers.includes(program)) return "data";
  const f = family(program);
  if (policy.interpreters.some((i) => family(i) === f)) return "interpreter";
  return "other";
}

/** The heredoc an invocation reads, classified; null when it reads none or its program is unknown. */
export function classify(inv: Invocation, policy: Policy["heredoc"]): { kind: HeredocKind; program: string } | null {
  if (inv.heredoc === null || inv.heredoc === undefined || inv.program === null) return null;
  return { kind: consumerKind(inv.program, policy), program: inv.program };
}

export function evaluate(invocations: readonly Invocation[], ctx: RuleContext): RuleVerdict | null {
  const policy = ctx.policy.heredoc;
  for (const inv of invocations) {
    const c = classify(inv, policy);
    if (c === null || c.kind === "data" || c.kind === "shell") continue;
    if (policy.mode === "deny" && c.kind === "interpreter") {
      return { reason: policy.denyText.split("{program}").join(c.program) };
    }
    ctx.observed.push({ kind: `heredoc-${c.kind}`, program: c.program, command: ctx.command });
  }
  return null;
}
