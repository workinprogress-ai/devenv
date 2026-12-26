// Tests for the tier-gate domain module (tier-gate.ts): disposition
// classification across the five-word vocabulary, the action-key
// contract (args changes re-gate, reordering does not), the unknown
// stop signal, and the re-gate delta semantics. Fixtures use the
// shipped declared commands (the same exemplars the command-descriptors
// suite asserts) plus a deliberately-undeclared name for the unknown
// contract.
import { describe, expect, it } from "vitest";
import {
  DANGEROUS_TIERS,
  actionKey,
  classifyActions,
  gatedActions,
  hasUnknowns,
  normalizeAction,
  reGateDelta,
  type PlannedAction,
} from "../../lib/domain/tier-gate.ts";

function a(command: string, ...args: string[]): PlannedAction {
  return normalizeAction(command, args);
}

describe("actionKey", () => {
  it("joins command and args into a stable identity (one canonical space-joined form)", () => {
    expect(actionKey(a("kube-pod-delete", "pod/api-1"))).toBe(
      "kube-pod-delete pod/api-1",
    );
  });

  it("distinguishes the same command with different args", () => {
    expect(actionKey(a("kube-pod-delete", "pod/api-1"))).not.toBe(
      actionKey(a("kube-pod-delete", "pod/api-2")),
    );
  });

  it("is order-sensitive in args (arg order is invocation shape)", () => {
    expect(actionKey(a("tool", "-n", "ns", "delete"))).not.toBe(
      actionKey(a("tool", "delete", "-n", "ns")),
    );
  });
});

describe("classifyActions — disposition across the vocabulary", () => {
  it("destructive, restricted, and prohibited are gated", () => {
    const resolutions = classifyActions([
      a("kube-pod-delete", "pod/api-1"),
      a("repo-commit"),
      a("setup"),
    ]);
    expect(resolutions.map((r) => r.disposition)).toEqual([
      "gated",
      "gated",
      "gated",
    ]);
  });

  it("read-only and mutating are benign", () => {
    const resolutions = classifyActions([
      a("kube-list-pods"),
      a("install-extras"),
    ]);
    expect(resolutions.map((r) => r.disposition)).toEqual(["benign", "benign"]);
  });

  it("the gate vocabulary is exactly destructive/restricted/prohibited", () => {
    expect([...DANGEROUS_TIERS]).toEqual(["destructive", "restricted", "prohibited"]);
  });

  it("carries the full oracle resolution — license and route stay visible", () => {
    const [restricted] = classifyActions([a("repo-commit")]);
    expect(restricted?.resolution?.tier).toBe("restricted");
    expect(restricted?.resolution?.license).toEqual(["devenv-commit", "devenv-open-pr", "devenv-delegate"]);

    const [prohibited] = classifyActions([a("git-wip")]);
    expect(prohibited?.resolution?.tier).toBe("prohibited");
    expect(prohibited?.resolution?.route).toBeUndefined();

    // Raw git is prohibited with no route: naming a tool in a deny sends the agent to run it.
    const [prohibitedGit] = classifyActions([a("git", "commit", "-m", "x")]);
    expect(prohibitedGit?.resolution?.tier).toBe("prohibited");
    expect(prohibitedGit?.resolution?.route).toBeUndefined();

    const [prohibitedRouted] = classifyActions([a("gh", "api", "repos/o/r")]);
    expect(prohibitedRouted?.resolution?.tier).toBe("prohibited");
    expect(prohibitedRouted?.resolution?.route).toContain("wrappers");
  });

  it("subcommand resolution flows through: read grammar demotes where declared", () => {
    const [view] = classifyActions([a("gh", "issue", "view", "42")]);
    expect(view?.disposition).toBe("benign");
    expect(view?.resolution?.tier).toBe("read-only");

    const [close] = classifyActions([a("gh", "issue", "close", "42")]);
    expect(close?.disposition).toBe("gated");
  });

  it("unknown commands are an explicit stop result, never a default tier", () => {
    const resolutions = classifyActions([
      a("definitely-not-a-command", "--flag"),
    ]);
    expect(resolutions[0]?.disposition).toBe("unknown");
    expect(resolutions[0]?.resolution).toBeNull();
    expect(hasUnknowns(resolutions)).toBe(true);
    expect(hasUnknowns(classifyActions([a("kube-list-pods")]))).toBe(false);
  });

  it("gatedActions selects exactly the gated subset in order", () => {
    const resolutions = classifyActions([
      a("kube-list-pods"),
      a("kube-pod-delete", "pod/api-1"),
      a("setup"),
      a("install-extras"),
    ]);
    expect(gatedActions(resolutions).map((r) => r.action.command)).toEqual([
      "kube-pod-delete",
      "setup",
    ]);
  });
});

describe("reGateDelta", () => {
  it("empty for identical approved set, benign additions, and reordering", () => {
    const approvedKeys = classifyActions([
      a("kube-pod-delete", "pod/api-1"),
      a("repo-commit"),
    ])
      .filter((r) => r.disposition === "gated")
      .map((r) => r.key);

    // Same gated actions + benign additions + reorder: no new danger.
    const proposed = [
      a("kube-list-pods"), // benign addition
      a("repo-commit"),
      a("kube-pod-delete", "pod/api-1"),
    ];
    expect(reGateDelta(approvedKeys, proposed)).toEqual([]);

    // Pure reorder of the same actions.
    expect(
      reGateDelta(approvedKeys, [
        a("kube-pod-delete", "pod/api-1"),
        a("repo-commit"),
      ]),
    ).toEqual([]);
  });

  it("newly introduced dangerous actions appear with their resolutions", () => {
    const approvedKeys = classifyActions([a("repo-commit")])
      .filter((r) => r.disposition === "gated")
      .map((r) => r.key);

    const delta = reGateDelta(approvedKeys, [
      a("repo-commit"),
      a("kube-pod-delete", "pod/api-2"), // new destructive action
    ]);
    expect(delta.map((r) => r.action.command)).toEqual(["kube-pod-delete"]);
    expect(delta[0]?.resolution?.tier).toBe("destructive");
  });

  it("a gated command with changed args re-gates (the key contract)", () => {
    const approvedKeys = classifyActions([a("kube-pod-delete", "pod/api-1")])
      .filter((r) => r.disposition === "gated")
      .map((r) => r.key);

    // Same command, different pod: a NEW action requiring re-approval.
    const delta = reGateDelta(approvedKeys, [a("kube-pod-delete", "pod/api-9")]);
    expect(delta).toHaveLength(1);
    expect(delta[0]?.action.args).toEqual(["pod/api-9"]);
  });

  it("removed actions never appear and never revoke approvals", () => {
    const approvedKeys = classifyActions([
      a("kube-pod-delete", "pod/api-1"),
      a("setup"),
    ])
      .filter((r) => r.disposition === "gated")
      .map((r) => r.key);

    // The plan now contains only one of the two approved actions.
    expect(reGateDelta(approvedKeys, [a("kube-pod-delete", "pod/api-1")])).toEqual(
      [],
    );
    // The approved set is untouched by removals (the caller's record).
    expect(approvedKeys).toHaveLength(2);
  });

  it("unknown actions are absent from the delta (stop signal, not approval)", () => {
    const delta = reGateDelta([], [
      a("definitely-not-a-command"),
      a("kube-pod-delete", "pod/api-1"),
    ]);
    expect(delta.map((r) => r.action.command)).toEqual(["kube-pod-delete"]);
  });
});
