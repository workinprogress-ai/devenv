// The merge policy on GitHub: what is read from the rules in force, which
// rulesets a change rewrites, what it never touches, and which pull-request
// jobs can be required. `gh` is a stateful stub on PATH; nothing reaches GitHub.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathWithStubs, rmrf, stubCalls, tmpDir } from "./harness/index.ts";
import { stubGhRulesets, type GhRulesetsState, type StubRuleset } from "./harness/gh-rulesets-stub.ts";
import {
  orgMergePolicyGet,
  orgMergePolicySet,
  orgRulesetCreate,
  orgRulesetUpdate,
} from "../../lib/providers/github/org.ts";
import { pipelinesCheckNames, workflowCheckNames } from "../../lib/providers/github/pipelines.ts";

const REPO = "test-org/svc";
const savedPath = process.env.PATH;
let bin = "";
let gh: ReturnType<typeof stubGhRulesets>;

function given(initial: Partial<GhRulesetsState>): void {
  gh = stubGhRulesets(bin, initial);
}

const ruleset = (id: number, rules: string[], extra: Partial<StubRuleset> = {}): StubRuleset => ({
  id,
  name: `rs-${id}`,
  target: "branch",
  enforcement: "active",
  conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
  bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
  rules: rules.map((type) => ({ type })),
  ...extra,
});
const requires = (...names: string[]) => ({
  type: "required_status_checks",
  parameters: {
    required_status_checks: names.map((context) => ({ context })),
    strict_required_status_checks_policy: false,
  },
});
const types = (id: number): string[] => gh.state().rulesets.find((r) => r.id === id)?.rules.map((r) => r.type) ?? [];
const writes = (): string[] => stubCalls(bin, "gh").filter((c) => /-X (POST|PUT)/.test(c));

beforeEach(() => {
  bin = tmpDir("gh-merge-policy");
  process.env.PATH = pathWithStubs(bin);
});

afterEach(() => {
  process.env.PATH = savedPath;
  rmrf(bin);
});

describe("orgMergePolicyGet", () => {
  it("reads a restricted repository with its required checks", () => {
    given({ rulesets: [{ ...ruleset(1, ["update", "pull_request"]), rules: [{ type: "update" }, { type: "pull_request" }, requires("build", "lint")] }] });
    expect(orgMergePolicyGet(REPO)).toEqual({ protected: true, selfMerge: "restricted", inheritedRestriction: false, requiredChecks: ["build", "lint"] });
  });

  it("reads an unprotected repository as unprotected and open", () => {
    given({});
    expect(orgMergePolicyGet(REPO)).toEqual({ protected: false, selfMerge: "allowed", inheritedRestriction: false, requiredChecks: [] });
  });

  it("reports an inherited restriction apart from the repository's own setting", () => {
    given({ rulesets: [ruleset(9, ["update"], { source_type: "Organization" })] });
    expect(orgMergePolicyGet(REPO)).toMatchObject({ protected: false, selfMerge: "allowed", inheritedRestriction: true });
  });

  it("ignores a disabled ruleset", () => {
    given({ rulesets: [ruleset(1, ["update"], { enforcement: "disabled" })] });
    expect(orgMergePolicyGet(REPO)).toMatchObject({ protected: false, selfMerge: "allowed" });
  });

  it.each([["--jq .default_branch"], ["rules/branches"]])("throws when '%s' cannot be read", (failing) => {
    given({ rulesets: [ruleset(1, ["update"])], fail: [failing] });
    expect(() => orgMergePolicyGet(REPO)).toThrow(/could not read/);
  });

  it("asks for a default branch with a slash in its name as one path segment", () => {
    given({ defaultBranch: "release/next" });
    orgMergePolicyGet(REPO);
    expect(stubCalls(bin, "gh").join("\n")).toContain("rules/branches/release%2Fnext");
  });
});

