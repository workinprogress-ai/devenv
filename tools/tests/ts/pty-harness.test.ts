// The pty drivers hold stdin open for a tool that is still running, but never
// wait out that hold for a tool that has already exited.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

describe("drivePty answers", () => {
  const PROMPTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../lib/ui/prompts.ts");
  let dir = "";
  let tool = "";

  // Works before each question, as a tool that calls git does: a key sent by the
  // clock would arrive while no prompt is open. The same menu is asked twice.
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pty-answers-"));
    tool = join(dir, "tool.ts");
    writeFileSync(tool, `import { confirm, select } from ${JSON.stringify(PROMPTS)};
import { spawnSync } from "node:child_process";
const work = () => spawnSync("sleep", ["1.5"]);
const options = ["one", "two", "three"].map((value) => ({ value, label: value }));
const picks = [];
work();
console.log("sure=" + await confirm({ message: "Are you sure?", fallback: false, initialValue: true }));
for (let i = 0; i < 2; i++) {
  work();
  picks.push(await select({ message: "Which one of these?", options, fallback: "none" }));
}
console.log("picks=" + picks.join(","));
`);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reach a tool that is slow to ask, each at its own prompt", async () => {
    let ran = 0;
    const r = await drivePty("node", [tool], {
      keys: [
        { prompt: "Are you sure?", keys: ["r"] },
        { prompt: "Which one of these?", keys: ["d", "d", "r"], before: () => { ran++; } },
        { prompt: "Which one of these?", keys: ["d", "r"] },
      ],
      timeoutMs: 30_000,
    });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("sure=true");
    expect(r.out).toContain("picks=three,two");
    expect(ran).toBe(1);
  });

  it("fail when the tool ends without asking", async () => {
    await expect(drivePty("sh", ["-c", "'echo bye'"], { keys: [{ prompt: "Are you sure?", keys: ["r"] }] }))
      .rejects.toThrow(/without asking "Are you sure\?":\s+bye/);
  });

  it("fail when the step before the keys fails", async () => {
    const before = (): void => { throw new Error("step failed"); };
    await expect(drivePty("node", [tool], { keys: [{ prompt: "Are you sure?", keys: ["r"], before }] })).rejects.toThrow("step failed");
  });
});
