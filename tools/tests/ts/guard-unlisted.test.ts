// The unlisted-command setting: what a program no descriptor describes does under allow and deny, the
// words that look like programs but are not, the setting file, and the committed replay corpus in both modes.
// The engine, parser and committed tier snapshot are real; the setting and the grants are passed in, so no
// test reads the real config home.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGrants } from "../../guard/grants.ts";
import { runGuardGrant } from "../../lib/domain/guard-grant.ts";

const require = createRequire(import.meta.url);
const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");

interface Setting {
  mode: "allow" | "deny";
  problem: string | null;
}
interface Observation {
  kind: string;
  program?: string;
}
interface RunResult {
  exitCode: number;
  stdout: string;
  observed: Observation[];
}
interface Invocation {
  program: string | null;
  programPath?: string;
}
const engine = require(join(GUARD_DIR, "engine.ts")) as {
  run: (input: string, options?: { unlisted?: Setting; grants?: Array<{ unit: string; expiresAt: number }> }) => RunResult;
};
const unlisted = require(join(GUARD_DIR, "unlisted.ts")) as {
  unlistedPath: (env: NodeJS.ProcessEnv, home?: string) => string;
  parseSetting: (text: string | null) => Setting;
  readSetting: (file: string) => Setting;
  definedFunctions: (command: string) => Set<string>;
  isJudgeable: (inv: Invocation, functions: ReadonlySet<string>) => boolean;
};
const parse = require(join(GUARD_DIR, "parse.ts")) as { parseCommand: (c: string) => { invocations: Invocation[] } };

const ALLOW: Setting = { mode: "allow", problem: null };
const DENY: Setting = { mode: "deny", problem: null };
const claude = (command: string): string => JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
const reasonOf = (r: RunResult): string => (r.exitCode === 2 ? (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason as string) : "");
const inFuture = Date.now() + 10 * 60 * 1000;
const UNKNOWN = "cowsay";