describe("orgMergePolicySet", () => {
  it("opens every own ruleset that restricts, whatever its name, and keeps everything else", () => {
    const before = [ruleset(1, ["deletion", "update", "pull_request"]), ruleset(2, ["update", "non_fast_forward"], { name: "old {{name}}" })];
    given({ rulesets: before });
    expect(orgMergePolicySet(REPO, { selfMerge: "allowed" })).toEqual({ ok: true, stderr: "" });
    const after = gh.state().rulesets;
    expect(after).toEqual(before.map((r) => ({ ...r, rules: r.rules.filter((x) => x.type !== "update") })));
  });

  it("writes the required checks before it opens another ruleset", () => {
    given({ rulesets: [ruleset(1, ["update"]), ruleset(2, ["update", "pull_request"])] });
    orgMergePolicySet(REPO, { selfMerge: "allowed", requiredChecks: ["build"] });
    expect(writes().map((c) => /rulesets\/(\d+)/.exec(c)?.[1])).toEqual(["2", "1"]);
    expect(gh.state().rulesets[1]?.rules).toEqual([{ type: "pull_request" }, requires("build")]);
  });

  it("restricts once and leaves an already restricted repository alone", () => {
    given({ rulesets: [ruleset(1, ["deletion"]), ruleset(2, ["pull_request"])] });
    orgMergePolicySet(REPO, { selfMerge: "restricted" });
    expect(types(1)).toEqual(["deletion"]);
    expect(types(2)).toEqual(["pull_request", "update"]);
    orgMergePolicySet(REPO, { selfMerge: "restricted" });
    expect(writes()).toHaveLength(1);
  });

  it("an empty list removes the required checks; no list keeps them", () => {
    given({ rulesets: [{ ...ruleset(1, []), rules: [{ type: "update" }, requires("build")] }] });
    orgMergePolicySet(REPO, { selfMerge: "allowed" });
    expect(gh.state().rulesets[0]?.rules).toEqual([requires("build")]);
    orgMergePolicySet(REPO, { selfMerge: "restricted", requiredChecks: [] });
    expect(types(1)).toEqual(["update"]);
  });

  it("refuses to write a ruleset whose bypass list it cannot see", () => {
    given({ rulesets: [ruleset(1, ["update"])], hideBypass: true });
    const r = orgMergePolicySet(REPO, { selfMerge: "allowed" });
    expect(r.ok).toBe(false);
    expect(r.stderr).toContain("cannot be read in full");
    expect(writes()).toEqual([]);
  });

  it("refuses to open a repository an inherited ruleset restricts", () => {
    given({ rulesets: [ruleset(1, ["update"]), ruleset(9, ["update"], { source_type: "Organization" })] });
    const r = orgMergePolicySet(REPO, { selfMerge: "allowed" });
    expect(r).toMatchObject({ ok: false });
    expect(r.stderr).toContain("ruleset 9 of test-org");
    expect(writes()).toEqual([]);
  });

  it("keeps the settings of a check that stays required, and of the rule", () => {
    const rule = {
      type: "required_status_checks",
      parameters: {
        strict_required_status_checks_policy: true,
        required_status_checks: [{ context: "build", integration_id: 15368 }, { context: "sonar" }],
      },
    };
    given({ rulesets: [{ ...ruleset(1, []), rules: [rule, { type: "pull_request" }] }] });
    orgMergePolicySet(REPO, { requiredChecks: ["build", "lint"] });
    expect(gh.state().rulesets[0]?.rules).toEqual([
      { ...rule, parameters: { ...rule.parameters, required_status_checks: [{ context: "build", integration_id: 15368 }, { context: "lint" }] } },
      { type: "pull_request" },
    ]);
  });

  it("no ruleset keeps requiring a check that is not listed", () => {
    given({
      rulesets: [
        { ...ruleset(1, []), rules: [{ type: "pull_request" }, requires("build")] },
        { ...ruleset(2, []), rules: [{ type: "deletion" }, requires("old-job", "build")] },
        { ...ruleset(3, []), rules: [{ type: "deletion" }, requires("old-job")] },
      ],
    });
    orgMergePolicySet(REPO, { requiredChecks: ["build"] });
    expect(gh.state().rulesets.map((r) => r.rules.at(1))).toEqual([requires("build"), requires("build"), undefined]);
  });

  it("refuses to rewrite a ruleset that also covers other branches, naming it", () => {
    const wide = ruleset(4, ["update"], { conditions: { ref_name: { include: ["~DEFAULT_BRANCH", "refs/heads/release/*"], exclude: [] } } });
    given({ rulesets: [ruleset(1, ["update", "pull_request"]), wide] });
    const r = orgMergePolicySet(REPO, { selfMerge: "allowed" });
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/ruleset 4 .*other branches/);
    expect(writes()).toEqual([]);
  });

  it("works beside a ruleset that covers other branches as long as that one need not change", () => {
    const wide = { ...ruleset(1, []), conditions: { ref_name: { include: ["~DEFAULT_BRANCH", "refs/heads/release/*"], exclude: [] } }, rules: [requires("lint", "build")] };
    given({ rulesets: [wide, ruleset(2, ["pull_request"])] });
    expect(orgMergePolicySet(REPO, { selfMerge: "restricted", requiredChecks: ["build", "lint", "test"] })).toEqual({ ok: true, stderr: "" });
    expect(gh.state().rulesets[0]).toEqual(wide);
    expect(gh.state().rulesets[1]?.rules).toEqual([{ type: "pull_request" }, { type: "update" }, requires("test")]);
  });

  it("restricts where admins can still bypass, and refuses when nothing has a bypass list", () => {
    const checks = { ...ruleset(1, []), bypass_actors: [], rules: [requires("build")] };
    given({ rulesets: [checks, ruleset(2, ["pull_request"])] });
    expect(orgMergePolicySet(REPO, { selfMerge: "restricted" }).ok).toBe(true);
    expect(gh.state().rulesets.map((r) => r.rules.some((x) => x.type === "update"))).toEqual([false, true]);
    given({ rulesets: [checks, ruleset(2, ["pull_request"], { bypass_actors: [] })] });
    expect(orgMergePolicySet(REPO, { selfMerge: "restricted" }).stderr).toContain("would stop admins too");
    expect(writes()).toHaveLength(1);
  });

  it("writes nothing when the checks are the same in another order", () => {
    given({ rulesets: [{ ...ruleset(1, []), rules: [{ type: "pull_request" }, requires("lint", "build")] }] });
    orgMergePolicySet(REPO, { requiredChecks: ["build", "lint"] });
    expect(writes()).toEqual([]);
  });

  it("a dry run writes nothing and still fails where the real run would", () => {
    given({ rulesets: [ruleset(1, ["update", "pull_request"])] });
    expect(orgMergePolicySet(REPO, { selfMerge: "allowed" }, { dryRun: true })).toEqual({ ok: true, stderr: "" });
    gh.update({ hideBypass: true });
    expect(orgMergePolicySet(REPO, { selfMerge: "allowed" }, { dryRun: true }).ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("reads every ruleset before it writes one, and names what a failed write left changed", () => {
    const both = [ruleset(1, ["update", "pull_request"]), ruleset(2, ["update"])];
    given({ rulesets: both, fail: ["api repos/test-org/svc/rulesets/2"] });
    expect(() => orgMergePolicySet(REPO, { selfMerge: "allowed" })).toThrow();
    expect(writes()).toEqual([]);
    given({ rulesets: both, fail: ["-X PUT repos/test-org/svc/rulesets/2"] });
    const r = orgMergePolicySet(REPO, { selfMerge: "allowed" });
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/^ruleset 2: .*already changed: ruleset 1/);
  });

  it("creates nothing for an unprotected repository", () => {
    given({});
    expect(orgMergePolicySet(REPO, { selfMerge: "restricted" })).toMatchObject({ ok: false });
    expect(writes()).toEqual([]);
  });
});

describe("ruleset writes with a merge policy", () => {
  const payload = { name: "rs", target: "branch", bypass_actors: [], rules: [{ type: "update" }, { type: "pull_request" }] };
  const file = (): string => {
    const p = join(bin, "payload.json");
    writeFileSync(p, JSON.stringify(payload));
    return p;
  };

  it("leaves the payload's rules alone without one", () => {
    given({});
    orgRulesetCreate(REPO, file());
    expect(gh.state().rulesets[0]?.rules).toEqual(payload.rules);
  });

  it("applies it in the same create", () => {
    given({});
    orgRulesetCreate(REPO, file(), { selfMerge: "allowed", requiredChecks: ["build"] });
    expect(writes()).toHaveLength(1);
    expect(gh.state().rulesets[0]).toMatchObject({ ...payload, rules: [{ type: "pull_request" }, requires("build")] });
  });

  it("applies it in the same update", () => {
    given({ rulesets: [ruleset(4, [])] });
    orgRulesetUpdate(REPO, "4", file(), { selfMerge: "restricted" });
    expect(types(4)).toEqual(["update", "pull_request"]);
  });
});

describe("ruleset updates and the checks required now", () => {
  const file = (...rules: unknown[]): string => {
    const path = join(bin, "payload.json");
    writeFileSync(path, JSON.stringify({ name: "n", rules }));
    return path;
  };

  it("adds the file's checks to the present ones, whose settings win", () => {
    const now = { type: "required_status_checks", parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: "sonar" }, { context: "build", integration_id: 5 }] } };
    given({ rulesets: [{ ...ruleset(1, []), rules: [now] }] });
    expect(orgRulesetUpdate(REPO, "1", file(requires("build", "lint")))).toEqual({ ok: true, stderr: "" });
    expect(gh.state().rulesets[0]?.rules).toEqual([
      { ...now, parameters: { ...now.parameters, required_status_checks: [{ context: "sonar" }, { context: "build", integration_id: 5 }, { context: "lint" }] } },
    ]);
  });

  it("fails without a write when the ruleset cannot be read", () => {
    given({ rulesets: [ruleset(1, ["update"])], fail: ["api repos/test-org/svc/rulesets/1"] });
    expect(orgRulesetUpdate(REPO, "1", file({ type: "pull_request" })).ok).toBe(false);
    expect(writes()).toEqual([]);
  });
});

