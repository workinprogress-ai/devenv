import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildReport, extrasNames, formatReport, kindOf, needsDescribing, pathExecutables, scanCorpus } from "../../lib/policy/guard-inventory.ts";

const record = (id: string, command: string): string => JSON.stringify({ id, source: "claude", command });
const corpus = [
  JSON.stringify({ meta: { format: 1 } }),
  record("1", "grep -r SECRETARG src | head -5"),
  record("2", "git status && cd x && ls"),
  record("3", "echo hi; ./local-script.sh --flag"),
  record("4", "$PROG --opt value"),
  record("5", "not json is skipped below"),
  "this line is not json",
].join("\n");

describe("guard-inventory: the corpus scan", () => {
  const scan = scanCorpus(corpus);
  it("counts each invoked program, one per invocation", () => {
    expect(scan.programs.get("grep")).toBe(1);
    expect(scan.programs.get("head")).toBe(1);
    expect(scan.programs.get("git")).toBe(1);
    expect(scan.programs.get("ls")).toBe(1);
  });
  it("counts a program built at run time apart, with no name", () => {
    expect(scan.dynamic).toBe(1);
    expect([...scan.programs.keys()].some((k) => k.includes("$"))).toBe(false);
  });
  it("skips the header and lines that are not records", () => {
    expect(scan.programs.has("meta")).toBe(false);
  });
});

describe("guard-inventory: kinds", () => {
  it("separates builtins, path-form programs and names", () => {
    expect(kindOf("cd")).toBe("builtin");
    expect(kindOf("if")).toBe("builtin");
    expect(kindOf("./local-script.sh")).toBe("path");
    expect(kindOf("/usr/bin/env")).toBe("path");
    expect(kindOf("grep")).toBe("name");
  });
});

describe("guard-inventory: the PATH and the extras catalog", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "guard-inventory-"));
    mkdirSync(join(dir, "bin1"));
    mkdirSync(join(dir, "bin2"));
    mkdirSync(join(dir, "extras"));
    for (const [d, n, exec] of [
      ["bin1", "tool-a", true],
      ["bin1", "shared", true],
      ["bin1", "not-executable", false],
      ["bin2", "shared", true],
      ["bin2", "tool-b", true],
    ] as const) {
      const f = join(dir, d, n);
      writeFileSync(f, "#!/bin/sh\n");
      chmodSync(f, exec ? 0o755 : 0o644);
    }
    writeFileSync(join(dir, "extras", "helm.sh"), "");
    writeFileSync(join(dir, "extras", "readme.md"), "");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("lists distinct executable names across the directories and skips missing ones", () => {
    const names = pathExecutables([join(dir, "bin1"), join(dir, "missing"), join(dir, "bin2")].join(":"));
    expect(names).toEqual(["shared", "tool-a", "tool-b"]);
  });
  it("takes the extras names from the scripts' file names", () => {
    expect(extrasNames(join(dir, "extras"))).toEqual(["helm"]);
    expect(extrasNames(join(dir, "nope"))).toEqual([]);
  });

  it("marks each program listed or unlisted and prints names and counts only", () => {
    const report = buildReport({ corpus: scanCorpus(corpus), pathNames: ["grep", "tool-a"], extras: ["helm"] }, (p) => p === "git" || p === "ls");
    const row = (p: string) => report.rows.find((r) => r.program === p);
    expect(row("git")?.listed).toBe(true);
    expect(row("grep")).toMatchObject({ listed: false, onPath: true, corpus: 1, kind: "name" });
    expect(row("echo")?.kind).toBe("builtin");
    // A program run by path is counted apart and never listed as a name: it is never refused as unlisted.
    expect(row("local-script.sh")).toBeUndefined();
    expect(report.pathForm).toBe(1);
    expect(row("helm")).toMatchObject({ inExtras: true, listed: false, corpus: 0 });
    expect(needsDescribing(row("grep") as NonNullable<ReturnType<typeof row>>)).toBe(true);
    expect(needsDescribing(row("echo") as NonNullable<ReturnType<typeof row>>)).toBe(false);

    const text = formatReport(report, { all: false });
    expect(text).toMatch(/Replay corpus: \d+ distinct program name/);
    expect(text).toContain("grep");
    expect(text).not.toContain("SECRETARG");
    expect(text).not.toContain("--flag");
    expect(text).toMatch(/Run with --all/);
    const all = formatReport(report, { all: true });
    expect(all).toContain("tool-a");
    expect(all).toContain("helm");
  });
});
