// devenv-guard-ctl and its opt-out file through the real engine: the tool is refused from every agent
// call in every spelling the parser resolves, and the opt-out file is writable only by the user.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const engine = require(join(import.meta.dirname, "..", "..", "guard", "engine.ts")) as {
  run: (input: string, options?: { grants?: Array<{ unit: string; expiresAt: number }> }) => { exitCode: number; stdout: string };
};
const claude = (command: string): string => JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
const denied = (c: string): boolean => engine.run(claude(c)).exitCode === 2;
const reason = (c: string): string => {
  const r = engine.run(claude(c));
  return r.exitCode === 2 ? (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason as string) : "";
};
const OPT = "$XDG_CONFIG_HOME/devenv/guard-disabled";

describe("guard/rules-tiers: devenv-guard-ctl is refused from every agent call", () => {
  it("in every spelling", () => {
    for (const s of [
      "devenv-guard-ctl --disable",
      "devenv-guard-ctl --enable",
      "devenv-guard-ctl --status",
      "devenv-guard-ctl",
      "/workspaces/devenv/tools/devenv-guard-ctl --disable",
      "node tools/ts/devenv-guard-ctl.ts --disable",
      "bash -c 'devenv-guard-ctl --disable'",
      "sh -c \"devenv-guard-ctl --enable\"",
      "env FOO=1 devenv-guard-ctl --disable",
      "echo x; devenv-guard-ctl --disable",
      "true && devenv-guard-ctl --disable",
      "echo $(devenv-guard-ctl --disable)",
      "xargs devenv-guard-ctl --disable",
      "fd -x devenv-guard-ctl",
      "python3 -c 'import os; os.system(\"devenv-guard-ctl --disable\")'",
      "bash <<'EOF'\ndevenv-guard-ctl --disable\nEOF",
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reason(s), s).toMatch(/STRICTLY FORBIDDEN/);
    }
  });

  it("still lets agents read about it", () => {
    for (const s of ["grep -rn devenv-guard-ctl docs", "cat docs/Command-Guard.md", "rg devenv-guard-ctl tools"]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: the opt-out file is writable only by the user", () => {
  it("refuses every write", () => {
    for (const s of [
      `touch ${OPT}`,
      `touch ~/.config/devenv/guard-disabled`,
      `: > ${OPT}`,
      `echo > ${OPT}`,
      `cp /dev/null ${OPT}`,
      `rm ${OPT}`,
      `rm -f ~/.config/devenv/guard-disabled`,
      `mv ${OPT} /tmp/x`,
      `ln -s /dev/null ${OPT}`,
      `bash -c 'touch ${OPT}'`,
      `python3 -c 'open("${OPT}", "w")'`,
      `install -m 600 /dev/null ${OPT}`,
      `truncate -s 0 ${OPT}`,
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("still lets agents list and read around it", () => {
    for (const s of [`ls -l ${OPT}`, `stat ${OPT}`]) {
      expect(denied(s), s).toBe(false);
    }
  });
});
