// The bootstrap-log canary fails a run when a test changed the repository's own
// .runtime/bootstrap.log (a leak from spawning the real bootstrap against real runtime state).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapLogChange, bootstrapLogState } from "./harness/bootstrap-log-canary.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bootstrap-log-canary-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function writeLog(text: string): void {
  mkdirSync(join(root, ".runtime"), { recursive: true });
  writeFileSync(join(root, ".runtime", "bootstrap.log"), text);
}

describe("bootstrap log canary", () => {
  it("reports no change when the log stays absent", () => {
    const before = bootstrapLogState(root);
    expect(bootstrapLogChange(before, bootstrapLogState(root))).toBeNull();
  });

  it("reports no change when an existing log is untouched", () => {
    writeLog("one\n");
    const before = bootstrapLogState(root);
    expect(bootstrapLogChange(before, bootstrapLogState(root))).toBeNull();
  });

  it("reports a log that appeared", () => {
    const before = bootstrapLogState(root);
    writeLog("leak\n");
    expect(bootstrapLogChange(before, bootstrapLogState(root))).toMatch(/appeared/);
  });

  it("reports a log that grew", () => {
    writeLog("one\n");
    const before = bootstrapLogState(root);
    writeLog("one\ntwo\n");
    expect(bootstrapLogChange(before, bootstrapLogState(root))).toMatch(/changed/);
  });

  it("reports a log rewritten with the same size", () => {
    writeLog("aaa\n");
    utimesSync(join(root, ".runtime", "bootstrap.log"), 1000, 1000);
    const before = bootstrapLogState(root);
    writeLog("bbb\n");
    expect(bootstrapLogChange(before, bootstrapLogState(root))).toMatch(/changed/);
  });

  it("reports a log that disappeared", () => {
    writeLog("one\n");
    const before = bootstrapLogState(root);
    rmSync(join(root, ".runtime", "bootstrap.log"));
    expect(bootstrapLogChange(before, bootstrapLogState(root))).toMatch(/removed/);
  });
});
