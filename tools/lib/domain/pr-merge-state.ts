// pr-merge-state.ts — may this pull request be merged now, and if not, why?
// A repo may have no protection that enforces any of this, so the rules stand
// here, for both providers.

export interface PrCheck {
  name: string;
  state: "passed" | "failed" | "running";
  url: string;
}

export interface MergeFacts {
  /** OPEN, CLOSED or MERGED. */
  state: string;
  isDraft: boolean;
  baseRefName: string;
  /** MERGEABLE, CONFLICTING or UNKNOWN. */
  mergeable: string;
  mergeStateStatus: string;
  /** Who asked for changes and has not taken that back. */
  changesRequestedBy: { login: string }[];
  checks: PrCheck[];
}

export interface MergeState {
  /** wait: only something that is still running stands in the way. */
  state: "ready" | "wait" | "hold";
  reasons: string[];
}

export function mergeState(pr: MergeFacts): MergeState {
  if (pr.state !== "OPEN") return { state: "hold", reasons: [pr.state === "MERGED" ? "it is merged already" : "it is closed"] };
  const named = (state: PrCheck["state"]): string => pr.checks.filter((c) => c.state === state).map((c) => c.name).join(", ");
  const failed = named("failed");
  const running = named("running");
  const holds = [
    pr.isDraft ? "it is a draft" : "",
    pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY" ? `it has conflicts with ${pr.baseRefName}` : "",
    pr.changesRequestedBy.length > 0 ? `changes are requested by ${pr.changesRequestedBy.map((r) => r.login).join(", ")}` : "",
    failed === "" ? "" : `checks failed: ${failed}`,
    pr.mergeStateStatus === "BEHIND" ? `its branch has to be brought up to date with ${pr.baseRefName} first` : "",
    // A required check that still runs blocks as well, so this says something only when nothing runs.
    pr.mergeStateStatus === "BLOCKED" && running === "" ? "the rules of the repo block it; a review or a required check is missing" : "",
  ].filter((r) => r !== "");
  if (holds.length > 0) return { state: "hold", reasons: holds };
  const waits = [
    running === "" ? "" : `checks are still running: ${running}`,
    pr.mergeable === "UNKNOWN" ? "the host has not worked out yet whether it can be merged" : "",
  ].filter((r) => r !== "");
  return waits.length > 0 ? { state: "wait", reasons: waits } : { state: "ready", reasons: [] };
}
