// Tests for the run-ledger parser (run-ledger.ts): round-trip through
// serializeRunBlock, active-block selection in the multi-run append
// shape, malformed-input honesty (missing title/header/block/status,
// bad env-class), and the approved-keys field's parsing edge cases.
import { describe, expect, it } from "vitest";
import {
  RunLedgerParseError,
  parseRunState,
  serializeRunBlock,
} from "../../lib/domain/run-ledger.ts";

const BASE = [
  "# Run ledger — local-infra",
  "",
].join("\n");

function ledgerFor(stateBlock: string, tail = ""): string {
  return `${BASE}${stateBlock}${tail}`;
}

describe("parseRunState — round-trip", () => {
  it("parses a serialized block back to the same state", () => {
    const block = serializeRunBlock({
      runId: "r-2026-11-30-01",
      status: "active — step 3 of 5 (pod restart approved)",
      envClass: "local",
      approvedKeys: ["kube-pod-delete pod/api-1", "repo-commit"],
    });
    const state = parseRunState(ledgerFor(block));
    expect(state.runId).toBe("r-2026-11-30-01");
    expect(state.area).toBe("local-infra");
    expect(state.status).toBe("active — step 3 of 5 (pod restart approved)");
    expect(state.envClass).toBe("local");
    expect(state.approvedKeys).toEqual(["kube-pod-delete pod/api-1", "repo-commit"]);
  });

  it("round-trips an empty approved set and a null env-class", () => {
    const block = serializeRunBlock({
      runId: "r-002",
      status: "framing",
      envClass: null,
      approvedKeys: [],
    });
    const state = parseRunState(ledgerFor(block));
    expect(state.envClass).toBeNull();
    expect(state.approvedKeys).toEqual([]);
  });
});

describe("parseRunState — multi-run append shape", () => {
  it("the LAST run header is the active run", () => {
    const older = serializeRunBlock({
      runId: "r-old",
      status: "closed — completed 2026-11-29",
      envClass: "local",
      approvedKeys: ["setup"],
    });
    const newer = serializeRunBlock({
      runId: "r-new",
      status: "active — framing",
      envClass: "lower",
      approvedKeys: [],
    });
    const state = parseRunState(ledgerFor(`${older}\n${newer}`));
    expect(state.runId).toBe("r-new");
    expect(state.status).toBe("active — framing");
  });

  it("a run without its own state block is not parsed as active (last-with-block wins via failure only if none)", () => {
    // A run header followed by another run header: the older run lacks a
    // block, the newer one carries it — the newer is active.
    const text = [
      "# Run ledger — area",
      "## Run r-first — 2026-11-29T00:00:00Z",
      "prose only, no state block",
      "## Run r-second — 2026-11-30T00:00:00Z",
      "<!-- run-ledger:v1 -->",
      "status: active",
      "env-class: local",
      "approved: ",
      "<!-- /run-ledger -->",
    ].join("\n");
    const state = parseRunState(text);
    expect(state.runId).toBe("r-second");
    expect(state.status).toBe("active");
  });
});

describe("parseRunState — malformed input is an honest failure", () => {
  it("empty text fails (no title, no header)", () => {
    expect(() => parseRunState("")).toThrow(RunLedgerParseError);
  });

  it("missing file title fails", () => {
    const block = serializeRunBlock({
      runId: "r-1",
      status: "active",
      envClass: "local",
      approvedKeys: [],
    });
    expect(() => parseRunState(block)).toThrow(RunLedgerParseError);
  });

  it("title without a run header fails", () => {
    expect(() => parseRunState("# Run ledger — area\n\njust prose\n")).toThrow(
      RunLedgerParseError,
    );
  });

  it("run header without a state block fails", () => {
    expect(() =>
      parseRunState("# Run ledger — area\n## Run r-1 — now\nprose only\n"),
    ).toThrow(RunLedgerParseError);
  });

  it("unterminated state block fails", () => {
    expect(() =>
      parseRunState(
        "# Run ledger — area\n## Run r-1 — now\n<!-- run-ledger:v1 -->\nstatus: active\n",
      ),
    ).toThrow(RunLedgerParseError);
  });

  it("state block without a status field fails", () => {
    expect(() =>
      parseRunState(
        "# Run ledger — area\n## Run r-1 — now\n<!-- run-ledger:v1 -->\nenv-class: local\n<!-- /run-ledger -->\n",
      ),
    ).toThrow(RunLedgerParseError);
  });

  it("an out-of-vocabulary env-class fails", () => {
    expect(() =>
      parseRunState(
        [
          "# Run ledger — area",
          "## Run r-1 — now",
          "<!-- run-ledger:v1 -->",
          "status: active",
          "env-class: production",
          "approved: ",
          "<!-- /run-ledger -->",
        ].join("\n"),
      ),
    ).toThrow(RunLedgerParseError);
  });
});

describe("parseRunState — approved field edges", () => {
  it("pipe-separated keys are trimmed; empty segments dropped", () => {
    const text = [
      "# Run ledger — area",
      "## Run r-1 — now",
      "<!-- run-ledger:v1 -->",
      "status: active",
      "env-class: upper",
      "approved: kube-pod-delete pod/api-1 |  | repo-commit |",
      "<!-- /run-ledger -->",
    ].join("\n");
    const state = parseRunState(text);
    expect(state.approvedKeys).toEqual(["kube-pod-delete pod/api-1", "repo-commit"]);
  });

  it("absent approved field parses as an empty set", () => {
    const text = [
      "# Run ledger — area",
      "## Run r-1 — now",
      "<!-- run-ledger:v1 -->",
      "status: active",
      "env-class: local",
      "<!-- /run-ledger -->",
    ].join("\n");
    const state = parseRunState(text);
    expect(state.approvedKeys).toEqual([]);
  });

  it("an approved key containing a tab is a parse failure (the canonical key is space-joined)", () => {
    const text = [
      "# Run ledger — area",
      "## Run r-1 — now",
      "<!-- run-ledger:v1 -->",
      "status: active",
      "env-class: local",
      "approved: kube-pod-delete\tpod/api-1",
      "<!-- /run-ledger -->",
    ].join("\n");
    expect(() => parseRunState(text)).toThrow(RunLedgerParseError);
  });

  it("a duplicate field line in the state block is a parse failure (in-place maintenance, never append)", () => {
    const text = [
      "# Run ledger — area",
      "## Run r-1 — now",
      "<!-- run-ledger:v1 -->",
      "status: active",
      "env-class: local",
      "approved: repo-commit",
      "approved: kube-pod-delete pod/api-1",
      "<!-- /run-ledger -->",
    ].join("\n");
    expect(() => parseRunState(text)).toThrow(/duplicate 'approved' field/);
  });

  it("the last run header lacking its own state block is a parse failure (the honest failure path)", () => {
    const text = [
      "# Run ledger — area",
      "## Run r-first — 2026-11-29T00:00:00Z",
      "<!-- run-ledger:v1 -->",
      "status: closed",
      "env-class: local",
      "approved: ",
      "<!-- /run-ledger -->",
      "## Run r-second — 2026-11-30T00:00:00Z",
      "prose only, no state block for the newest run",
    ].join("\n");
    expect(() => parseRunState(text)).toThrow(RunLedgerParseError);
  });
});
