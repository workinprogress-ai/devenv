// git-merge-into behavior: fast-forward of an existing branch without
// checkout, refusal on missing target, refusal on diverged/ahead target,
// refusal on the checked-out branch as target, --create opt-in, and
// default-source (current branch). Real git in throwaway fixture repos,
// one fresh repo per test (tests mutate refs, so shared state would
// couple ordering).
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { toolScript } from "./harness/run-tool.ts";

const roots: string[] = [];

function gitOut(repo: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function run(repo: string, args: string[]): { status: number; out: string } {
  const r = spawnSync("node", [toolScript("git-merge-into"), ...args], {
    encoding: "utf8",
    cwd: repo,
    env: process.env as Record<string, string>,
    input: "",
  });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

/** A fresh fixture: main at A; feature at A+B; HEAD on a neutral third branch
 * so tests can target main or feature without tripping the checked-out guard. */
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "merge-into-"));
  roots.push(root);
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  gitOut(repo, "init", "-q", "-b", "main");
  gitOut(repo, "config", "user.email", "t@t.com");
  gitOut(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "f.txt"), "A\n");
  gitOut(repo, "add", "f.txt");
  gitOut(repo, "commit", "-q", "-m", "A");
  gitOut(repo, "checkout", "-q", "-b", "feature");
  writeFileSync(join(repo, "g.txt"), "B\n");
  gitOut(repo, "add", "g.txt");
  gitOut(repo, "commit", "-q", "-m", "B");
  gitOut(repo, "checkout", "-q", "-b", "work");
  return repo;
}

afterEach(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  roots.length = 0;
});

describe("git-merge-into", () => {
  it("fast-forwards an existing target without checkout", () => {
    const repo = fixture();
    const r = run(repo, ["main", "feature"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("fast-forwarded");
    expect(gitOut(repo, "rev-parse", "main").trim()).toBe(gitOut(repo, "rev-parse", "feature").trim());
    expect(gitOut(repo, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("work");
  });

  it("source defaults to the current branch", () => {
    const repo = fixture();
    gitOut(repo, "checkout", "-q", "feature");
    const r = run(repo, ["main"]);
    expect(r.status).toBe(0);
    expect(gitOut(repo, "rev-parse", "main").trim()).toBe(gitOut(repo, "rev-parse", "feature").trim());
  });

  it("refuses a missing target branch instead of creating it", () => {
    const repo = fixture();
    const r = run(repo, ["no-such-branch"]);
    expect(r.status).toBe(EXIT_MISUSE);
    expect(r.out).toContain("does not exist");
    const probe = spawnSync("git", ["-C", repo, "rev-parse", "--verify", "--quiet", "refs/heads/no-such-branch"], {
      encoding: "utf8",
    });
    expect(probe.status).not.toBe(0);
  });

  it("--create makes the target at source's commit", () => {
    const repo = fixture();
    const r = run(repo, ["fresh", "--create"]);
    expect(r.status).toBe(0);
    expect(gitOut(repo, "rev-parse", "fresh").trim()).toBe(gitOut(repo, "rev-parse", "feature").trim());
  });

  it("refuses a diverged target with guidance, never forcing", () => {
    const repo = fixture();
    // Diverge main: commit C onto main (not the neutral work branch).
    gitOut(repo, "checkout", "-q", "main");
    writeFileSync(join(repo, "h.txt"), "C\n");
    gitOut(repo, "add", "h.txt");
    gitOut(repo, "commit", "-q", "-m", "C");
    gitOut(repo, "checkout", "-q", "work");
    const before = gitOut(repo, "rev-parse", "main").trim();
    const r = run(repo, ["main", "feature"]);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("never force-moves");
    expect(gitOut(repo, "rev-parse", "main").trim()).toBe(before);
  });

  it("refuses the checked-out branch as target", () => {
    const repo = fixture();
    gitOut(repo, "checkout", "-q", "feature");
    const r = run(repo, ["feature", "main"]);
    expect(r.status).toBe(EXIT_MISUSE);
    expect(r.out).toContain("checked-out branch");
  });

  it("refuses a missing source branch", () => {
    const repo = fixture();
    const r = run(repo, ["main", "no-such-source"]);
    expect(r.status).toBe(EXIT_MISUSE);
    expect(r.out).toContain("does not exist");
  });

  it("refuses when target and source are the same", () => {
    const repo = fixture();
    const r = run(repo, ["feature", "feature"]);
    expect(r.status).toBe(EXIT_MISUSE);
    expect(r.out).toContain("cannot fast-forward to itself");
  });

  it("refuses with guidance when HEAD is detached and no source is given", () => {
    const repo = fixture();
    gitOut(repo, "checkout", "-q", "--detach");
    const r = run(repo, ["main"]);
    expect(r.status).toBe(EXIT_MISUSE);
    expect(r.out).toContain("detached");
  });

  it("refuses too many arguments", () => {
    const repo = fixture();
    const r = run(repo, ["a", "b", "c"]);
    expect(r.status).toBe(EXIT_MISUSE);
    expect(r.out).toContain("too many arguments");
  });
});

const EXIT_MISUSE = 2;
