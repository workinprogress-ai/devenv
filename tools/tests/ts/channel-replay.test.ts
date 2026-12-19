// The promotion plan model: which refs a plan would update and the text shown
// before anything is pushed.
import { describe, expect, it } from "vitest";
import { refUpdates, renderPlan, type PromotionPlan } from "../../lib/domain/channel-replay.ts";

const sha = (c: string): string => c.repeat(40);
const short = (c: string): string => c.repeat(12);

const plan = (over: Partial<PromotionPlan> = {}): PromotionPlan => ({
  mode: "reconcile",
  source: "canary",
  destination: "beta",
  sourceBranch: "channels/canary",
  destinationBranch: "channels/beta",
  sourceTip: sha("a"),
  destinationTip: sha("b"),
  commits: [{ sha: sha("c"), subject: "feat: one" }, { sha: sha("d"), subject: "feat: two" }],
  dropped: [{ sha: sha("e"), subject: "fix: shared", reason: "same-patch" }],
  trial: { ok: true, tip: sha("f"), emptied: [] },
  ...over,
});

describe("renderPlan", () => {
  it("lays out a clean reconcile", () => {
    expect(renderPlan(plan())).toEqual([
      "Planned promotion: beta <- canary (reconcile)",
      `  Drop (already on beta):   ${short("e")} fix: shared   [same patch]`,
      `  Replay onto beta:         ${short("c")} feat: one`,
      `                            ${short("d")} feat: two`,
      `  Refs: channels/canary rewritten ${short("a")} -> ${short("f")}; channels/beta fast-forwards to ${short("f")}`,
      "  Trial replay: applies cleanly",
      "Push with: devenv-channel-promote canary beta --push",
    ]);
  });

  it("lists the destination commits the source receives", () => {
    const lines = renderPlan(plan({ received: [{ sha: sha("9"), subject: 'Revert "fix: y"' }] }));
    expect(lines).toContain(`  canary receives:          ${short("9")} Revert "fix: y"`);
  });

  it("lays out a pick onto master: only the destination moves, with the release notice", () => {
    const lines = renderPlan(
      plan({ mode: "pick", destination: "master", destinationBranch: "master", dropped: [], commits: [{ sha: sha("c"), subject: "fix: hotfix" }] }),
    );
    expect(lines).toEqual([
      "Planned promotion: master <- canary (pick)",
      `  Pick onto master:         ${short("c")} fix: hotfix`,
      `  Refs: master fast-forwards to ${short("f")}`,
      "  Trial replay: applies cleanly",
      "  Note: pushing to master publishes a release",
      `Push with: devenv-channel-promote canary master --pick ${short("c")} --push`,
    ]);
  });

  it("offers no push command for a pick whose commits add nothing", () => {
    const lines = renderPlan(plan({ mode: "pick", commits: [], dropped: [] }));
    expect(lines.some((l) => l.startsWith("Push with:"))).toBe(false);
  });

  it("a conflicting trial names the commit and offers no refs or push command", () => {
    const lines = renderPlan(plan({ trial: { ok: false, conflictSha: sha("d") } }));
    expect(lines.at(-1)).toBe(`  Trial replay: conflicts at ${short("d")}`);
    expect(lines.some((l) => l.startsWith("  Refs:") || l.startsWith("Push with:"))).toBe(false);
  });
});

describe("refUpdates", () => {
  it("rewrites the source and fast-forwards the destination on reconcile", () => {
    expect(refUpdates(plan())).toEqual([
      { branch: "channels/canary", oldTip: sha("a"), newTip: sha("f"), rewrite: true },
      { branch: "channels/beta", oldTip: sha("b"), newTip: sha("f"), rewrite: false },
    ]);
  });

  it("leaves out a ref that would not move (everything was already on the destination)", () => {
    expect(refUpdates(plan({ commits: [], trial: { ok: true, tip: sha("b"), emptied: [] } })).map((u) => u.branch)).toEqual(["channels/canary"]);
  });

  it("is empty when the replay conflicted", () => {
    expect(refUpdates(plan({ trial: { ok: false, conflictSha: sha("c") } }))).toEqual([]);
  });
});
