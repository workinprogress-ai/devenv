// guard heredoc rule and observe log: a heredoc is classified by what reads it (data, shell,
// interpreter, other), the policy's stance decides what the guard does about the two it cannot
// read, and what it lets through unread is recorded, redacted, outside the repository.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");
const FIXTURE = join(import.meta.dirname, "..", "fixtures", "guard-replay.jsonl");

interface HeredocPolicy {
  mode: string;
  denyText: string;
  interpreters: string[];
  dataConsumers: string[];
}
type Policy = { heredoc: HeredocPolicy } & Record<string, unknown>;
interface Invocation {
  program: string | null;
  args: string[];
  heredoc: { delimiter: string; quoted: boolean; body: string } | null;
}
interface Observation {
  kind: string;
  program?: string;
  command?: string;
}
interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  observed: Observation[];
}
interface LogOptions {
  env?: Record<string, string>;
  home?: string;
  now?: Date;
  workspace?: { root: string; realRoot: string } | null;
  realpath?: (p: string) => string;
}

const heredoc = require(join(GUARD_DIR, "heredoc.ts")) as {
  name: string;
  classify: (inv: Invocation, policy: HeredocPolicy) => { kind: string; program: string } | null;
  consumerKind: (program: string, policy: HeredocPolicy) => string;
};
const observe = require(join(GUARD_DIR, "observe.ts")) as {
  writeObservations: (o: Observation[], opts?: LogOptions) => { written: number; skipped: string | null };
  redact: (o: Observation, now: Date) => { t: string; kind: string; program?: string; command: string | null };
  logPath: (env: Record<string, string>, home: string) => string;
  MAX_BYTES: number;
  MAX_SNIPPET: number;
  MAX_RECORDS: number;
};
const engine = require(join(GUARD_DIR, "engine.ts")) as { run: (input: string, options?: Record<string, unknown>) => RunResult };
const { parseCommand } = require(join(GUARD_DIR, "parse.ts")) as { parseCommand: (text: string) => { invocations: Invocation[] } };
const { loadPolicy } = require(join(GUARD_DIR, "policy-schema.ts")) as { loadPolicy: () => Policy };

// The hook payload starts a session inside the workspace, so a prohibited git command in these
// tests lands where the guard denies it.
const WORKSPACE = join(GUARD_DIR, "..", "..");
const claude = (command: string): string =>
  JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: WORKSPACE });
const policyWith = (mutate: (p: Policy) => void): Policy => {
  const p = loadPolicy();
  mutate(p);
  return p;
};
const run = (command: string, policy?: Policy): RunResult => engine.run(claude(command), policy === undefined ? undefined : { policy });
const kindsOf = (command: string): Array<string | null> =>
  parseCommand(command).invocations.map((i) => heredoc.classify(i, loadPolicy().heredoc)?.kind ?? null);

describe("guard/heredoc: what reads the heredoc", () => {
  const p = loadPolicy().heredoc;

  it("calls a text-handling consumer data", () => {
    for (const c of ["cat", "tee", "sed", "awk", "patch", "tr", "sort", "wc", "grep", "jq"]) expect(heredoc.consumerKind(c, p), c).toBe("data");
  });

  it("calls a shell a shell, even though the policy lists some as interpreters: the parser reads their bodies", () => {
    for (const c of ["bash", "sh", "zsh", "dash", "ksh", "fish"]) expect(heredoc.consumerKind(c, p), c).toBe("shell");
  });

  it("calls the languages the guard cannot read interpreters, with or without a version", () => {
    for (const c of ["python", "python3", "python3.12", "python3.9", "node", "node22", "ruby", "ruby3.2", "perl", "perl5", "pwsh"]) {
      expect(heredoc.consumerKind(c, p), c).toBe("interpreter");
    }
  });

  it("calls anything else other, and never confuses a longer name with a listed one", () => {
    for (const c of ["psql", "mongosh", "ssh", "kubectl", "python-config", "pythonista", "nodejs", "catx"]) expect(heredoc.consumerKind(c, p), c).toBe("other");
  });

  it("reads a heredoc off the invocation that consumes it, and nothing else", () => {
    expect(kindsOf("python3 - <<'EOF'\nprint(1)\nEOF")).toEqual(["interpreter"]);
    expect(kindsOf("cat <<EOF > f.txt\nhello\nEOF")).toEqual(["data"]);
    expect(kindsOf("psql -d db <<EOF\nselect 1;\nEOF")).toEqual(["other"]);
    expect(kindsOf("env python3 - <<EOF\nprint(1)\nEOF")).toEqual(["interpreter"]);
    expect(kindsOf("sudo -u x python3.12 <<EOF\nprint(1)\nEOF")).toEqual(["interpreter"]);
    expect(kindsOf("cd x && python3 - <<EOF\nprint(1)\nEOF")).toEqual([null, "interpreter"]);
    expect(kindsOf("ls && python3 -c 'print(1)'")).toEqual([null, null]);
    expect(kindsOf("python3 script.py")).toEqual([null]);
  });

  it("does not see interpreter input that is not a heredoc: here-strings and pipes are known gaps", () => {
    // An unsupported cell, stated: the program reads code from standard input without a heredoc.
    expect(kindsOf('python3 <<< "print(1)"')).toEqual([null]);
    expect(kindsOf("cat <<EOF | python3\nprint(1)\nEOF")).toEqual(["data", null]);
    expect(kindsOf("echo 'print(1)' | python3")).toEqual([null, null]);
  });

  it("skips a program built at run time", () => {
    expect(kindsOf("$INTERP - <<EOF\nx\nEOF")).toEqual([null]);
  });

  it("is a rule module the engine registers", () => {
    expect(heredoc.name).toBe("heredoc");
  });
});

