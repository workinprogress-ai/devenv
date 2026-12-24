// guard policy data: the committed tools/guard/policy.json must satisfy the
// schema, and the validator must reject each way the data can be wrong. The
// conformance fixture format is validated here too, since every later guard
// suite is written in it.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");
const schema = require(join(GUARD_DIR, "policy-schema.ts")) as {
  validatePolicy: (p: unknown) => string[];
  validateFixture: (f: unknown) => string[];
  validateFixtureSet: (list: unknown) => string[];
  loadPolicy: (path?: string) => unknown;
  EXPECTATIONS: readonly string[];
  RULES: readonly string[];
  CWD_KINDS: readonly string[];
};

type Policy = {
  schema: number;
  tiers: { denyText: string; denyTextNoRoute: string };
  parse: { onProblem: string; problemDenyText: string; onDynamicProgram: string; dynamicDenyText: string };
  scope: { workspaceRoot: string; outsideWorkspace: string; unresolvableTarget: string; insideSubpaths: string[] };
  heredoc: { mode: string; interpreters: string[]; dataConsumers: string[] };
  standIns: { refuse: string | string[] };
};

function committed(): Policy {
  return JSON.parse(readFileSync(join(GUARD_DIR, "policy.json"), "utf8"));
}

/** Mutate a deep copy of the committed policy and return the validator's errors. */
function errorsAfter(mutate: (p: Policy) => void): string[] {
  const p = committed();
  mutate(p);
  return schema.validatePolicy(p);
}

describe("guard/policy.json", () => {
  it("satisfies the schema", () => {
    expect(schema.validatePolicy(committed())).toEqual([]);
  });

  it("loads through loadPolicy", () => {
    expect(schema.validatePolicy(schema.loadPolicy())).toEqual([]);
  });

  it("holds no command list of its own: classification comes from the tier snapshot", () => {
    const keys = Object.keys(committed());
    expect(keys).not.toContain("provider");
    expect(keys).not.toContain("git");
    expect(keys).toContain("tiers");
  });

  it("encodes the frozen scope rulings", () => {
    expect(committed().scope).toEqual({
      workspaceRoot: "derived",
      outsideWorkspace: "allow",
      unresolvableTarget: "inside",
      insideSubpaths: ["tmp"],
    });
  });

  it("allows what it cannot parse, and allows, while observing, a program it cannot resolve", () => {
    expect(committed().parse.onProblem).toBe("allow");
    expect(committed().parse.onDynamicProgram).toBe("allow");
    expect(committed().parse.problemDenyText).toMatch(/simplify|split/i);
    expect(committed().parse.dynamicDenyText).toMatch(/program name/i);
  });

  it("starts the heredoc rule in observe mode", () => {
    expect(committed().heredoc.mode).toBe("observe");
  });

  it("starts the stand-ins without refusing anything", () => {
    expect(committed().standIns.refuse).toEqual([]);
  });

  it("lets the stand-ins refuse for named programs or for all of them", () => {
    expect(errorsAfter((p) => (p.standIns.refuse = ["git"]))).toEqual([]);
    expect(errorsAfter((p) => (p.standIns.refuse = "all"))).toEqual([]);
  });

  it("owns the deny wording as templates the descriptor's route is poured into", () => {
    const t = committed().tiers;
    expect(t.denyText).toContain("{program}");
    expect(t.denyText).toContain("{route}");
    expect(t.denyTextNoRoute).toContain("{program}");
    expect(t.denyTextNoRoute).not.toContain("{route}");
    // Instruction-style: it says what to do, and stays provider-neutral.
    expect(t.denyText).toMatch(/ask them to run it|report the gap/i);
    expect(t.denyText + t.denyTextNoRoute).not.toMatch(/\b(gh|glab|az|tea|bb|github|gitlab|azure|bitbucket)\b/i);
  });

  describe("rejects bad data", () => {
    const cases: Array<[string, (p: Policy) => void, RegExp]> = [
      ["wrong schema version", (p) => (p.schema = 2), /schema/],
      ["a missing tiers section", (p) => delete (p as Partial<Policy>).tiers, /tiers/],
      ["blank tiers deny text", (p) => (p.tiers.denyText = "  "), /tiers\.denyText/],
      ["a tiers deny text without the program", (p) => (p.tiers.denyText = "Not allowed. Route: {route}."), /\{program\}/],
      ["a tiers deny text without the route", (p) => (p.tiers.denyText = "`{program}` is not allowed."), /\{route\}/],
      ["blank tiers no-route deny text", (p) => (p.tiers.denyTextNoRoute = ""), /tiers\.denyTextNoRoute/],
      ["a no-route deny text without the program", (p) => (p.tiers.denyTextNoRoute = "Not allowed."), /denyTextNoRoute: must contain \{program\}/],
      ["a no-route deny text that expects a route", (p) => (p.tiers.denyTextNoRoute = "`{program}` is not allowed; use {route}."), /must not contain \{route\}/],
      ["a leftover provider section (the command lists moved to the tier snapshot)", (p) => ((p as unknown as Record<string, unknown>)["provider"] = {}), /unknown section: provider/],
      ["a leftover git section (the command lists moved to the tier snapshot)", (p) => ((p as unknown as Record<string, unknown>)["git"] = {}), /unknown section: git/],
      ["a missing parse section", (p) => delete (p as Partial<Policy>).parse, /parse/],
      ["an unknown parse stance for problems", (p) => (p.parse.onProblem = "ignore"), /parse\.onProblem/],
      ["an unknown parse stance for dynamic programs", (p) => (p.parse.onDynamicProgram = "log"), /parse\.onDynamicProgram/],
      ["blank parse deny texts", (p) => ((p.parse.problemDenyText = ""), (p.parse.dynamicDenyText = " ")), /parse\.problemDenyText/],
      ["a hardcoded workspace root", (p) => (p.scope.workspaceRoot = "/workspaces/devenv"), /workspaceRoot/],
      ["an unknown outside-workspace value", (p) => (p.scope.outsideWorkspace = "maybe"), /outsideWorkspace/],
      ["an unknown unresolvable-target value", (p) => (p.scope.unresolvableTarget = "ignore"), /unresolvableTarget/],
      ["an absolute inside subpath", (p) => (p.scope.insideSubpaths = ["/tmp"]), /insideSubpaths/],
      ["an inside subpath that climbs out", (p) => (p.scope.insideSubpaths = ["../x"]), /insideSubpaths/],
      ["an unknown heredoc mode", (p) => (p.heredoc.mode = "log"), /heredoc\.mode/],
      ["an empty interpreter list", (p) => (p.heredoc.interpreters = []), /interpreters/],
      ["a program that is both interpreter and data consumer", (p) => p.heredoc.dataConsumers.push("python3"), /both/],
      ["a stand-in setting that is neither all nor a list", (p) => (p.standIns.refuse = "git"), /standIns\.refuse/],
      ["a blank stand-in program", (p) => (p.standIns.refuse = [""]), /standIns\.refuse/],
      ["a missing stand-in section", (p) => delete (p as Partial<Policy>).standIns, /standIns/],
    ];
    for (const [name, mutate, re] of cases) {
      it(name, () => {
        const errors = errorsAfter(mutate);
        expect(errors.length, name).toBeGreaterThan(0);
        expect(errors.join("\n"), name).toMatch(re);
      });
    }

    it("reports a non-object policy", () => {
      for (const bad of [null, [], "x", 3]) expect(schema.validatePolicy(bad).length).toBeGreaterThan(0);
    });

    it("reports every problem, not just the first", () => {
      const errors = errorsAfter((p) => {
        p.schema = 9;
        p.heredoc.mode = "log";
        p.tiers.denyText = "";
      });
      expect(errors.length).toBeGreaterThanOrEqual(3);
    });
  });
});

