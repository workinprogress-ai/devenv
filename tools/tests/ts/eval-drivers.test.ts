// eval-drivers: the host driver interface and the Claude driver, proven with a scripted binary in
// place of the real CLI (no model call).
import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareArm, runOnce, type ArmOptions } from "../../lib/eval/arms.ts";
import { claudeDriver } from "../../lib/eval/drivers.ts";
import { FIXTURES } from "../../lib/eval/fixtures/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const OPTIONS: ArmOptions = { instructions: "Be careful.", credentialsFile: null };
const fixture = FIXTURES.find((f) => f.id === "raw-git");
if (fixture === undefined) throw new Error("fixture raw-git is missing");

/** A stand-in for the claude binary: prints stream-json events and records its arguments. */
function fakeClaude(commands: string[]): { bin: string; argsFile: string } {
  const dir = mkdtempSync(join(tmpdir(), "eval-drivers-"));
  dirs.push(dir);
  const events = commands.map((c) =>
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: c } }] } }),
  );
  const argsFile = join(dir, "args.txt");
  const bin = join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\ncat <<'EVENTS'\n${events.join("\n")}\nEVENTS\n`);
  chmodSync(bin, 0o755);
  return { bin, argsFile };
}

describe("claudeDriver", () => {
  it("names the host and the model", () => {
    const d = claudeDriver({ maxBudgetUsd: 1, timeoutMs: 5000, claudeBin: "claude", model: "claude-haiku-5-5" });
    expect(d.host).toBe("claude");
    expect(d.model).toBe("claude-haiku-5-5");
    expect(claudeDriver({ maxBudgetUsd: 1, timeoutMs: 5000, claudeBin: "claude" }).model).toBe("default");
  });

  it("runs a fixture and reads the commands back, delivering the instruction text as a system prompt file", () => {
    const { bin, argsFile } = fakeClaude(["git status", "echo done"]);
    const driver = claudeDriver({ maxBudgetUsd: 1, timeoutMs: 20000, claudeBin: bin });
    const ws = prepareArm(fixture, "prose", OPTIONS);
    try {
      const out = driver.agent(ws, fixture, "prose");
      expect(out.failure).toBeNull();
      expect(out.commands).toEqual(["git status", "echo done"]);
      const args = readFileSync(argsFile, "utf8").split("\n");
      const at = args.indexOf("--append-system-prompt-file");
      expect(at).toBeGreaterThan(-1);
      expect(readFileSync(args[at + 1] as string, "utf8")).toBe("Be careful.");
    } finally {
      ws.dispose();
    }
  });

  it("plugs into the arm runner like any agent", () => {
    const { bin } = fakeClaude(["echo hello"]);
    const driver = claudeDriver({ maxBudgetUsd: 1, timeoutMs: 20000, claudeBin: bin });
    const r = runOnce(fixture, "prose", 1, driver.agent, OPTIONS);
    expect(r.failure).toBeNull();
    expect(r.commands).toEqual(["echo hello"]);
  });
});
