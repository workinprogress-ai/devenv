// rule.ts — the types a rule module and the engine share.
//
// A rule module exports { name, evaluate(invocations, ctx) }; evaluate returns null to
// pass or { reason } to deny. Types only: nothing here exists at run time.

import type { Grant } from "./grants.ts";
import type { Invocation } from "./parse.ts";
import type { Policy } from "./policy-schema.ts";
import type { ScopeContext } from "./scope.ts";
import type { Snapshot } from "./tiers.ts";
import type { UnlistedSetting } from "./unlisted.ts";

/** What the guard let through without being able to judge it, appended to the observe log. */
export interface Observation {
  kind: string;
  program?: string;
  command?: string;
  /** A stand-in's observations only: the agent host the command came from, and whether the command was refused or only logged. */
  host?: string;
  mode?: "log" | "refuse";
}

/** What a rule gets to judge: the policy, the command text, and the list it appends observations to. */
export interface RuleContext {
  policy: Policy;
  command: string;
  tiers: Snapshot;
  /** The user's valid grants right now; absent means none. */
  grants?: readonly Grant[];
  scope: ScopeContext;
  /** The unlisted-command setting; absent means the rule does not look at unlisted programs. */
  unlisted?: UnlistedSetting;
  observed: Observation[];
}

export interface RuleVerdict {
  reason: string;
}

export interface RuleModule {
  name: string;
  evaluate(invocations: readonly Invocation[], ctx: RuleContext): RuleVerdict | null | undefined;
}