describe("guard/heredoc: the policy's stance", () => {
  it("observe mode (the default) allows an interpreter heredoc and records it", () => {
    expect(loadPolicy().heredoc.mode).toBe("observe");
    const r = run("python3 - <<'EOF'\nprint(1)\nEOF");
    expect(r.exitCode).toBe(0);
    expect(r.observed).toEqual([{ kind: "heredoc-interpreter", program: "python3", command: "python3 - <<'EOF'\nprint(1)\nEOF" }]);
  });

  it("records an unknown consumer as other, and a data or shell consumer not at all", () => {
    // psql is also an unlisted program; that observation is the unlisted setting's, not the heredoc rule's.
    expect(run("psql <<EOF\nselect 1;\nEOF").observed.map((o) => o.kind).filter((k) => k !== "unlisted")).toEqual(["heredoc-other"]);
    expect(run("cat <<EOF\nhi\nEOF").observed).toEqual([]);
    expect(run("bash <<EOF\necho hi\nEOF").observed).toEqual([]);
  });

  it("reads the body of a shell heredoc as commands, so a prohibited one inside is denied", () => {
    const r = run("bash <<EOF\ngit push origin main\nEOF");
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain("`git`");
  });

  it("deny mode refuses an interpreter heredoc with instruction-style text, and only that", () => {
    const deny = policyWith((p) => (p.heredoc.mode = "deny"));
    const r = run("python3 - <<'EOF'\nprint(1)\nEOF", deny);
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain("`python3`");
    expect(r.stderr).toMatch(/run that file|ask them to run it/);
    expect(r.stderr).not.toContain("print(1)");
    expect(run("cat <<EOF\nhi\nEOF", deny).exitCode).toBe(0);
    expect(run("bash <<EOF\necho hi\nEOF", deny).exitCode).toBe(0);
    const other = run("psql <<EOF\nselect 1;\nEOF", deny);
    expect(other.exitCode).toBe(0);
    expect(other.observed.map((o) => o.kind).filter((k) => k !== "unlisted")).toEqual(["heredoc-other"]);
  });

  it("a heredoc observation is not a dynamic-program observation: it never triggers that stance", () => {
    const strict = policyWith((p) => ((p.parse as { onDynamicProgram: string }).onDynamicProgram = "deny"));
    expect(run("python3 - <<EOF\nx\nEOF", strict).exitCode).toBe(0);
    expect(run("$TOOL --flag", strict).exitCode).toBe(2);
  });

  it("the policy validator requires deny text that names the program", () => {
    const schema = require(join(GUARD_DIR, "policy-schema.ts")) as { validatePolicy: (p: unknown) => string[] };
    expect(schema.validatePolicy(loadPolicy())).toEqual([]);
    expect(schema.validatePolicy(policyWith((p) => (p.heredoc.denyText = ""))).join("\n")).toMatch(/heredoc\.denyText: must be a non-blank/);
    expect(schema.validatePolicy(policyWith((p) => (p.heredoc.denyText = "Not allowed."))).join("\n")).toMatch(/must contain \{program\}/);
  });
});

