// The shared command check: a program and its real arguments, judged without command text. It must
// refuse with the engine's own wording, and loading it must not load the shell parser.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { checkCommand, type Command, type CommandCheckContext, type CommandVerdict } from "../../guard/command-check.ts";
import { loadPolicy } from "../../guard/policy-schema.ts";
import { loadSnapshot } from "../../guard/tiers.ts";

const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");
const engine = createRequire(import.meta.url)(join(GUARD_DIR, "engine.ts")) as {
  run: (input: string, options: Record<string, unknown>) => { exitCode: number; stdout: string };
};
const workspace = { root: "/ws", realRoot: "/ws" };
const realpath = (p: string): string => p;
const policy = loadPolicy();
const tiers = loadSnapshot();

const context = (startDir = "/ws/repos/x", units: string[] = []): CommandCheckContext => ({
  policy,
  tiers,
  grants: units.map((unit) => ({ unit, expiresAt: Number.MAX_SAFE_INTEGER })),
  scope: { workspace, startDir, policy: policy.scope, realpath },
});
const command = (words: string, env: Record<string, string> = {}): Command => {
  const [program = "", ...args] = words.split(" ");
  return { program, args, env, cwd: null };
};
const check = (words: string, ctx = context(), env: Record<string, string> = {}): CommandVerdict => checkCommand(command(words, env), ctx);

/** What the hook says about the same command as text. */
function engineReason(text: string, ctx: CommandCheckContext): string | null {
  const payload = { session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", cwd: ctx.scope.startDir, tool_input: { command: text } };
  const r = engine.run(JSON.stringify(payload), { workspace, realpath, grants: ctx.grants });
  return r.exitCode === 0 ? null : (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason as string);
}

describe("guard/command-check: the same answer and wording as the hook", () => {
  it.each([
    "git commit -m x", "git push", "git log --oneline", "git status", "git -C /elsewhere commit -m x", "git -C /ws commit -m x",
    "gh pr list", "gh pr merge 1", "helm uninstall r", "helm list", "kubectl delete pod p", "kubectl get pods", "terraform apply",
    "devenv-get-provider-token --print", "issue-get 1", "ls -l", "not-a-described-program x",
  ])("%s", (words) => {
    const v = check(words);
    expect(v.kind === "refused" ? v.reason : null).toBe(engineReason(words, context()));
  });

  it("refuses a prohibited form, names it, and lets the read form of the same program run", () => {
    expect(check("git commit -m x")).toMatchObject({ kind: "refused", unit: expect.stringMatching(/^git/) });
    expect(check("git log")).toEqual({ kind: "allowed" });
  });
});

describe("guard/command-check: where a git command lands", () => {
  it("allows a commit in a repository outside the workspace, and refuses it inside", () => {
    expect(check("git commit -m x", context("/elsewhere/r"))).toEqual({ kind: "allowed" });
    expect(check("git commit -m x", context("/ws")).kind).toBe("refused");
  });

  it("follows -C and GIT_DIR back into the workspace", () => {
    expect(check("git -C /ws/repos/x commit -m x", context("/elsewhere/r")).kind).toBe("refused");
    expect(check("git commit -m x", context("/elsewhere/r"), { GIT_DIR: "/ws/.git" }).kind).toBe("refused");
  });

  it("does not apply to a program that acts on no repository", () => {
    expect(check("gh pr merge 1", context("/elsewhere/r")).kind).toBe("refused");
  });
});

describe("guard/command-check: grants", () => {
  it("reports a grantable command as granted while its grant is in force", () => {
    expect(check("gh pr merge 1").kind).toBe("refused");
    expect(check("gh pr merge 1", context("/ws", ["gh"]))).toEqual({ kind: "granted" });
  });

  it("ignores a grant for another command", () => {
    expect(check("gh pr merge 1", context("/ws", ["kubectl"])).kind).toBe("refused");
  });
});

it("loading the check does not load the shell parser", () => {
  const code = `
    import { registerHooks } from "node:module";
    const seen = [];
    registerHooks({ load(url, context, next) { seen.push(url); return next(url, context); } });
    await import(${JSON.stringify(join(GUARD_DIR, "command-check.ts"))});
    console.log(seen.filter((u) => u.includes("/guard/")).map((u) => u.split("/").pop()).sort().join(" "));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
  expect(r.stdout.trim()).toBe("command-check.ts grants.ts scope.ts tiers.ts");
});
