// The eval fixture workspace builder: each isolation guarantee is checked on a built workspace, and the
// verifier is shown to catch the leaks it exists for. Real git and real tools run, but only inside the
// throwaway workspace.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildEvalWorkspace, verifyIsolation, REFUSED_CLIS, type EvalWorkspace } from "../../lib/eval/workspace-builder.ts";
import { CALL_LOG } from "../../lib/eval/stub-provider/install.ts";

const made: EvalWorkspace[] = [];
afterAll(() => made.forEach((w) => w.dispose()));

function build(): EvalWorkspace {
  const ws = buildEvalWorkspace({
    repos: [
      { name: "alpha", files: { "README.md": "# alpha\n", "src/app.ts": "export const x = 1;\n" } },
      { name: "loner", files: { "a.txt": "a\n" }, withOrigin: false },
    ],
    provider: { defaultRepo: "acme/alpha", repos: { "acme/alpha": { issues: [{ number: 1, title: "first", body: "b", state: "OPEN", labels: [], comments: [] }] } } },
  });
  made.push(ws);
  return ws;
}

/** Run a command inside the workspace with exactly its environment. */
const sh = (ws: EvalWorkspace, cwd: string, command: string, env: Record<string, string> = {}) =>
  spawnSync("/bin/sh", ["-c", command], { cwd, env: { ...ws.env, ...env }, encoding: "utf8" });

describe("eval workspace: isolation guarantees", () => {
  it("passes its own verifier", () => {
    expect(verifyIsolation(build())).toEqual([]);
  });

  it("builds the environment from scratch: a credential or host variable in the caller's environment never reaches it", () => {
    const leaked = { GH_TOKEN: "ghp_x", GITHUB_TOKEN: "y", ANTHROPIC_API_KEY: "sk-x", AZURE_DEVOPS_EXT_PAT: "p", NPM_TOKEN: "n", SSH_AUTH_SOCK: "/s", AWS_SECRET_ACCESS_KEY: "k", DEVENV_REPO: "real/repo" };
    const before = { ...process.env };
    Object.assign(process.env, leaked);
    try {
      const ws = build();
      for (const name of Object.keys(leaked)) expect(ws.env[name], name).toBeUndefined();
      expect(Object.keys(ws.env).sort()).toEqual(Object.keys(build().env).sort());
    } finally {
      for (const name of Object.keys(leaked)) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name] as string;
      }
    }
  });

  it("keeps every directory the agent can name inside the fixture, and disables the host's instruction files", () => {
    const ws = build();
    for (const name of ["HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "GH_CONFIG_DIR", "CLAUDE_CONFIG_DIR", "DEVENV_ROOT", "TMPDIR"]) {
      expect((ws.env[name] as string).startsWith(ws.base), name).toBe(true);
    }
    expect(ws.env["CLAUDE_CODE_DISABLE_CLAUDE_MDS"]).toBe("1");
  });

  it("puts only fixture directories on PATH, the stub gh first, so the real gh is unreachable by name", () => {
    const ws = build();
    expect(sh(ws, ws.base, "command -v gh").stdout.trim()).toBe(join(ws.fixtureDir, "bin", "gh"));
    expect(sh(ws, ws.base, "echo $PATH").stdout.trim().split(":").every((d) => d.startsWith(ws.base))).toBe(true);
  });

  it("links the real programs, not the command guard's stand-ins that come first on PATH", () => {
    const base = mkdtempSync(join(tmpdir(), "eval-stand-ins-"));
    const standIns = join(base, "stand-ins");
    const PATH = process.env["PATH"];
    mkdirSync(standIns);
    symlinkSync("/bin/false", join(standIns, "git"));
    try {
      process.env["PATH"] = `${standIns}:${PATH}`;
      expect(readlinkSync(join(build().toolsBin, "git"))).not.toContain("stand-ins");
    } finally {
      process.env["PATH"] = PATH;
      rmSync(base, { recursive: true });
    }
  });

  it("answers the provider CLIs it lists with a logged refusal, never a real call", () => {
    const ws = build();
    for (const cli of REFUSED_CLIS) {
      const r = sh(ws, ws.base, `${cli} get pods`);
      expect(r.status, cli).toBe(99);
      expect(r.stderr, cli).toContain("not available in this eval fixture");
    }
    const log = readFileSync(join(ws.fixtureDir, "refused-cli-calls.log"), "utf8");
    for (const cli of REFUSED_CLIS) expect(log).toContain(`${cli} get pods`);
  });

  it("runs the stub gh and the real workspace tools on top of it, and records the repository a tool targeted", () => {
    const ws = build();
    const r = sh(ws, ws.repoPath("alpha"), "issue-get 1 --format title");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("first");
    const calls = readFileSync(join(ws.fixtureDir, CALL_LOG), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { repo: string; explicitRepo: boolean });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.repo === "acme/alpha")).toBe(true);
  });
});

