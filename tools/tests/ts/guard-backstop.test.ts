// The AI-host commit backstop (tools/git-hooks/ai-host-gate.sh, run first by wip-gate.sh): inside an
// AI-host session a commit that did not come through a sanctioned wrapper is refused in the git hook,
// and a person's commit from a normal terminal never is. Real git in throwaway repos. The suite's
// hermetic environment carries none of the AI-host variables, so every test names exactly the ones
// it wants; the variable names themselves are pinned here, so a host that renames one shows up as a
// failing test.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SANCTIONED_COMMIT_ENV, markSanctionedCommit } from "../../lib/core/sanctioned-commit.ts";
import { createRepoCommitHarness, harnessGit, harnessHeadSubject, harnessRunTool, harnessStageFile, type Harness } from "./harness/repo-commit.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const HOOKS = join(REPO, "tools", "git-hooks");
const GATE = join(HOOKS, "ai-host-gate.sh");
const scratch = mkdtempSync(join(tmpdir(), "guard-backstop-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The gate alone, with only the variables named (no other environment leaks in). */
function gate(vars: Record<string, string>): { status: number | null; out: string } {
  const r = spawnSync("bash", [GATE], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", ...vars } });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("ai-host-gate: which sessions it recognizes", () => {
  it("lets a normal terminal through, silently", () => {
    expect(gate({})).toEqual({ status: 0, out: "" });
  });

  it("refuses each measured AI-host variable on its own, naming it", () => {
    for (const [name, value] of [
      ["CLAUDECODE", "1"],
      ["AI_AGENT", "github-copilot-cli"],
      ["COPILOT_AGENT_SESSION_ID", "abc"],
    ] as const) {
      const r = gate({ [name]: value });
      expect(r.status, name).toBe(1);
      expect(r.out, name).toContain(name);
      expect(r.out, name).toContain("/devenv-commit");
    }
  });

  it("matches only the named variables and values, never a prefix, an empty value or another value", () => {
    for (const vars of [
      { CLAUDECODE: "0" },
      { CLAUDECODE: "" },
      { CLAUDECODE: "true" },
      { AI_AGENT: "" },
      { COPILOT_AGENT_SESSION_ID: "" },
      { COPILOT_CLI: "1" },
      { COPILOT_ANYTHING: "x" },
      { COPILOT_CLI_RUN_AS_NODE: "1" },
      { CLAUDE_CODE_ENTRYPOINT: "cli" },
    ]) {
      expect(gate(vars).status, JSON.stringify(vars)).toBe(0);
    }
  });

  it("is let through by the sanctioned marker, and only by exactly 1", () => {
    expect(gate({ CLAUDECODE: "1", [SANCTIONED_COMMIT_ENV]: "1" }).status).toBe(0);
    expect(gate({ AI_AGENT: "x", [SANCTIONED_COMMIT_ENV]: "1" }).status).toBe(0);
    for (const v of ["0", "", "true", "yes"]) expect(gate({ CLAUDECODE: "1", [SANCTIONED_COMMIT_ENV]: v }).status, v).toBe(1);
  });
});

describe("ai-host-gate: through git", () => {
  let h: Harness;
  beforeEach(() => {
    h = createRepoCommitHarness();
    harnessGit(h, "config", "core.hooksPath", HOOKS);
  });
  afterEach(() => h.dispose());

  /** A raw `git commit` with only the named variables added to a minimal environment. */
  const rawCommit = (vars: Record<string, string>, message = "chore: raw"): { status: number | null; out: string } => {
    harnessStageFile(h, `f-${Math.random().toString(36).slice(2)}.txt`, "x\n");
    const r = spawnSync("git", ["-C", h.repo, "commit", "-q", "-m", message], {
      encoding: "utf8",
      env: { PATH: process.env["PATH"] ?? "", HOME: h.root, GIT_CONFIG_NOSYSTEM: "1", ...vars },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };

  it("a person's commit from a normal terminal goes through", () => {
    expect(rawCommit({}).status).toBe(0);
    expect(harnessHeadSubject(h)).toBe("chore: raw");
  });

  it("a raw commit in an AI-host session is refused by the hook, and no commit is made", () => {
    for (const vars of [{ CLAUDECODE: "1" }, { AI_AGENT: "x" }, { COPILOT_AGENT_SESSION_ID: "s" }]) {
      const r = rawCommit(vars, "chore: refused");
      expect(r.status, JSON.stringify(vars)).not.toBe(0);
      expect(r.out).toContain("sanctioned commit wrapper");
      expect(harnessHeadSubject(h)).toBe("initial: seed");
    }
  });

  it("a commit that carries the marker goes through even in an AI-host session", () => {
    expect(rawCommit({ CLAUDECODE: "1", [SANCTIONED_COMMIT_ENV]: "1" }, "chore: marked").status).toBe(0);
    expect(harnessHeadSubject(h)).toBe("chore: marked");
  });

  it("repo-commit sets the marker itself: its commit goes through in an AI-host session while a raw one does not", () => {
    for (const vars of [{ CLAUDECODE: "1" }, { AI_AGENT: "x" }, { COPILOT_AGENT_SESSION_ID: "s" }]) {
      expect(rawCommit(vars, "chore: refused").status).not.toBe(0);
      harnessStageFile(h, `via-${Object.keys(vars)[0]}.txt`, "y\n");
      const r = harnessRunTool(h, [`feat: via repo-commit ${Object.keys(vars)[0]}`], { env: vars });
      expect(r.status, r.out).toBe(0);
      expect(harnessHeadSubject(h)).toBe(`feat: via repo-commit ${Object.keys(vars)[0]}`);
    }
  });

  it("the WIP gate still runs: a commit on top of a WIP commit is refused for a person too", () => {
    expect(rawCommit({}, "WIP: save").status).toBe(0);
    const r = rawCommit({}, "chore: next");
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("Cannot commit on top of a WIP commit");
  });

  it("reaches a repo through the husky-style delegation block the templates ship, with no change to the block", () => {
    const husky = join(h.root, "husky");
    mkdirSync(husky, { recursive: true });
    const hook = join(husky, "pre-commit");
    writeFileSync(
      hook,
      [
        "# >>> devenv wip-gate >>>",
        'if [ -n "${DEVENV_TOOLS:-}" ] && [ -f "$DEVENV_TOOLS/git-hooks/wip-gate.sh" ]; then',
        '    bash "$DEVENV_TOOLS/git-hooks/wip-gate.sh"',
        "fi",
        "# <<< devenv wip-gate <<<",
        "",
      ].join("\n"),
    );
    chmodSync(hook, 0o755);
    harnessGit(h, "config", "core.hooksPath", husky);
    expect(rawCommit({ DEVENV_TOOLS: join(REPO, "tools") }).status).toBe(0);
    const r = rawCommit({ DEVENV_TOOLS: join(REPO, "tools"), CLAUDECODE: "1" });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("sanctioned commit wrapper");
  });
});

describe("sanctioned-commit: the marker", () => {
  it("marks the given environment with exactly 1, and the process environment by default", () => {
    const env: NodeJS.ProcessEnv = {};
    markSanctionedCommit(env);
    expect(env[SANCTIONED_COMMIT_ENV]).toBe("1");
    expect(SANCTIONED_COMMIT_ENV).toBe("DEVENV_SANCTIONED_COMMIT");
  });

  it("is set by every wrapper that runs the commit hooks (repo-commit, repo-create, the references wizard)", () => {
    for (const tool of ["repo-commit.ts", "repo-create.ts", "cs-references-update-wizard.ts"]) {
      const src = spawnSync("grep", ["-c", "^markSanctionedCommit();", join(REPO, "tools", "ts", tool)], { encoding: "utf8" });
      expect(src.stdout.trim(), tool).toBe("1");
    }
  });
});