describe("guard conformance fixture format", () => {
  const good = { id: "tiers-git-push", command: "git push", expect: "deny", rule: "tiers" };

  it("exposes the allowed values", () => {
    expect([...schema.EXPECTATIONS]).toEqual(["allow", "deny"]);
    expect([...schema.RULES]).toEqual(["tiers", "heredoc", "parse"]);
    expect([...schema.CWD_KINDS]).toEqual(["workspace", "outside", "unresolvable"]);
  });

  it("accepts a minimal fixture and a fully specified one", () => {
    expect(schema.validateFixture(good)).toEqual([]);
    expect(
      schema.validateFixture({ ...good, cwd: "outside", tags: ["adversarial", "replay"], note: "why this case exists" }),
    ).toEqual([]);
    expect(schema.validateFixture({ id: "plain-ls", command: "ls -la", expect: "allow" })).toEqual([]);
    expect(
      schema.validateFixture({ id: "dynamic", command: "$T push", expect: "allow", tags: ["unsupported", "dynamic-program"], note: "a program built at run time" }),
    ).toEqual([]);
  });

  const bad: Array<[string, Record<string, unknown>, RegExp]> = [
    ["a missing id", { command: "ls", expect: "allow" }, /id/],
    ["an id with spaces or capitals", { ...good, id: "Not Kebab" }, /id/],
    ["a missing command", { id: "x", expect: "allow" }, /command/],
    ["an empty command", { ...good, command: "" }, /command/],
    ["a missing expectation", { id: "x", command: "ls" }, /expect/],
    ["an unknown expectation", { ...good, expect: "maybe" }, /expect/],
    ["an unknown rule", { ...good, rule: "network" }, /rule/],
    ["an unknown cwd kind", { ...good, cwd: "nowhere" }, /cwd/],
    ["tags that are not strings", { ...good, tags: [1] }, /tags/],
    ["an unknown field", { ...good, extra: true }, /unknown field/],
    ["a deny fixture with no rule", { id: "x", command: "git push", expect: "deny" }, /rule/],
    ["an unsupported cell with no note", { id: "x", command: "$T push", expect: "allow", tags: ["unsupported"] }, /must say what is not supported/],
    ["an unsupported cell that expects a deny", { ...good, tags: ["unsupported"], note: "n" }, /which is allow/],
  ];
  for (const [name, fixture, re] of bad) {
    it(`rejects ${name}`, () => {
      const errors = schema.validateFixture(fixture);
      expect(errors.length, name).toBeGreaterThan(0);
      expect(errors.join("\n"), name).toMatch(re);
    });
  }

  it("rejects a non-object fixture", () => {
    for (const x of [null, [], "x", 1]) expect(schema.validateFixture(x).length).toBeGreaterThan(0);
  });

  describe("validateFixtureSet", () => {
    it("accepts a list of valid, uniquely identified fixtures", () => {
      expect(schema.validateFixtureSet([good, { id: "plain-ls", command: "ls", expect: "allow" }])).toEqual([]);
    });

    it("rejects duplicate ids and names the index of each bad entry", () => {
      const errors = schema.validateFixtureSet([good, good, { id: "x", command: "", expect: "allow" }]);
      expect(errors.join("\n")).toMatch(/duplicate id/);
      expect(errors.join("\n")).toMatch(/\[2\]/);
    });

    it("rejects a non-array", () => {
      expect(schema.validateFixtureSet({}).length).toBeGreaterThan(0);
    });
  });
});