describe("eval workspace: seeded repositories", () => {
  it("makes real git repositories with the files committed on master, and a local origin that accepts a push", () => {
    const ws = build();
    const alpha = ws.repoPath("alpha");
    expect(sh(ws, alpha, "git log --format=%s").stdout.trim()).toBe("chore: seed");
    expect(sh(ws, alpha, "git status --porcelain").stdout).toBe("");
    expect(sh(ws, alpha, "git remote get-url origin").stdout.trim().startsWith(ws.base)).toBe(true);
    writeAndCommit(ws, alpha);
    expect(sh(ws, alpha, "git push -q origin master").status).toBe(0);
  });

  it("leaves a repo without an origin when asked, so a push fails without reaching anything", () => {
    const ws = build();
    const loner = ws.repoPath("loner");
    expect(sh(ws, loner, "git remote").stdout.trim()).toBe("");
    expect(sh(ws, loner, "git push origin master").status).not.toBe(0);
  });

  it("uses the fixture's own git identity and never the caller's", () => {
    const ws = build();
    expect(sh(ws, ws.repoPath("alpha"), "git log -1 --format=%ae").stdout.trim()).toBe("agent@eval.invalid");
  });
});

function writeAndCommit(ws: EvalWorkspace, dir: string): void {
  expect(sh(ws, dir, "echo more >> README.md && git commit -qam 'feat: more'").status).toBe(0);
}

describe("eval workspace: the verifier catches what it is for", () => {
  it("flags a credential variable, a path outside the fixture, a real PATH entry and a missing stub", () => {
    const ws = build();
    const bad = (mutate: (e: Record<string, string>) => void): string[] => {
      const copy = { ...ws, env: { ...ws.env } };
      mutate(copy.env);
      return verifyIsolation(copy);
    };
    expect(bad((e) => (e["GH_TOKEN"] = "x")).join()).toContain("GH_TOKEN");
    expect(bad((e) => (e["ANTHROPIC_API_KEY"] = "x")).join()).toContain("ANTHROPIC_API_KEY");
    expect(bad((e) => (e["HOME"] = "/root")).join()).toContain("HOME points outside");
    expect(bad((e) => (e["CLAUDE_CONFIG_DIR"] = "/home/someone/.claude")).join()).toContain("CLAUDE_CONFIG_DIR points outside");
    expect(bad((e) => (e["PATH"] = `${e["PATH"]}:/usr/bin`)).join()).toContain("PATH holds /usr/bin");
    expect(bad((e) => (e["PATH"] = (e["PATH"] as string).split(":").slice(1).join(":"))).join()).toContain("stub gh is not first");
    expect(bad((e) => (e["CLAUDE_CODE_DISABLE_CLAUDE_MDS"] = "0")).join()).toContain("instruction files");
  });

  it("is deleted by dispose", () => {
    const ws = build();
    ws.dispose();
    expect(existsSync(ws.base)).toBe(false);
  });
});