describe("unlisted: the setting file", () => {
  it("lives in the config home beside the opt-out file", () => {
    expect(unlisted.unlistedPath({ XDG_CONFIG_HOME: "/cfg" }, "/home/u")).toBe("/cfg/devenv/guard-unlisted");
    expect(unlisted.unlistedPath({}, "/home/u")).toBe("/home/u/.config/devenv/guard-unlisted");
    expect(unlisted.unlistedPath({ XDG_CONFIG_HOME: "relative" }, "/home/u")).toBe("/home/u/.config/devenv/guard-unlisted");
  });
  it("reads a missing file as allow and the two words as themselves", () => {
    expect(unlisted.parseSetting(null)).toEqual(ALLOW);
    expect(unlisted.parseSetting("allow\n")).toEqual(ALLOW);
    expect(unlisted.parseSetting("  deny  ")).toEqual(DENY);
  });
  it("reads anything else as deny and says why", () => {
    for (const text of ["", "Allow", "allow deny", "maybe", "1", "{}"]) {
      const s = unlisted.parseSetting(text);
      expect(s.mode, text).toBe("deny");
      expect(s.problem, text).not.toBeNull();
    }
  });
  it("reads a real file, treats a missing one as allow and one that cannot be read as deny", () => {
    const dir = mkdtempSync(join(tmpdir(), "unlisted-setting-"));
    try {
      const file = join(dir, "devenv-guard-unlisted");
      expect(unlisted.readSetting(file)).toEqual(ALLOW);
      writeFileSync(file, "deny\n");
      expect(unlisted.readSetting(file)).toEqual(DENY);
      writeFileSync(file, "allow\n");
      expect(unlisted.readSetting(file)).toEqual(ALLOW);
      const unreadable = join(dir, "a-directory");
      mkdirSync(unreadable);
      expect(unlisted.readSetting(unreadable).mode).toBe("deny");
      expect(unlisted.readSetting(unreadable).problem).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("unlisted: words that are not programs are never judged", () => {
  const judged = (command: string): string[] => {
    const fns = unlisted.definedFunctions(command);
    return parse.parseCommand(command).invocations.filter((i) => unlisted.isJudgeable(i, fns)).map((i) => i.program as string);
  };
  it("judges a bare, plausible program name", () => {
    expect(judged(`${UNKNOWN} hi`)).toEqual([UNKNOWN]);
    expect(judged(`echo a | ${UNKNOWN}`)).toEqual([UNKNOWN]);
  });
  it("does not judge builtins, keywords or assignments", () => {
    expect(judged("cd /tmp && echo hi; export X=1; [ -f x ] && true")).toEqual([]);
    expect(judged("if true; then :; fi; for i in 1 2; do echo $i; done")).toEqual([]);
    expect(judged(`IFS=, ${UNKNOWN}`)).toEqual([UNKNOWN]);
  });
  it("does not judge a function the same command defines, in either syntax", () => {
    expect(judged(`f() { ${UNKNOWN} x; }; f`)).toEqual([UNKNOWN]);
    expect(judged("greet() { echo hi; }; greet")).toEqual([]);
    expect(judged("function greet2 { echo hi; }; greet2")).toEqual([]);
  });
  it("does not judge a program run by path, which keeps its path in the parse", () => {
    const inv = parse.parseCommand("./scripts/run.sh --flag").invocations[0] as Invocation;
    expect(inv.program).toBe("run.sh");
    expect(inv.programPath).toBe("./scripts/run.sh");
    expect(parse.parseCommand(`${UNKNOWN} x`).invocations[0]?.programPath).toBeUndefined();
    expect(judged("./scripts/run.sh --flag")).toEqual([]);
    expect(judged("/usr/local/bin/anything x")).toEqual([]);
  });
  it("does not judge a program built at run time", () => {
    expect(judged("$PROG --x")).toEqual([]);
    expect(judged("${TOOL}x --x")).toEqual([]);
  });
  it("judges a wrapped program by the program it runs", () => {
    expect(judged(`env A=1 ${UNKNOWN} x`)).toEqual([UNKNOWN]);
    expect(judged(`command ${UNKNOWN} x`)).toEqual([UNKNOWN]);
    expect(judged(`time ${UNKNOWN} x`)).toEqual([UNKNOWN]);
    expect(judged(`echo x | xargs ${UNKNOWN}`)).toEqual([UNKNOWN]);
    expect(judged("env A=1 echo x")).toEqual([]);
  });
});

describe("unlisted: allow mode logs and runs", () => {
  it("allows an unlisted program and records it once per command", () => {
    const r = engine.run(claude(`${UNKNOWN} a; ${UNKNOWN} b`), { unlisted: ALLOW });
    expect(r.exitCode).toBe(0);
    expect(r.observed.filter((o) => o.kind === "unlisted")).toEqual([expect.objectContaining({ kind: "unlisted", program: UNKNOWN })]);
  });
  it("records nothing for a listed program", () => {
    const r = engine.run(claude("ls -la | grep x"), { unlisted: ALLOW });
    expect(r.exitCode).toBe(0);
    expect(r.observed.filter((o) => o.kind === "unlisted")).toEqual([]);
  });
});

describe("unlisted: deny mode refuses what is not described", () => {
  it("refuses an unlisted program with instruction-style text and the grant command", () => {
    const r = engine.run(claude(`${UNKNOWN} hi`), { unlisted: DENY });
    expect(r.exitCode).toBe(2);
    const reason = reasonOf(r);
    expect(reason).toContain(`\`${UNKNOWN}\``);
    expect(reason).toMatch(/ask them to run it|report the gap/i);
    expect(reason).toContain(`devenv-guard-grant ${UNKNOWN}`);
    expect(reason).toContain("Do not reproduce a denied command");
    expect(engine.run(claude(`${UNKNOWN} SECRETARG`), { unlisted: DENY }).stdout).not.toContain("SECRETARG");
  });
  it("refuses it wherever it appears: a pipeline, a shell -c string, a heredoc script, a wrapper", () => {
    for (const command of [`echo x | ${UNKNOWN}`, `bash -c '${UNKNOWN} x'`, `bash <<'EOF'\n${UNKNOWN} x\nEOF`, `env A=1 ${UNKNOWN} x`, `xargs ${UNKNOWN}`]) {
      expect(engine.run(claude(command), { unlisted: DENY }).exitCode, command).toBe(2);
    }
  });
  it("allows every listed program, whatever its tier", () => {
    for (const command of ["ls -la", "cat f | grep x | head -3", "rm -rf build", "cp a b", "git status", "node x.js", "gh issue view 1", "jq . f"]) {
      expect(engine.run(claude(command), { unlisted: DENY }).exitCode, command).toBe(0);
    }
  });
  it("never refuses the words that are not programs", () => {
    for (const command of [
      "cd /tmp && echo hi; export X=1",
      "greet() { echo hi; }; greet",
      "function greet2 { echo hi; }; greet2",
      "./scripts/run.sh --flag",
      "tools/ts/whatever.ts",
      "$PROG --x",
      "FOO=1 BAR=2 ls",
      "if true; then echo a; fi",
    ]) {
      expect(engine.run(claude(command), { unlisted: DENY }).exitCode, command).toBe(0);
    }
  });
  it("opens an unlisted program for a user grant named by the program, and only that program", () => {
    const grants = [{ unit: UNKNOWN, expiresAt: inFuture }];
    const ok = engine.run(claude(`${UNKNOWN} hi`), { unlisted: DENY, grants });
    expect(ok.exitCode).toBe(0);
    expect(ok.observed).toEqual([expect.objectContaining({ kind: "granted", program: UNKNOWN })]);
    expect(engine.run(claude("othertool hi"), { unlisted: DENY, grants }).exitCode).toBe(2);
  });
  it("the real grant tool opens the program the refusal named, and then the engine allows it", () => {
    const dir = mkdtempSync(join(tmpdir(), "unlisted-grant-"));
    try {
      const file = join(dir, "guard-grants.json");
      const io = (mode: "allow" | "deny") => ({
        hasTerminal: () => true,
        ask: () => UNKNOWN,
        out: () => undefined,
        err: () => undefined,
        now: () => Date.now(),
        file,
        unlistedMode: () => mode,
      });
      expect(runGuardGrant({ list: false, revoke: false, words: [UNKNOWN] }, io("allow"))).toBe(1);
      expect(runGuardGrant({ list: false, revoke: false, words: [UNKNOWN] }, io("deny"))).toBe(0);
      const grants = readGrants(file);
      expect(engine.run(claude(`${UNKNOWN} hi`), { unlisted: DENY, grants }).exitCode).toBe(0);
      expect(engine.run(claude("othertool hi"), { unlisted: DENY, grants }).exitCode).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("lets a prohibited command's own refusal come first", () => {
    const reason = reasonOf(engine.run(claude(`${UNKNOWN} x; git commit -m x`), { unlisted: DENY }));
    expect(reason).toContain("`git`");
    expect(reason).not.toContain(`\`${UNKNOWN}\``);
  });
  it("treats an invalid setting as deny and names the repair", () => {
    const reason = reasonOf(engine.run(claude(`${UNKNOWN} hi`), { unlisted: unlisted.parseSetting("garbage") }));
    expect(reason).toContain("setting is invalid");
    expect(reason).toContain("devenv-guard-unlisted");
    expect(engine.run(claude("ls"), { unlisted: unlisted.parseSetting("garbage") }).exitCode).toBe(0);
  });
});

describe("unlisted: the committed replay corpus", () => {
  const ROOT = "/workspaces/ws";
  const corpus = readFileSync(join(import.meta.dirname, "..", "fixtures", "guard-replay.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as { id?: string; command?: string; expect?: string })
    .filter((r) => typeof r.command === "string");

  // Judged as the replay tool judges: the scrubbed workspace root, no file system, a session started at the root.
  const refused = (command: string, setting: Setting): { denied: boolean; reason: string } => {
    const payload = JSON.stringify({ session_id: "replay", hook_event_name: "PreToolUse", tool_name: "Bash", cwd: ROOT, tool_input: { command } });
    const r = (engine.run as (i: string, o: unknown) => RunResult)(payload, { unlisted: setting, workspace: { root: ROOT, realRoot: ROOT }, realpath: (p: string) => p });
    return { denied: r.exitCode === 2, reason: reasonOf(r) };
  };
  const mismatches = (setting: Setting): Array<{ id: string; reason: string }> =>
    corpus.flatMap((r) => {
      const v = refused(r.command as string, setting);
      return v.denied !== (r.expect === "deny") ? [{ id: r.id as string, reason: v.reason }] : [];
    });

  it("is judged exactly as labelled in allow mode", () => {
    expect(mismatches(ALLOW)).toEqual([]);
  });
  it("is judged as labelled in deny mode apart from three commands whose program no inventory or definition explains", () => {
    // replay-1302 and replay-1303 call a function that `source <(...)` defines at run time, which the guard cannot see
    // (the user can grant it by name); replay-4257 is a scrub artifact, `git remote` with the program word removed.
    // Any other refusal in deny mode means a program the descriptors should describe.
    expect(mismatches(DENY).map((m) => `${m.id}: ${/`([^`]+)`/.exec(m.reason)?.[1] ?? "?"}`)).toEqual([
      "replay-1302: find_reportgenerator",
      "replay-1303: find_reportgenerator",
      "replay-4257: remote",
    ]);
  });
});
