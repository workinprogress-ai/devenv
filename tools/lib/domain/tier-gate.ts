// tier-gate.ts — the danger-gate domain module for devenv-operate's
// execution-plan lane: classification of planned actions against the
// five-word caution vocabulary (the oracle's tiers), and the re-gate
// delta when the plan mutates mid-run.
//
// One danger vocabulary, no second definition: "dangerous" here is
// exactly the oracle's destructive / restricted / prohibited tiers —
// this module imports resolveTier and derives; it never re-classifies.
// read-only and mutating are benign at the plan gate (the mutation
// matrix still governs them at execution per env class).
//
// Unknown commands are a stop, never a default: classifyActions returns
// an explicit unknown result the caller must surface (the census-gap
// lane) — the gate never guesses a tier.
//
// Action-key contract (re-gate correctness): a key is the command plus
// normalized args — a gated command whose args change is a NEW action
// and re-gates (conservative; ambiguity talks up, never down — the
// matrix's rule). Reordering and detail edits do not re-gate; removed
// actions never revoke approvals (approvals are per-action, not a plan
// seal).

import { resolveTier } from "./command-descriptors.ts";
import type { TierResolution } from "./repo-manifests.ts";

/** A planned action: the concrete command the run intends to execute. */
export interface PlannedAction {
  /** The command name as the oracle sees it (the executable's name). */
  command: string;
  /** Invocation arguments, if known; empty when the step is not yet concrete. */
  args: readonly string[];
}

/** Which side of the gate an action's resolution lands on. */
export type GateDisposition = "gated" | "benign" | "unknown";

export interface GateResolution {
  /** The action this resolution describes (command + normalized args). */
  action: PlannedAction;
  /** The stable identity of this action: command + normalized args. */
  key: string;
  /** Gate membership: dangerous tiers are gated; read-only/mutating are benign. */
  disposition: GateDisposition;
  /** The full oracle resolution — null exactly when disposition is "unknown". */
  resolution: TierResolution | null;
}

/** DANGEROUS_TIERS: the one definition, derived from the vocabulary. */
export const DANGEROUS_TIERS: readonly string[] = [
  "destructive",
  "restricted",
  "prohibited",
];

/**
 * Normalize an action to its stable key: command + args joined by single
 * spaces — ONE canonical form, the same string the CLI prints and the
 * ledger's approved field records (the round trip: check output →
 * ledger → delta must match byte-for-byte). Args containing the join
 * hazard (a leading/trailing space collapsing, or a tab that would
 * render invisibly) are rejected by the reader, never silently re-keyed.
 */
export function actionKey(action: PlannedAction): string {
  return [action.command, ...action.args].join(" ");
}

/** Normalize a raw command+args pair into a PlannedAction (defensive copy). */
export function normalizeAction(command: string, args: readonly string[]): PlannedAction {
  return { command, args: [...args] };
}

/**
 * Classify a set of planned actions against the tier oracle. Every action
 * gets a resolution entry; unknown commands surface as disposition
 * "unknown" with a null resolution (the stop signal — the census-gap
 * lane, never a default tier). The caller reads the full resolution so
 * license (restricted), route (prohibited), and egress stay visible to
 * the judgment layer.
 */
export function classifyActions(
  actions: readonly PlannedAction[],
  reposRootDir?: string,
): GateResolution[] {
  return actions.map((action) => {
    const resolution = resolveTier(action.command, action.args, reposRootDir);
    if (resolution === null) {
      return {
        action: normalizeAction(action.command, action.args),
        key: actionKey(action),
        disposition: "unknown",
        resolution: null,
      };
    }
    const disposition: GateDisposition = DANGEROUS_TIERS.includes(resolution.tier)
      ? "gated"
      : "benign";
    return {
      action: normalizeAction(action.command, action.args),
      key: actionKey(action),
      disposition,
      resolution,
    };
  });
}

/** The gated subset of a classification (the approval-presentation input). */
export function gatedActions(resolutions: readonly GateResolution[]): GateResolution[] {
  return resolutions.filter((r) => r.disposition === "gated");
}

/** True when any resolution is unknown — the stop signal. */
export function hasUnknowns(resolutions: readonly GateResolution[]): boolean {
  return resolutions.some((r) => r.disposition === "unknown");
}

/**
 * The re-gate delta: newly gated actions (per the key contract) that the
 * approved set does not already cover. An approved key set recorded at
 * approval time (from classifyActions output — the keys of the approved
 * gated actions) is compared against the proposed plan's gated actions.
 *
 * Semantics:
 * - Benign additions and reordering never appear (they classify benign).
 * - A gated command whose args changed carries a different key → re-gates.
 * - Removed actions never appear here and never revoke approvals.
 * - Unknown actions never appear in the delta (they are the stop signal,
 *   surfaced by hasUnknowns, not an approval question).
 */
export function reGateDelta(
  approvedKeys: readonly string[],
  proposedActions: readonly PlannedAction[],
  reposRootDir?: string,
): GateResolution[] {
  const approved = new Set(approvedKeys);
  return gatedActions(classifyActions(proposedActions, reposRootDir)).filter(
    (r) => !approved.has(r.key),
  );
}
