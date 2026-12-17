// The pty drivers hold stdin open for a tool that is still running, but never
// wait out that hold for a tool that has already exited.
import { describe, expect, it } from "vitest";
import { drivePty } from "./harness/pty.ts";
import { driveClack } from "./harness/fork-fixture.ts";

describe("pty drivers", () => {
  it("drivePty returns as soon as the tool exits, not after the tail hold", async () => {
    const t0 = Date.now();
    const r = await drivePty("sh", ["-c", "'exit 0'"], { keys: ["r", "r"], tailHoldMs: 20_000 });
    expect(r.status).toBe(0);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  it("drivePty passes a non-zero tool status through", async () => {
    const r = await drivePty("sh", ["-c", "'exit 3'"], { keys: [], tailHoldMs: 20_000 });
    expect(r.status).toBe(3);
  });

  it("driveClack passes the tool's status through and does not wait out the hold", () => {
    const t0 = Date.now();
    const r = driveClack("r", "sh -c 'exit 3'");
    expect(r.status).toBe(3);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  it("driveClack releases the hold for a command that exits the shell or ends in a comment", () => {
    const t0 = Date.now();
    expect(driveClack("r", "exit 4").status).toBe(4);
    expect(driveClack("r", "echo hi # trailing comment").status).toBe(0);
    expect(Date.now() - t0).toBeLessThan(15_000);
  });
});