describe("check names", () => {
  const jobs = "jobs:\n  lint:\n    runs-on: x\n  build:\n    name: Build it\n    runs-on: x\n";

  it.each([
    ["a bare trigger", "on: pull_request\n"],
    ["a trigger list", "on: [push, pull_request]\n"],
    ["a trigger map without filters", "on:\n  push:\n    branches: [main]\n  pull_request:\n"],
  ])("takes job names, else job ids, from %s", (_what, on) => {
    expect(workflowCheckNames(on + jobs)).toEqual(["lint", "Build it"]);
  });

  it.each([
    ["no pull_request trigger", "on: push\n"],
    ["a path filter", "on:\n  pull_request:\n    paths: ['src/**']\n"],
    ["a branch filter", "on:\n  pull_request:\n    branches: [main]\n"],
  ])("takes none with %s: a skipped workflow would leave a required check waiting", (_what, on) => {
    expect(workflowCheckNames(on + jobs)).toEqual([]);
  });

  it("leaves out jobs whose check name is only known at run time", () => {
    const text =
      "on: pull_request\njobs:\n  m:\n    strategy:\n      matrix: {os: [a]}\n  r:\n    uses: ./x.yml\n  e:\n    name: b ${{ github.ref }}\n  ok:\n    runs-on: x\n";
    expect(workflowCheckNames(text)).toEqual(["ok"]);
  });

  it("collects the names of every workflow file on the default branch", async () => {
    given({ workflows: { "a.yml": "on: pull_request\n" + jobs, "b.yaml": "on: pull_request\njobs:\n  lint: {}\n  ci: {}\n", "notes.md": "x: [" } });
    expect(await pipelinesCheckNames(REPO)).toEqual(["lint", "Build it", "ci"]);
  });

  it("leaves out a disabled workflow, and fails when the states cannot be read", async () => {
    given({ workflows: { "a.yml": "on: pull_request\n" + jobs, "b.yml": "on: pull_request\njobs:\n  ci: {}\n" }, disabledWorkflows: ["a.yml"] });
    expect(await pipelinesCheckNames(REPO)).toEqual(["ci"]);
    gh.update({ fail: ["actions/workflows"] });
    await expect(pipelinesCheckNames(REPO)).rejects.toThrow();
  });

  it("is empty without a workflow folder, and an error when a file cannot be parsed or the read fails", async () => {
    given({});
    expect(await pipelinesCheckNames(REPO)).toEqual([]);
    gh.update({ workflows: { "a.yml": "on: [" } });
    await expect(pipelinesCheckNames(REPO)).rejects.toThrow(/could not parse workflow 'a.yml'/);
    gh.update({ fail: ["graphql"] });
    await expect(pipelinesCheckNames(REPO)).rejects.toThrow();
  });
});
