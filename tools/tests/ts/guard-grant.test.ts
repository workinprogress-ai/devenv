// devenv-guard-grant: the user's tool for opening one prohibited command or form for a bounded time.
// Driven with a fake terminal; the refusal paths are checked to write nothing. The real process
// is run once with no terminal. Every file lives under a temp state home.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGrants } from "../../guard/grants.ts";
import { parseDuration, refusalFor, runGuardGrant as run, type GrantIo } from "../../lib/domain/guard-grant.ts";

const scratch = mkdtempSync(join(tmpdir(), "devenv-guard-grant-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const NOW = Date.now();

/** Drive the tool from a command line as the entry would parse it: flags aside, the rest are words. */
function runGuardGrant(argv: string[], io: GrantIo): number {
  const flags = argv.filter((a) => a.startsWith("--"));
  return run({ list: flags.includes("--list"), revoke: flags.includes("--revoke"), words: argv.filter((a) => !a.startsWith("--")) }, io);
}

interface Fake {
  io: GrantIo;
  out: string[];
  err: string[];
  asked: string[];
}
function fake(opts: { terminal?: boolean; answer?: string | null; unlisted?: "allow" | "deny" } = {}): Fake {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const file = join(mkdtempSync(join(scratch, "state-")), "devenv", "guard-grants.json");
  return {
    out,
    err,
    asked,
    io: {
      hasTerminal: () => opts.terminal !== false,
      ask: (p) => {
        asked.push(p);
        return opts.answer === undefined ? null : opts.answer;
      },
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      now: () => NOW,
      file,
      unlistedMode: () => opts.unlisted ?? "allow",
    },
  };
}
const nothingWritten = (f: Fake): void => {
  expect(existsSync(f.io.file)).toBe(false);
};

describe("devenv-guard-grant: the duration", () => {
  it("reads seconds, minutes and hours, and nothing else", () => {
    expect(parseDuration("90s")).toBe(90);
    expect(parseDuration("30m")).toBe(1800);
    expect(parseDuration("2h")).toBe(7200);
    for (const w of ["30", "m", "1.5h", "-5m", "1d", "kubectl", ""]) expect(parseDuration(w), w).toBeNull();
  });
});

describe("devenv-guard-grant: what may be granted", () => {
  it("a prohibited, grantable command may, and so may one declared form of it", () => {
    expect(refusalFor("kubectl")).toBeNull();
    expect(refusalFor("az pipelines")).toBeNull();
  });

  it("refuses a command the descriptors do not declare, and one that is not prohibited", () => {
    expect(refusalFor("no-such-command")).toMatch(/not declared/);
    expect(refusalFor("cowsay")).toMatch(/not declared/);
    expect(refusalFor("az")).toMatch(/not prohibited/);
    expect(refusalFor("git status")).toMatch(/not prohibited/);
    expect(refusalFor("kubectl get")).toMatch(/not prohibited|not a declared form/);
  });

  it("refuses a restricted command and names the skill that licenses it", () => {
    expect(refusalFor("repo-commit")).toMatch(/not prohibited \(it resolves to restricted\).*devenv-commit/);
  });

  it("opens one declared flag of a command, and only that flag", () => {
    expect(refusalFor("pr-merge --self-approve")).toBeNull();
    expect(refusalFor("lint-skills --reset-always-on")).toBeNull();
    expect(refusalFor("pr-merge")).toMatch(/not prohibited/);
    expect(refusalFor("pr-merge --force")).toMatch(/not prohibited|not a declared form/);
    expect(refusalFor("pr-merge --self-approve --force")).toMatch(/not a declared form|form that refuses it/);
  });

  it("opens an unlisted program only while the setting refuses it", () => {
    expect(refusalFor("cowsay", "deny")).toBeNull();
    expect(refusalFor("cowsay", "allow")).toMatch(/runs without a grant/);
    // Only a bare program name: not a builtin, not a form of an undeclared command.
    expect(refusalFor("cd", "deny")).toMatch(/not declared/);
    expect(refusalFor("cowsay say", "deny")).toMatch(/not declared/);
  });

  it("refuses a command that is not grantable", () => {
    expect(refusalFor("git")).toMatch(/not grantable/);
  });

  it("refuses a unit that is not exactly what the descriptors refuse", () => {
    expect(refusalFor("az pipelines run")).toMatch(/form that refuses it is 'az pipelines'/);
    expect(refusalFor("kubectl delete")).toMatch(/not a declared form/);
  });
});

describe("devenv-guard-grant: opening a unit", () => {
  it("writes the grant only after the unit is typed back, default thirty minutes", () => {
    const f = fake({ answer: "kubectl" });
    expect(runGuardGrant(["kubectl"], f.io)).toBe(0);
    expect(readGrants(f.io.file, NOW)).toEqual([{ unit: "kubectl", expiresAt: NOW + 30 * 60_000 }]);
    expect(f.asked).toHaveLength(1);
    expect(f.asked[0]).toContain("'kubectl' for 30m");
    expect(f.out.join("")).toContain("granted: kubectl until");
  });

  it("takes a form as one word or as separate words, and a duration", () => {
    for (const argv of [["az pipelines", "2h"], ["az", "pipelines", "2h"]]) {
      const f = fake({ answer: "az pipelines" });
      expect(runGuardGrant(argv, f.io), argv.join(" ")).toBe(0);
      expect(readGrants(f.io.file, NOW)).toEqual([{ unit: "az pipelines", expiresAt: NOW + 7200_000 }]);
      expect(f.asked[0]).toContain("for 2h");
    }
  });

  it("every refusal writes nothing", () => {
    const cases: Array<[string, string[], Parameters<typeof fake>[0], number]> = [
      ["no terminal", ["kubectl"], { terminal: false, answer: "kubectl" }, 1],
      ["no answer", ["kubectl"], { answer: null }, 1],
      ["a wrong answer", ["kubectl"], { answer: "yes" }, 1],
      ["an empty answer", ["kubectl"], { answer: "" }, 1],
      ["a different unit typed", ["kubectl"], { answer: "helm" }, 1],
      ["not grantable", ["git"], { answer: "git" }, 1],
      ["not prohibited", ["ls"], { answer: "ls" }, 1],
      ["over the ceiling", ["kubectl", "5h"], { answer: "kubectl" }, 2],
      ["a zero duration", ["kubectl", "0m"], { answer: "kubectl" }, 2],
      ["no unit", [], { answer: "x" }, 2],
      ["only a duration", ["30m"], { answer: "x" }, 2],
      ["a wildcard", ["*"], { answer: "*" }, 2],
    ];
    for (const [label, argv, opts, code] of cases) {
      const f = fake(opts);
      expect(runGuardGrant(argv, f.io), label).toBe(code);
      nothingWritten(f);
    }
  });

  it("without a terminal it asks nothing and says why", () => {
    const f = fake({ terminal: false });
    runGuardGrant(["kubectl"], f.io);
    expect(f.asked).toEqual([]);
    expect(f.err.join("")).toMatch(/needs a terminal/);
  });

  it("the ceiling itself is allowed", () => {
    const f = fake({ answer: "kubectl" });
    expect(runGuardGrant(["kubectl", "4h"], f.io)).toBe(0);
  });
});

describe("devenv-guard-grant: --list and --revoke", () => {
  it("lists what is in force, with no terminal needed", () => {
    const f = fake({ answer: "kubectl" });
    expect(runGuardGrant(["--list"], f.io)).toBe(0);
    expect(f.out.join("")).toBe("no grants in force\n");
    runGuardGrant(["kubectl"], f.io);
    f.out.length = 0;
    const g = { ...f.io, hasTerminal: () => false };
    expect(runGuardGrant(["--list"], g)).toBe(0);
    expect(f.out.join("")).toMatch(/^kubectl\texpires .* \(in 30m\)\n$/);
  });

  it("revokes one unit and says when there was none", () => {
    const f = fake({ answer: "kubectl" });
    runGuardGrant(["kubectl"], f.io);
    f.out.length = 0;
    expect(runGuardGrant(["--revoke", "kubectl"], f.io)).toBe(0);
    expect(f.out.join("")).toBe("revoked: kubectl\n");
    expect(readGrants(f.io.file, NOW)).toEqual([]);
    f.out.length = 0;
    expect(runGuardGrant(["--revoke", "kubectl"], f.io)).toBe(0);
    expect(f.out.join("")).toBe("no grant for 'kubectl'\n");
  });

  it("refuses mixed or incomplete use", () => {
    expect(runGuardGrant(["--list", "kubectl"], fake().io)).toBe(2);
    expect(runGuardGrant(["--revoke"], fake().io)).toBe(2);
    expect(runGuardGrant(["--list", "--revoke", "x"], fake().io)).toBe(2);
  });

});

describe("devenv-guard-grant: the real process", () => {
  const tool = join(import.meta.dirname, "..", "..", "ts", "devenv-guard-grant.ts");

  it("prints usage on --help, and refuses an unknown option with exit 2", () => {
    const help = spawnSync(process.execPath, [tool, "--help"], { encoding: "utf8" });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("Usage: devenv-guard-grant");
    const bad = spawnSync(process.execPath, [tool, "--yes", "kubectl"], { encoding: "utf8" });
    expect(bad.status).toBe(2);
  });

  it("refuses with no terminal and writes nothing, even when the confirmation is piped in", () => {
    const state = mkdtempSync(join(scratch, "proc-"));
    const r = spawnSync(process.execPath, [tool, "kubectl"], {
      input: "kubectl\n",
      encoding: "utf8",
      env: { ...process.env, XDG_STATE_HOME: state },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/needs a terminal/);
    expect(existsSync(join(state, "devenv", "guard-grants.json"))).toBe(false);
  });

  it("takes a flag word as part of the unit, not as an option", () => {
    const state = mkdtempSync(join(scratch, "proc-"));
    const r = spawnSync(process.execPath, [tool, "pr-merge", "--self-approve", "30m"], { encoding: "utf8", env: { ...process.env, XDG_STATE_HOME: state } });
    // Reaches the terminal check (exit 1), rather than failing as an unknown option (exit 2).
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/needs a terminal/);
  });
});