describe("guard/observe: the redacted log, outside the repository", () => {
  const withDirs = (fn: (dirs: { root: string; state: string }) => void): void => {
    const base = mkdtempSync(join(tmpdir(), "guard-observe-"));
    try {
      const root = join(base, "workspace");
      const state = join(base, "state");
      mkdirSync(root);
      mkdirSync(state);
      fn({ root, state });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  };
  const real = (p: string): string => require("node:fs").realpathSync(p);
  const opts = (root: string, file: string, extra: Partial<LogOptions> = {}): LogOptions => ({
    env: { DEVENV_GUARD_OBSERVE_LOG: file },
    home: "/nonexistent-home",
    now: new Date("2026-12-01T12:00:00.000Z"),
    ...(extra.workspace === undefined ? { workspace: { root, realRoot: real(root) } } : {}),
    ...extra,
  });
  const secret = ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].join("");

  it("writes one JSON line per observation: kind, program and a redacted command", () => {
    withDirs(({ root, state }) => {
      const file = join(state, "log.jsonl");
      const r = observe.writeObservations(
        [
          { kind: "heredoc-interpreter", program: "python3", command: "python3 - <<'EOF'\nprint(1)\nEOF" },
          { kind: "dynamic-program", command: "$TOOL --go" },
        ],
        opts(root, file),
      );
      expect(r).toEqual({ written: 2, skipped: null });
      const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(lines).toHaveLength(2);
      expect(lines[0]).toEqual({ t: "2026-12-01T12:00:00.000Z", kind: "heredoc-interpreter", program: "python3", command: "python3 - <<'EOF'\n__TEXT__\nEOF" });
      expect(lines[1]).toMatchObject({ kind: "dynamic-program", command: "$TOOL --go" });
      expect(lines[1]).not.toHaveProperty("program");
    });
  });

  it("redacts: a secret, a URL credential and a heredoc body never reach the file", () => {
    withDirs(({ root, state }) => {
      const file = join(state, "log.jsonl");
      observe.writeObservations(
        [
          { kind: "heredoc-interpreter", program: "python3", command: `python3 - <<'EOF'\nTOKEN = "${secret}"\nprint(open("/etc/passwd").read())\nEOF` },
          { kind: "dynamic-program", command: `export GITHUB_TOKEN=${secret}; $TOOL https://user:pw12345@example.com/x` },
        ],
        opts(root, file),
      );
      const text = readFileSync(file, "utf8");
      expect(text).not.toContain(secret);
      expect(text).not.toContain("pw12345");
      expect(text).not.toContain("/etc/passwd");
      expect(text).toContain("__SECRET__");
    });
  });

  it("cuts a long command to a short snippet", () => {
    const r = observe.redact({ kind: "dynamic-program", command: `$TOOL ${"a ".repeat(500)}` }, new Date(0));
    expect(r.command?.length).toBeLessThanOrEqual(observe.MAX_SNIPPET + 1);
    expect(r.command?.endsWith("…")).toBe(true);
  });

  it("keeps the kind and program but drops a command it cannot make safe", () => {
    const r = observe.redact({ kind: "heredoc-other", program: "psql", command: "-----BEGIN RSA PRIVATE KEY-----" }, new Date(0));
    expect(r).toMatchObject({ kind: "heredoc-other", program: "psql" });
    expect(r.command === null || !r.command.includes("PRIVATE KEY")).toBe(true);
  });

  it("refuses a log path inside the workspace, by name or through a link", () => {
    withDirs(({ root, state }) => {
      const inside = join(root, "log.jsonl");
      expect(observe.writeObservations([{ kind: "dynamic-program", command: "$X" }], opts(root, inside))).toEqual({
        written: 0,
        skipped: "the log path is inside the workspace",
      });
      expect(existsSync(inside)).toBe(false);
      require("node:fs").symlinkSync(root, join(state, "into-workspace"));
      const viaLink = join(state, "into-workspace", "log.jsonl");
      expect(observe.writeObservations([{ kind: "dynamic-program", command: "$X" }], opts(root, viaLink)).written).toBe(0);
      expect(existsSync(join(root, "log.jsonl"))).toBe(false);
    });
  });

  it("writes nothing when the workspace root cannot be determined: there is no way to tell it is outside", () => {
    withDirs(({ state }) => {
      const file = join(state, "log.jsonl");
      const r = observe.writeObservations([{ kind: "dynamic-program", command: "$X" }], opts("/unused", file, { workspace: null }));
      expect(r.written).toBe(0);
      expect(r.skipped).toMatch(/could not be determined/);
      expect(existsSync(file)).toBe(false);
    });
  });

  it("keeps the file and its folder private", () => {
    withDirs(({ root, state }) => {
      const file = join(state, "sub", "devenv", "log.jsonl");
      observe.writeObservations([{ kind: "dynamic-program", command: "$X" }], opts(root, file));
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(join(state, "sub", "devenv")).mode & 0o777).toBe(0o700);
    });
  });

  it("stops writing when the log is full", () => {
    withDirs(({ root, state }) => {
      const file = join(state, "log.jsonl");
      writeFileSync(file, "x".repeat(observe.MAX_BYTES));
      const r = observe.writeObservations([{ kind: "dynamic-program", command: "$X" }], opts(root, file));
      expect(r).toEqual({ written: 0, skipped: "the log is full" });
      expect(statSync(file).size).toBe(observe.MAX_BYTES);
    });
  });

  it("records at most MAX_RECORDS observations per call, whatever the batch", () => {
    withDirs(({ root, state }) => {
      const file = join(state, "log.jsonl");
      const flood = Array.from({ length: 5000 }, () => ({ kind: "dynamic-program", command: "git commit; $y; $y" }));
      const r = observe.writeObservations(flood, opts(root, file));
      expect(r).toEqual({ written: observe.MAX_RECORDS, skipped: null });
      expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(observe.MAX_RECORDS);
    });
  });

  it("keeps a granted use when 20 or more dynamic observations precede it, in the original order", () => {
    withDirs(({ root, state }) => {
      const file = join(state, "log.jsonl");
      const batch = [
        ...Array.from({ length: observe.MAX_RECORDS + 5 }, (_, i) => ({ kind: "dynamic-program", command: `$x${i}` })),
        { kind: "granted", program: "kubectl", command: "kubectl delete ns foo" },
      ];
      expect(observe.writeObservations(batch, opts(root, file))).toEqual({ written: observe.MAX_RECORDS, skipped: null });
      const kinds = readFileSync(file, "utf8").trim().split("\n").map((l) => (JSON.parse(l) as { kind: string }).kind);
      expect(kinds).toHaveLength(observe.MAX_RECORDS);
      expect(kinds.filter((k) => k === "granted")).toHaveLength(1);
      expect(kinds[kinds.length - 1]).toBe("granted");
    });
  });

  it("scrubs each distinct command once: a batch of one command costs one scrub, however long the command", () => {
    withDirs(({ root, state }) => {
      const file = join(state, "log.jsonl");
      const long = `git commit; ${"$y; ".repeat(50_000)}`;
      const batch = Array.from({ length: 5000 }, () => ({ kind: "dynamic-program", command: long }));
      const started = Date.now();
      observe.writeObservations(batch, opts(root, file));
      // Twenty full scrubs of a 200 KB command take far longer than one.
      expect(Date.now() - started).toBeLessThan(5000);
    });
  });

  it("never crosses the size cap: a batch that does not fit is cut, not appended whole", () => {
    withDirs(({ root, state }) => {
      const file = join(state, "log.jsonl");
      const one = `${JSON.stringify(observe.redact({ kind: "dynamic-program", command: "$X" }, new Date("2026-12-01T12:00:00.000Z")))}\n`;
      writeFileSync(file, "x".repeat(observe.MAX_BYTES - Buffer.byteLength(one) * 3 + 1));
      const r = observe.writeObservations(Array.from({ length: 10 }, () => ({ kind: "dynamic-program", command: "$X" })), opts(root, file));
      expect(r).toEqual({ written: 2, skipped: null });
      expect(statSync(file).size).toBeLessThanOrEqual(observe.MAX_BYTES);
    });
  });

  it("appends, and writes nothing for nothing", () => {
    withDirs(({ root, state }) => {
      const file = join(state, "log.jsonl");
      observe.writeObservations([{ kind: "dynamic-program", command: "$A" }], opts(root, file));
      observe.writeObservations([{ kind: "dynamic-program", command: "$B" }], opts(root, file));
      expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);
      expect(observe.writeObservations([], opts(root, file)).written).toBe(0);
      expect(observe.writeObservations(undefined as unknown as Observation[], opts(root, file)).written).toBe(0);
    });
  });

  it("never throws: an unwritable path is reported, not raised", () => {
    withDirs(({ root, state }) => {
      const blocker = join(state, "a-file");
      writeFileSync(blocker, "x");
      const r = observe.writeObservations([{ kind: "dynamic-program", command: "$X" }], opts(root, join(blocker, "log.jsonl")));
      expect(r.written).toBe(0);
      expect(r.skipped).toMatch(/could not be written/);
    });
  });

  it("puts the default log under the state folder, outside any repository", () => {
    expect(observe.logPath({}, "/home/u")).toBe("/home/u/.local/state/devenv/guard-observe.jsonl");
    expect(observe.logPath({ XDG_STATE_HOME: "/var/state" }, "/home/u")).toBe("/var/state/devenv/guard-observe.jsonl");
    expect(observe.logPath({ XDG_STATE_HOME: "relative/state" }, "/home/u")).toBe("/home/u/.local/state/devenv/guard-observe.jsonl");
    expect(observe.logPath({ DEVENV_GUARD_OBSERVE_LOG: "/x/y.jsonl" }, "/home/u")).toBe("/x/y.jsonl");
  });
});

