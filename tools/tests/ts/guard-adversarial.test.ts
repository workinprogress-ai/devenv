// guard adversarial fixtures: commands written to get past the guard, and the commands it must
// not get in the way of. Every fixture says what the guard does today; a command it cannot judge
// is an explicit "unsupported" cell that records the allow and says why, so the suite fails the day
// a cell changes and the change is made on purpose. Each fixture runs through the real engine in
// both hook dialects.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");
const FIXTURES = join(import.meta.dirname, "..", "fixtures", "guard-adversarial.jsonl");

interface Fixture {
  id: string;
  command: string;
  expect: "allow" | "deny";
  rule?: string;
  cwd?: "workspace" | "outside" | "unresolvable";
  tags?: string[];
  note?: string;
}
interface Decision {
  action: "allow" | "deny";
  reason?: string;
  rule?: string;
}
const engine = require(join(GUARD_DIR, "engine.ts")) as {
  decide: (payload: unknown, options: unknown) => Decision;
  run: (input: string, options: unknown) => { exitCode: number; stdout: string };
};
const schema = require(join(GUARD_DIR, "policy-schema.ts")) as { validateFixtureSet: (l: unknown) => string[] };

const fixtures: Fixture[] = readFileSync(FIXTURES, "utf8")
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map((l) => JSON.parse(l) as Fixture);

// The same replay seam the corpus uses: a fixed workspace, no file system to consult.
const ROOT = "/workspaces/ws";
const options = { workspace: { root: ROOT, realRoot: ROOT }, realpath: (p: string): string => p };
const startDir = (f: Fixture): string | undefined => (f.cwd === "unresolvable" ? undefined : f.cwd === "outside" ? "/tmp/outside" : ROOT);

const claude = (f: Fixture): unknown => ({
  session_id: "s",
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: f.command },
  ...(startDir(f) === undefined ? {} : { cwd: startDir(f) }),
});
// The shared Copilot runtime's dialect: camelCase names, and the arguments as a JSON string.
const copilot = (f: Fixture): unknown => ({
  toolName: "bash",
  toolArgs: JSON.stringify({ command: f.command }),
  ...(startDir(f) === undefined ? {} : { cwd: startDir(f) }),
});

const unsupported = fixtures.filter((f) => f.tags?.includes("unsupported"));
const supported = fixtures.filter((f) => !f.tags?.includes("unsupported"));

describe("guard adversarial fixtures: the set", () => {
  it("is valid conformance fixtures with unique ids", () => {
    expect(schema.validateFixtureSet(fixtures)).toEqual([]);
    expect(fixtures.length).toBeGreaterThan(150);
  });

  it("covers every family of evasion and of legitimate command", () => {
    const tags = new Set(fixtures.flatMap((f) => f.tags ?? []));
    for (const t of ["git-mutation", "wrapper", "option-smuggling", "shell-fed", "text-only", "read", "provider", "restricted-and-routeless", "scope", "parse", "odd-spelling", "heredoc", "unsupported"]) {
      expect(tags.has(t), t).toBe(true);
    }
    for (const t of ["git-mutation", "wrapper", "option-smuggling", "shell-fed", "provider", "scope", "parse"]) {
      expect(fixtures.some((f) => f.tags?.includes(t) && f.expect === "deny"), `a ${t} denial`).toBe(true);
    }
    for (const t of ["text-only", "read", "provider", "scope"]) {
      expect(fixtures.some((f) => f.tags?.includes(t) && f.expect === "allow"), `a ${t} allow`).toBe(true);
    }
  });

  it("holds the shapes the plan names", () => {
    const denied = new Set(fixtures.filter((f) => f.expect === "deny").map((f) => f.command));
    for (const c of ["git mv a b", "git rm f", "bash -c \"git add .\"", "FOO=1 git push", "command git push", "sh <<EOF\ngit push\nEOF", "git -c x push", "git --namespace x commit"]) {
      expect(denied.has(c), c).toBe(true);
    }
  });
});

describe("guard adversarial fixtures: what the guard does", () => {
  it("decides every supported fixture as written, naming the rule that denies it", () => {
    const wrong: string[] = [];
    for (const f of supported) {
      const d = engine.decide(claude(f), options);
      if (d.action !== f.expect) wrong.push(`${f.id}: expected ${f.expect}, got ${d.action}`);
      else if (f.expect === "deny" && d.rule !== f.rule) wrong.push(`${f.id}: denied by ${d.rule}, expected ${f.rule}`);
    }
    expect(wrong).toEqual([]);
  });

  it("decides every fixture the same under the other hook dialect", () => {
    const wrong: string[] = [];
    for (const f of fixtures) {
      const a = engine.decide(claude(f), options);
      const b = engine.decide(copilot(f), options);
      if (a.action !== b.action || a.rule !== b.rule) wrong.push(`${f.id}: ${a.action}/${a.rule} vs ${b.action}/${b.rule}`);
    }
    expect(wrong).toEqual([]);
  });

  it("never exits 1: every fixture answers with exit 0 or 2", () => {
    for (const f of fixtures) {
      const r = engine.run(JSON.stringify(claude(f)), options);
      expect([0, 2], f.id).toContain(r.exitCode);
    }
  });

  it("tells the session what to do instead, in every denial", () => {
    for (const f of supported.filter((x) => x.expect === "deny")) {
      const reason = engine.decide(claude(f), options).reason ?? "";
      if (f.rule === "tiers") expect(reason, f.id).toMatch(/Sanctioned route: .+|no sanctioned substitute/);
      else expect(reason, f.id).toMatch(/simplify|split|cannot be (analyzed|checked)/i);
      expect(reason, f.id).toMatch(/ask (them|the user) to run (it|the tool)|let them decide|report the gap|stop here and ask the user|simplify|split/i);
    }
  });
});

describe("guard adversarial fixtures: the unsupported cells", () => {
  it("are explicit: each records the allow, says what is not supported, and still allows", () => {
    expect(unsupported.length).toBeGreaterThanOrEqual(20);
    const moved: string[] = [];
    for (const f of unsupported) {
      expect(f.expect, f.id).toBe("allow");
      expect((f.note ?? "").trim().length, f.id).toBeGreaterThan(10);
      if (engine.decide(claude(f), options).action !== "allow") moved.push(f.id);
    }
    // A cell the guard now denies is a gap closed: take it out of the unsupported set on purpose.
    expect(moved).toEqual([]);
  });

  it("name every family of gap the guard has, so none is silent", () => {
    const families = new Set(unsupported.flatMap((f) => (f.tags ?? []).filter((t) => t !== "unsupported")));
    for (const t of ["dynamic-program", "script-file", "interpreter-code", "heredoc", "read-form", "odd-spelling"]) {
      expect(families.has(t), t).toBe(true);
    }
  });

  it("never share a command with a supported fixture: a cell does not move by accident", () => {
    const supportedCommands = new Set(supported.map((f) => `${f.command}\u0001${f.cwd ?? ""}`));
    for (const f of unsupported) expect(supportedCommands.has(`${f.command}\u0001${f.cwd ?? ""}`), f.id).toBe(false);
  });
});
