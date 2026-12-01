// Tests for the tier-gate CLI (tools/ts/tier-gate.ts): the check /
// delta / state verbs' exit codes and output contract, following the
// command-descriptors suite's spawnSync pattern. Fixtures are written
// to a temp directory (actions JSON + a run ledger file); the shipped
// declared commands provide the known/unknown exemplars.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const TOOL = join(ROOT, "tools", "ts", "tier-gate.ts");
const scratch = mkdtempSync(join(tmpdir(), "tier-gate-cli-"));

function run(argv: string[]): { status: number | null; out: string; err: string } {
  const r = spawnSync("node", [TOOL, ...argv], { encoding: "utf8" });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function actionsFile(name: string, actions: unknown[]): string {
  const path = join(scratch, name);
  writeFileSync(path, JSON.stringify(actions));
  return path;
}

const LEDGER = [
  "# Run ledger — local-infra",
  "",
  "## Run r-001 — 2026-11-30T23:00:00Z",
  "<!-- run-ledger:v1 -->",
  "status: active — step 2 of 4",
  "env-class: local",
  "approved: kube-pod-delete pod/api-1",
  "<!-- /run-ledger -->",
  "",
  "## Log",
  "- 23:01 | 1 | kube-list-pods | done | /tmp/out.txt",
].join("\n");

describe("tier-gate check", () => {
  it("classifies known actions and exits 0 (gated actions included)", () => {
    const file = actionsFile("known.json", [
      { command: "kube-pod-delete", args: ["pod/api-1"] },
      { command: "repo-commit", args: [] },
      { command: "kube-list-pods", args: [] },
    ]);
    const r = run(["check", file]);
    expect(r.status).toBe(0);
    const lines = r.out.trim().split("\n");
    expect(lines[0]?.split("\t")[0]).toBe("gated");
    // Keys are the canonical space-joined form — byte-identical to what
    // the ledger's approved field records (the approval round trip).
    expect(lines[0]?.split("\t")[1]).toBe("kube-pod-delete pod/api-1");
    expect(lines[1]?.split("\t")).toContain("restricted");
    expect(lines[2]?.split("\t")[0]).toBe("benign");
  });

  it("unknown actions exit 1 with the census-gap signal on stderr", () => {
    const file = actionsFile("unknown.json", [
      { command: "kube-list-pods", args: [] },
      { command: "definitely-not-a-command", args: ["--flag"] },
    ]);
    const r = run(["check", file]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("census-gap");
    // The known resolutions still print before the exit.
    expect(r.out.trim().split("\n")[0]?.split("\t")[0]).toBe("benign");
  });

  it("reads actions from stdin when no file is given", () => {
    const r = spawnSync("node", [TOOL, "check"], {
      input: JSON.stringify([{ command: "kube-list-pods", args: [] }]),
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect((r.stdout ?? "").trim().split("\t")[0]).toBe("benign");
  });

  it("invalid JSON exits 1 (input parse failure, not usage)", () => {
    const bad = join(scratch, "bad.json");
    writeFileSync(bad, "{not json");
    const r = run(["check", bad]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("not valid JSON");
  });

  it("non-array actions input exits 1", () => {
    // Written directly (not via actionsFile) to preserve the non-array
    // shape the helper's unknown[] signature would erase.
    const file = join(scratch, "obj.json");
    writeFileSync(file, JSON.stringify({ command: "kube-list-pods" }));
    const r = run(["check", file]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("JSON array");
  });

  it("non-array args entries are rejected (never coerced to args-less)", () => {
    const file = actionsFile("strargs.json", [
      { command: "kube-pod-delete", args: "pod/api-1" },
    ]);
    const r = run(["check", file]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("args");
  });

  it("args containing the key-grammar separators (| or tab) are rejected", () => {
    const pipe = actionsFile("pipearg.json", [
      { command: "kube-list-pods", args: ["a|b"] },
    ]);
    const r1 = run(["check", pipe]);
    expect(r1.status).toBe(1);
    expect(r1.err).toContain("separator");

    const tabArg = join(scratch, "tabarg.json");
    writeFileSync(tabArg, JSON.stringify([{ command: "kube-list-pods", args: ["a\tb"] }]));
    const r2 = run(["check", tabArg]);
    expect(r2.status).toBe(1);
    expect(r2.err).toContain("separator");
  });

  it("check refuses --ledger (a caller who meant delta)", () => {
    const file = actionsFile("ledger.json", [{ command: "kube-list-pods", args: [] }]);
    const r = run(["check", "--ledger", join(scratch, "any.md"), file]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("delta");
  });

  it("the approval round trip: check output → ledger approved field → delta silence", () => {
    // The core lane contract: keys printed by check, recorded by the
    // writer into the approved field, must match the delta comparison
    // byte-for-byte. A mismatch here is the approval-persistence
    // failure the round trip exists to catch.
    const proposed = actionsFile("rt-proposed.json", [
      { command: "kube-pod-delete", args: ["pod/api-1"] },
    ]);
    const check = run(["check", proposed]);
    expect(check.status).toBe(0);
    const key = check.out.trim().split("\n")[0]?.split("\t")[1] ?? "";
    expect(key).toBe("kube-pod-delete pod/api-1");

    const ledgerPath = join(scratch, "rt-ledger.md");
    writeFileSync(
      ledgerPath,
      [
        "# Run ledger — local-infra",
        "## Run r-rt — 2026-12-01T00:00:00Z",
        "<!-- run-ledger:v1 -->",
        "status: active — gating",
        "env-class: local",
        `approved: ${key}`,
        "<!-- /run-ledger -->",
      ].join("\n"),
    );

    const delta = run(["delta", "--ledger", ledgerPath, proposed]);
    expect(delta.status).toBe(0);
    expect(delta.out.trim()).toBe("");
  });

  it("non-array args entries are rejected (never coerced to args-less)", () => {
    const file = actionsFile("strargs.json", [
      { command: "kube-pod-delete", args: "pod/api-1" },
    ]);
    const r = run(["check", file]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("args");
  });

  it("args containing the key-grammar separators (| or tab) are rejected", () => {
    const pipe = actionsFile("pipearg.json", [
      { command: "kube-list-pods", args: ["a|b"] },
    ]);
    const r1 = run(["check", pipe]);
    expect(r1.status).toBe(1);
    expect(r1.err).toContain("separator");

    const tabArg = join(scratch, "tabarg.json");
    writeFileSync(tabArg, JSON.stringify([{ command: "kube-list-pods", args: ["a\tb"] }]));
    const r2 = run(["check", tabArg]);
    expect(r2.status).toBe(1);
    expect(r2.err).toContain("separator");
  });

  it("check refuses --ledger (a caller who meant delta)", () => {
    const file = actionsFile("ledger.json", [{ command: "kube-list-pods", args: [] }]);
    const r = run(["check", "--ledger", join(scratch, "any.md"), file]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("delta");
  });

  it("the approval round trip: check output → ledger approved field → delta silence", () => {
    // The core lane contract: keys printed by check, recorded by the
    // writer into the approved field, must match the delta comparison
    // byte-for-byte. A mismatch here is the approval-persistence
    // failure the round trip exists to catch.
    const proposed = actionsFile("rt-proposed.json", [
      { command: "kube-pod-delete", args: ["pod/api-1"] },
    ]);
    const check = run(["check", proposed]);
    expect(check.status).toBe(0);
    const key = check.out.trim().split("\n")[0]?.split("\t")[1] ?? "";
    expect(key).toBe("kube-pod-delete pod/api-1");

    const ledgerPath = join(scratch, "rt-ledger.md");
    writeFileSync(
      ledgerPath,
      [
        "# Run ledger — local-infra",
        "## Run r-rt — 2026-12-01T00:00:00Z",
        "<!-- run-ledger:v1 -->",
        "status: active — gating",
        "env-class: local",
        `approved: ${key}`,
        "<!-- /run-ledger -->",
      ].join("\n"),
    );

    const delta = run(["delta", "--ledger", ledgerPath, proposed]);
    expect(delta.status).toBe(0);
    expect(delta.out.trim()).toBe("");
  });
});

describe("tier-gate delta", () => {
  const ledgerPath = join(scratch, "ledger.md");

  it("re-gates new dangerous actions and changed args; approved keys stay silent", () => {
    writeFileSync(ledgerPath, LEDGER);
    const file = actionsFile("proposed.json", [
      { command: "kube-pod-delete", args: ["pod/api-1"] }, // approved key
      { command: "kube-pod-delete", args: ["pod/api-9"] }, // changed args
      { command: "setup", args: [] }, // newly introduced
    ]);
    const r = run(["delta", "--ledger", ledgerPath, file]);
    expect(r.status).toBe(0);
    const keys = r.out.trim().split("\n").map((l) => l.split("\t")[1]);
    expect(keys).toEqual(["kube-pod-delete pod/api-9", "setup"]);
  });

  it("an unparseable ledger exits 1 with the parse error", () => {
    const badLedger = join(scratch, "bad-ledger.md");
    writeFileSync(badLedger, "# not a run ledger\n");
    const file = actionsFile("empty.json", [{ command: "kube-list-pods", args: [] }]);
    const r = run(["delta", "--ledger", badLedger, file]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("run ledger");
  });

  it("missing --ledger is a usage error", () => {
    const file = actionsFile("nole.json", [{ command: "kube-list-pods", args: [] }]);
    const r = run(["delta", file ?? ""]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("--ledger");
  });
});

describe("tier-gate state", () => {
  it("emits the active run's reacquirable state", () => {
    const ledgerPath = join(scratch, "state-ledger.md");
    writeFileSync(ledgerPath, LEDGER);
    const r = run(["state", "--ledger", ledgerPath]);
    expect(r.status).toBe(0);
    const fields = r.out.trim().split("\t");
    expect(fields[0]).toBe("r-001");
    expect(fields[1]).toBe("local-infra");
    expect(fields[2]).toBe("active — step 2 of 4");
    expect(fields[3]).toBe("local");
    expect(fields[4]).toBe("kube-pod-delete pod/api-1");
  });

  it("malformed ledger state exits 1 with the parse error", () => {
    const badLedger = join(scratch, "state-bad.md");
    writeFileSync(badLedger, "# Run ledger — area\nprose, no run header\n");
    const r = run(["state", "--ledger", badLedger]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("run header");
  });
});

describe("tier-gate usage", () => {
  it("no verb is a usage error", () => {
    const r = run([]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("missing verb");
  });

  it("unknown verb is a usage error", () => {
    const r = run(["frobnicate"]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("unknown verb");
  });
});