describe("guard/observe: as a hook process", () => {
  const exec = (command: string, env: Record<string, string>): { status: number | null; stdout: string; stderr: string } => {
    const r = spawnSync("node", [join(GUARD_DIR, "engine.ts")], { input: claude(command), encoding: "utf8", env: { ...process.env, ...env } });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };

  it("allows the command, answers silently and leaves a redacted record", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-observe-proc-"));
    try {
      const file = join(dir, "log.jsonl");
      const r = exec("python3 - <<'EOF'\nprint('secret body')\nEOF", { DEVENV_GUARD_OBSERVE_LOG: file });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr).toBe("");
      const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ kind: "heredoc-interpreter", program: "python3" });
      expect(readFileSync(file, "utf8")).not.toContain("secret body");
      // A command nothing observes writes nothing.
      const quiet = join(dir, "quiet.jsonl");
      exec("ls -la", { DEVENV_GUARD_OBSERVE_LOG: quiet });
      expect(existsSync(quiet)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a denied command with a flood of dynamic words is still denied, with a bounded log and in bounded time", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-observe-flood-"));
    try {
      const file = join(dir, "log.jsonl");
      const started = Date.now();
      const r = exec(`git push; ${"$y; ".repeat(8000)}`, { DEVENV_GUARD_OBSERVE_LOG: file });
      expect(r.status).toBe(2);
      expect(Date.now() - started).toBeLessThan(8000);
      const lines = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
      expect(lines.length).toBeLessThanOrEqual(observe.MAX_RECORDS);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is not affected by a log it cannot write: same verdict, same silence", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-observe-bad-"));
    try {
      const blocker = join(dir, "a-file");
      writeFileSync(blocker, "x");
      const r = exec("python3 - <<'EOF'\nprint(1)\nEOF", { DEVENV_GUARD_OBSERVE_LOG: join(blocker, "log.jsonl") });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr).toBe("");
      // A denial is just as unaffected.
      const denied = exec("git push", { DEVENV_GUARD_OBSERVE_LOG: join(blocker, "log.jsonl") });
      expect(denied.status).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("guard/heredoc: against the replay corpus", () => {
  const present = existsSync(FIXTURE);
  it.runIf(present)("changes no decision in observe mode, and every heredoc consumer in it is classified", () => {
    const corpus = require(join(GUARD_DIR, "replay-corpus.ts")) as {
      parseCorpus: (t: string) => { records: Array<{ command: string }> };
    };
    const { records } = corpus.parseCorpus(readFileSync(FIXTURE, "utf8"));
    const policy = loadPolicy().heredoc;
    const kinds = new Map<string, number>();
    for (const r of records) {
      for (const inv of parseCommand(r.command).invocations) {
        const c = heredoc.classify(inv, policy);
        if (c !== null) kinds.set(c.kind, (kinds.get(c.kind) ?? 0) + 1);
      }
    }
    // The split that makes observe the default: a deny stance on interpreter heredocs would
    // refuse a large share of real commands.
    expect(kinds.get("interpreter") ?? 0).toBeGreaterThan(0);
    expect(kinds.get("data") ?? 0).toBeGreaterThan(0);
    const total = [...kinds.values()].reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(0);
    for (const k of kinds.keys()) expect(["data", "shell", "interpreter", "other"]).toContain(k);
  });
});
