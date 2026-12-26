// Safety gates of the repository-admin tools: repo-reset-merge-config
// (--apply fails closed), repo-update-config (--dry-run, owner check, honest
// exit codes) and the ruleset / feature appliers in domain/repos/types.ts.
// Everything runs against a stubbed gh with a call log; nothing reaches a
// provider.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CALLS_LOG_NAME,
  pathWithStubs,
  rmrf,
  runTool,
  stubCalls,
  stubCli,
  tmpDir,
  tmpToolboxRoot,
} from "./harness/index.ts";
import { stubGhRulesets, type GhRulesetsState, type StubRuleset } from "./harness/gh-rulesets-stub.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const TYPES_TS = join(dirname(fileURLToPath(import.meta.url)), "../../lib/domain/repos/types.ts");

let TMP = "";
let BIN = "";

// A gh whose behaviour is steered by STUB_* env vars; every call is logged.
const GH_STUB = (log: string): string => `#!/bin/sh
echo "gh $*" >> "${log}"
case "$*" in
  "auth status"*) exit 0 ;;
  *"repo view"*) printf '%s\\n' "\${STUB_FULLNAME:-test-org/tool.demo}"; exit 0 ;;
  *"pr list"*)
    if [ -n "\${STUB_PR_FAIL:-}" ]; then echo "boom" >&2; exit 1; fi
    echo '[]'; exit 0 ;;
  *".default_branch"*) echo master; exit 0 ;;
  *"/rules/branches/"*) echo '[[]]'; exit 0 ;;
  *"api graphql"*) echo '{"data":{"repository":{"object":null}}}'; exit 0 ;;
  "api repos/"*"/rulesets/42") echo '{"rules":[]}'; exit 0 ;;
  *"rulesets --paginate"*)
    if [ -n "\${STUB_LIST_FAIL:-}" ]; then echo "HTTP 502" >&2; exit 1; fi
    printf '%s' "\${STUB_LIST_OUT:-[]}"; exit 0 ;;
  *"-X POST"*"/rulesets"*|*"-X PUT"*"/rulesets/"*)
    if [ -n "\${STUB_RULESET_FAIL:-}" ]; then echo "\${STUB_RULESET_FAIL}" >&2; exit 1; fi
    exit 0 ;;
  *"-X PATCH"*)
    if [ -n "\${STUB_PATCH_FAIL:-}" ]; then echo "HTTP 500" >&2; exit 1; fi
    exit 0 ;;
  *) exit 0 ;;
esac
`;

function calls(): string[] {
  return stubCalls(BIN, "gh");
}

function mutations(): string[] {
  return calls().filter((c) => /-X (PATCH|POST|PUT|DELETE)|--template/.test(c));
}

beforeEach(() => {
  TMP = tmpDir("repo-admin-safety");
  BIN = tmpDir("repo-admin-bin");
  stubCli(BIN, "gh", GH_STUB(join(BIN, CALLS_LOG_NAME)));
});

afterEach(() => {
  rmrf(TMP);
  rmrf(BIN);
});

// ---------------------------------------------------------------------------
// types.ts appliers, in-process
// ---------------------------------------------------------------------------

function runTs(code: string, extraEnv: Record<string, string> = {}): { status: number; stdout: string; stderr: string } {
  const script = join(TMP, "probe.mts");
  writeFileSync(script, code.replaceAll("__FILE__", TYPES_TS));
  const r = spawnSync("node", [script], {
    encoding: "utf8",
    env: { ...process.env, PATH: pathWithStubs(BIN), ...extraEnv },
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function rulesetFixture(): { toolsRoot: string; cfgPath: string } {
  const toolsRoot = join(TMP, "tools");
  mkdirSync(join(toolsRoot, "config"), { recursive: true });
  writeFileSync(
    join(toolsRoot, "config", "ruleset.json"),
    JSON.stringify({ name: "rs-{{repo_name}}", rules: [{ type: "pull_request" }] }),
  );
  const cfgPath = join(TMP, "repo-types.yaml");
  writeFileSync(
    cfgPath,
    ["types:", "  service:", '    naming_pattern: ".*"', '    naming_example: "x"', "    rulesetConfigFile: ruleset.json"].join("\n"),
  );
  return { toolsRoot, cfgPath };
}

function rulesetProbe(extraEnv: Record<string, string> = {}): { status: number; stdout: string; stderr: string; result: { applied: boolean; failures: string[] } | null } {
  const { toolsRoot, cfgPath } = rulesetFixture();
  const r = runTs(
    `
    const m = await import("__FILE__");
    const fs = await import("node:fs");
    const cfg = m.RepoTypesConfigSchema.parse(m.parseYamlSubset(fs.readFileSync(${JSON.stringify(cfgPath)}, "utf8")));
    const res = await m.configureRulesetsForType("org/svc", "service", cfg, ${JSON.stringify(toolsRoot)});
    console.log("RESULT=" + JSON.stringify(res));
  `,
    extraEnv,
  );
  const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT="));
  return { ...r, result: line === undefined ? null : (JSON.parse(line.slice(7)) as { applied: boolean; failures: string[] }) };
}

describe("the shipped default ruleset", () => {
  const shipped = JSON.parse(
    readFileSync(join(dirname(TYPES_TS), "../../../config/ruleset-default.json"), "utf8"),
  ) as {
    enforcement: string;
    conditions: unknown;
    rules: Array<{ type: string; parameters?: Record<string, unknown> }>;
    bypass_actors: unknown;
  };

  it("protects the default branch with these rules", () => {
    expect(shipped.enforcement).toBe("active");
    expect(shipped.conditions).toEqual({ ref_name: { exclude: [], include: ["~DEFAULT_BRANCH"] } });
    expect(shipped.rules.map((r) => r.type).toSorted()).toEqual([
      "commit_author_email_pattern",
      "commit_message_pattern",
      "committer_email_pattern",
      "creation",
      "deletion",
      "non_fast_forward",
      "pull_request",
      "required_linear_history",
      "update",
    ]);
  });

  it("requires a pull request with resolved threads but no approval", () => {
    expect(shipped.rules.find((r) => r.type === "pull_request")?.parameters).toMatchObject({
      required_approving_review_count: 0,
      required_review_thread_resolution: true,
      allowed_merge_methods: ["rebase"],
    });
  });

  it("lets organization and repository admins bypass", () => {
    expect(shipped.bypass_actors).toEqual([
      { actor_id: null, actor_type: "OrganizationAdmin", bypass_mode: "always" },
      { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" },
    ]);
  });
});

describe("configureRulesetsForType result", () => {
  it("reports applied with no failures when the ruleset is created", () => {
    const r = rulesetProbe();
    expect(r.result).toEqual({ applied: true, failures: [] });
    expect(calls().some((c) => c.includes("-X POST"))).toBe(true);
  });

  it("reports a failed create as a failure, not as applied", () => {
    const r = rulesetProbe({ STUB_RULESET_FAIL: "HTTP 500 server error" });
    expect(r.result?.applied).toBe(false);
    expect(r.result?.failures.join(" ")).toContain("HTTP 500");
  });

  it("treats a failed ruleset list as an error and never creates", () => {
    const r = rulesetProbe({ STUB_LIST_FAIL: "1" });
    expect(r.result?.applied).toBe(false);
    expect(r.result?.failures.join(" ")).toMatch(/list/i);
    expect(calls().some((c) => c.includes("-X POST"))).toBe(false);
  });

  it("finds an existing ruleset across paginated list output and updates it", () => {
    const r = rulesetProbe({ STUB_LIST_OUT: '[{"name":"other","id":1}][{"name":"rs-svc","id":42}]' });
    expect(r.result).toEqual({ applied: true, failures: [] });
    expect(calls().some((c) => c.includes("-X PUT") && c.includes("rulesets/42"))).toBe(true);
    expect(calls().some((c) => c.includes("-X POST"))).toBe(false);
  });

  it("a 403 is a failure and never claims the repository was created successfully", () => {
    const r = rulesetProbe({ STUB_RULESET_FAIL: "HTTP 403: Upgrade to GitHub Pro" });
    expect(r.result?.applied).toBe(false);
    expect(r.result?.failures.length).toBeGreaterThan(0);
    expect(r.stdout + r.stderr).not.toContain("created successfully");
  });

  it("writes the payload into a private temp directory and removes it afterwards", () => {
    rulesetProbe();
    const post = calls().find((c) => c.includes("-X POST")) ?? "";
    const path = /--input (\S+)/.exec(post)?.[1] ?? "";
    expect(path).not.toBe("");
    expect(path).not.toMatch(/ruleset-payload-\/payload-/);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(dirname(path))).toBe(false);
  });
});

describe("configureRepositoryFeaturesForType retry argv", () => {
  it("drops both the flag and the value of allow_forking=true on retry", () => {
    stubCli(
      BIN,
      "gh",
      `#!/bin/sh\necho "gh $*" >> "${join(BIN, CALLS_LOG_NAME)}"\ncase "$*" in\n  *allow_forking=*) echo "Allow forks setting can only be changed" >&2; exit 1 ;;\nesac\nexit 0\n`,
    );
    const r = runTs(`
      const m = await import("__FILE__");
      const cfg = m.RepoTypesConfigSchema.parse({ types: { service: { naming_pattern: ".*", naming_example: "x", allowForking: true } } });
      console.log("OK=" + await m.configureRepositoryFeaturesForType("org/repo", "service", cfg));
    `);
    expect(r.stdout).toContain("OK=true");
    const patches = calls().filter((c) => c.includes("-X PATCH"));
    expect(patches.length).toBe(2);
    expect(patches[1]).not.toContain("allow_forking");
    const args = patches[1]?.split(" ") ?? [];
    const fFlags = args.filter((a) => a === "-F").length;
    const fValues = args.filter((a) => /^(has_|allow_)/.test(a)).length;
    expect(fFlags).toBe(fValues);
  });

  it("omits the squash commit defaults when the type's merge strategy excludes squash (no_squash_merge_strategy)", () => {
    // GitHub rejects squash_merge_commit_title/message while the squash
    // strategy is disabled; a rebase-only type must not send them at all.
    // The stub answers the squash query with false — the live-strategy
    // probe path (defense in depth behind the domain-layer omission).
    stubCli(
      BIN,
      "gh",
      `#!/bin/sh\necho "gh $*" >> "${join(BIN, CALLS_LOG_NAME)}"\ncase "$*" in\n  *"allowSquashMerge"*) echo "false" ;;\nesac\nexit 0\n`,
    );
    const r = runTs(`
      const m = await import("__FILE__");
      const cfg = m.RepoTypesConfigSchema.parse({
        types: {
          service: { naming_pattern: ".*", naming_example: "x", allowedMergeTypes: ["rebase"],
                     squashMergeCommitTitle: "PR_TITLE", squashMergeCommitMessage: "COMMIT_MESSAGES" },
        },
      });
      console.log("OK=" + await m.configureRepositoryFeaturesForType("org/repo", "service", cfg));
    `);
    expect(r.stdout).toContain("OK=true");
    const patches = calls().filter((c) => c.includes("-X PATCH"));
    expect(patches.length).toBe(1);
    expect(patches[0]).not.toContain("squash_merge_commit");
    // The seven real features still apply — the omission must not empty the PATCH.
    for (const key of ["has_wiki", "has_issues", "has_discussions", "has_projects", "allow_auto_merge", "allow_update_branch", "allow_forking"]) {
      expect(patches[0]).toContain(key);
    }
  });

  it("sends the squash commit defaults when the type's merge strategy includes squash", () => {
    stubCli(
      BIN,
      "gh",
      `#!/bin/sh\necho "gh $*" >> "${join(BIN, CALLS_LOG_NAME)}"\ncase "$*" in\n  *"allowSquashMerge"*) echo "true" ;;\nesac\nexit 0\n`,
    );
    const r = runTs(`
      const m = await import("__FILE__");
      const cfg = m.RepoTypesConfigSchema.parse({
        types: {
          none: { naming_pattern: ".*", naming_example: "x", allowedMergeTypes: ["merge", "squash", "rebase"],
                  squashMergeCommitTitle: "COMMIT_OR_PR_TITLE", squashMergeCommitMessage: "COMMIT_MESSAGES" },
        },
      });
      console.log("OK=" + await m.configureRepositoryFeaturesForType("org/repo", "none", cfg));
    `);
    expect(r.stdout).toContain("OK=true");
    const patches = calls().filter((c) => c.includes("-X PATCH"));
    expect(patches.length).toBe(1);
    expect(patches[0]).toContain("squash_merge_commit_title=COMMIT_OR_PR_TITLE");
    expect(patches[0]).toContain("squash_merge_commit_message=COMMIT_MESSAGES");
  });
});

// ---------------------------------------------------------------------------
// repo-reset-merge-config --apply gate
// ---------------------------------------------------------------------------

describe("repo-reset-merge-config --apply fails closed", () => {
  let ROOT = "";

  function reset(args: string[], extra: Record<string, string> = {}): { status: number; output: string } {
    const r = runTool("repo-reset-merge-config", args, {
      env: { DEVENV_ROOT: ROOT, PATH: pathWithStubs(BIN), ...extra },
    });
    return { status: r.status, output: r.output };
  }

  beforeEach(() => {
    ROOT = tmpToolboxRoot("reset-root");
    mkdirSync(join(ROOT, "repos"), { recursive: true });
  });
  afterEach(() => rmrf(ROOT));

  it("applies a clean repository (no open PRs, nothing to scan)", () => {
    const r = reset(["--apply", "tool.demo"]);
    expect(r.status).toBe(0);
    expect(mutations().length).toBeGreaterThan(0);
  });

  it("does not apply when the open-PR count could not be read", () => {
    const r = reset(["--apply", "tool.demo"], { STUB_PR_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("NOT APPLIED");
    expect(mutations()).toEqual([]);
  });

  it("does not apply when the WIP scan of the local clone failed", () => {
    // A clone whose default branch is not 'master' and which has no origin:
    // the 'master..HEAD' range cannot be scanned, which must count as a failure.
    const clone = join(ROOT, "repos", "tool.demo");
    spawnSync("git", ["init", "-q", "-b", "trunk", clone]);
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@e.test", "commit", "-q", "--allow-empty", "-m", "base"], { cwd: clone });
    const r = reset(["--apply", "tool.demo"]);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("NOT APPLIED");
    expect(mutations()).toEqual([]);
  });

  it("exits non-zero and lists the failures when a ruleset could not be applied", () => {
    const r = reset(["--apply", "tool.demo"], { STUB_RULESET_FAIL: "HTTP 500 server error" });
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("ruleset");
    expect(r.output).toContain("HTTP 500");
  });
});

// ---------------------------------------------------------------------------
// repo-update-config
// ---------------------------------------------------------------------------

describe("repo-update-config", () => {
  let ROOT = "";
  let REPO = "";

  function update(args: string[], extra: Record<string, string> = {}): { status: number; output: string } {
    const r = runTool("repo-update-config", [REPO, "--type", "tool", ...args], {
      env: { DEVENV_ROOT: ROOT, PATH: pathWithStubs(BIN), ...extra },
    });
    return { status: r.status, output: r.output };
  }

  beforeEach(() => {
    ROOT = tmpToolboxRoot("update-config-root", "test-org");
    REPO = join(TMP, "clone");
    mkdirSync(REPO, { recursive: true });
  });
  afterEach(() => rmrf(ROOT));

  it("--dry-run applies nothing and reports each setting that would be applied", () => {
    const r = update(["--dry-run"]);
    expect(r.status).toBe(0);
    expect(mutations()).toEqual([]);
    for (const what of ["ruleset", "merge types", "delete_branch_on_merge", "features", "permission"]) {
      expect(r.output).toContain(what);
    }
    expect(r.output).toMatch(/dry-run/i);
  });

  it("refuses a repository whose owner is not the configured org", () => {
    const r = update([], { STUB_FULLNAME: "other-org/tool.demo" });
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("other-org");
    expect(mutations()).toEqual([]);
  });

  it("applies and exits 0 when every step succeeds", () => {
    const r = update([]);
    expect(r.status).toBe(0);
    expect(mutations().length).toBeGreaterThan(0);
    expect(r.output).toContain("Configuration applied");
  });

  it("exits non-zero, names the failed steps and never claims success on a partial failure", () => {
    const r = update([], { STUB_PATCH_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(r.output).not.toContain("Configuration applied");
    expect(r.output).not.toContain("Protection applied successfully");
    expect(r.output).toMatch(/merge types/i);
  });

  it("a ruleset failure is reported and fails the run", () => {
    const r = update([], { STUB_RULESET_FAIL: "HTTP 500 server error" });
    expect(r.status).not.toBe(0);
    expect(r.output).not.toContain("Protection applied successfully");
    expect(r.output).toContain("HTTP 500");
  });

  it("documents --dry-run in --help", () => {
    const r = runTool("repo-update-config", ["--help"], { env: { DEVENV_ROOT: ROOT, PATH: pathWithStubs(BIN) } });
    expect(r.output).toContain("--dry-run");
  });
});

// ---------------------------------------------------------------------------
// Merge policy: which setting applies, what is required, what is left alone.
// These run the real tool against a gh that keeps the repository's rulesets.
// ---------------------------------------------------------------------------

describe("repo-update-config merge policy", () => {
  let ROOT = "";
  let REPO = "";
  let gh: ReturnType<typeof stubGhRulesets>;

  const WORKFLOW = "on: pull_request\njobs:\n  build: {}\n  lint: {}\n";

  function types(settings: string[]): void {
    writeFileSync(
      join(ROOT, "types.yaml"),
      ["types:", "  tool:", "    naming_pattern: '^tool\\.'", "    rulesetConfigFile: ruleset-default.json", "    allowedMergeTypes:", "      - rebase", ...settings.map((l) => `    ${l}`), "  bare:", "    naming_pattern: '.*'"].join("\n"),
    );
  }

  function given(initial: Partial<GhRulesetsState> = {}): void {
    gh = stubGhRulesets(BIN, { repo: "test-org/tool.demo", workflows: { "ci.yml": WORKFLOW }, ...initial });
  }

  function update(...args: string[]): { status: number; output: string } {
    const r = runTool("repo-update-config", [REPO, ...args], {
      env: { DEVENV_ROOT: ROOT, PATH: pathWithStubs(BIN), REPO_TYPES_CONFIG: join(ROOT, "types.yaml") },
    });
    return { status: r.status, output: r.output };
  }

  const restricted = (id: number, name: string): StubRuleset => ({
    id,
    name,
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
    rules: [{ type: "deletion" }, { type: "update" }, { type: "pull_request" }],
  });
  const NAME = "tool.demo Protection Ruleset";
  /** Whether each ruleset restricts merging, and the checks it requires. */
  const outcome = () =>
    gh.state().rulesets.map((r) => ({
      restricted: r.rules.some((x) => x.type === "update"),
      checks: ((r.rules.find((x) => x.type === "required_status_checks")?.parameters?.["required_status_checks"] ?? []) as Array<{ context: string }>).map((c) => c.context),
    }));
  const writes = (): string[] => calls().filter((c) => /rulesets/.test(c) && /-X (POST|PUT|DELETE)/.test(c));

  beforeEach(() => {
    ROOT = tmpToolboxRoot("merge-policy-root", "test-org");
    REPO = join(TMP, "clone");
    mkdirSync(REPO, { recursive: true });
    types(["allowSelfMerge: true", "requiredChecks:", "  - build", "  - lint"]);
  });
  afterEach(() => rmrf(ROOT));

  it.each([
    ["allowSelfMerge: true", false],
    ["allowSelfMerge: false", true],
    ["description: unset, so the ruleset file decides", true],
  ])("a new repository gets its type's setting (%s)", (setting, isRestricted) => {
    types([setting]);
    given();
    expect(update().status).toBe(0);
    expect(outcome()).toEqual([{ restricted: isRestricted, checks: [] }]);
  });

  it("a flag wins over the type for a new repository, and the checks still apply", () => {
    given();
    expect(update("--restrict-merge").status).toBe(0);
    expect(outcome()).toEqual([{ restricted: true, checks: ["build", "lint"] }]);
  });

  it("changes only the update rule and the required checks of the shipped ruleset", () => {
    given();
    update();
    const file = JSON.parse(readFileSync(join(dirname(TYPES_TS), "../../../config/ruleset-default.json"), "utf8")) as { rules: Array<{ type: string }>; bypass_actors: unknown };
    const made = gh.state().rulesets[0];
    expect(made?.bypass_actors).toEqual(file.bypass_actors);
    // The email rules go too when no email domain is configured.
    const kept = file.rules.map((r) => r.type).filter((t) => t !== "update" && !t.endsWith("email_pattern"));
    expect(made?.rules.map((r) => r.type).filter((t) => !t.endsWith("email_pattern"))).toEqual([...kept, "required_status_checks"]);
  });

  it("a run without a flag keeps the repository's setting, either way", () => {
    given({ rulesets: [restricted(7, NAME)] });
    expect(update().status).toBe(0);
    expect(outcome()).toEqual([{ restricted: true, checks: ["build", "lint"] }]);
    types(["allowSelfMerge: false"]);
    expect(update("--allow-self-merge").status).toBe(0);
    expect(update().status).toBe(0);
    expect(outcome()[0]?.restricted).toBe(false);
  });

  it("--allow-self-merge also opens a ruleset under another name", () => {
    given({ rulesets: [restricted(7, "old name"), restricted(8, NAME)] });
    expect(update("--allow-self-merge").status).toBe(0);
    expect(outcome().map((o) => o.restricted)).toEqual([false, false]);
  });

  it.each([["allowSelfMerge: false"], ["description: unset"]])("a ruleset without a merge setting does not stand in for the type's (%s)", (setting) => {
    types([setting]);
    given({ rulesets: [{ ...restricted(7, "no deletion"), rules: [{ type: "deletion" }] }] });
    expect(update().status).toBe(0);
    expect(outcome().map((o) => o.restricted)).toEqual([false, true]);
  });

  it("an organization's restriction is not copied into the repository, and a flag cannot lift it", () => {
    const open = { ...restricted(7, NAME), rules: [{ type: "pull_request" }] };
    const org = { ...restricted(9, "org"), source_type: "Organization" };
    given({ rulesets: [open, org] });
    const plain = update();
    expect(plain.status, plain.output).toBe(0);
    expect(plain.output).toContain("inherited");
    expect(outcome()[0]?.restricted).toBe(false);
    given({ rulesets: [org] });
    const flagged = update("--allow-self-merge");
    expect(flagged.status).not.toBe(0);
    expect(flagged.output).toContain("inherited");
    expect(writes()).toHaveLength(1);
  });

  it("a ruleset that cannot be read is reported, not a crash, and the other settings still apply", () => {
    given({ rulesets: [restricted(7, NAME)], fail: ["api repos/test-org/tool.demo/rulesets/7"] });
    const r = update();
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("NOT fully applied");
    expect(writes()).toEqual([]);
  });

  it("repo-create --restrict-merge fails for a repository that exists already", () => {
    given();
    const r = runTool("repo-create", ["tool.demo", "--type", "tool", "--restrict-merge"], {
      env: { DEVENV_ROOT: ROOT, PATH: pathWithStubs(BIN), REPO_TYPES_CONFIG: join(ROOT, "types.yaml") },
    });
    expect(r.output).toContain("--restrict-merge was not applied");
    expect(r.status).toBe(1);
  });

  it("a failure after the ruleset was written is reported and the other settings still apply", () => {
    given({ rulesets: [restricted(7, NAME), restricted(8, "old name")], fail: ["api repos/test-org/tool.demo/rulesets/8"] });
    const r = update("--allow-self-merge");
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("not applied to every ruleset");
    expect(r.output).toContain("NOT fully applied");
    expect(outcome().map((o) => o.restricted)).toEqual([false, true]);
  });

  it("keeps checks added by hand when the type lists none, and the settings of those it lists", () => {
    const checks = {
      type: "required_status_checks",
      parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: "build", integration_id: 15368 }] },
    };
    for (const settings of [["allowSelfMerge: true"], ["allowSelfMerge: true", "requiredChecks:", "  - build"]]) {
      types(settings);
      given({ rulesets: [{ ...restricted(7, NAME), rules: [{ type: "pull_request" }, checks] }] });
      expect(update().status).toBe(0);
      expect(gh.state().rulesets[0]?.rules.at(-1)).toEqual(checks);
    }
  });

  it("drops a check that is not listed from a ruleset that holds nothing but checks", () => {
    const stale = { type: "required_status_checks", parameters: { required_status_checks: [{ context: "old-job" }] } };
    given({ rulesets: [{ ...restricted(7, "checks"), rules: [{ type: "deletion" }, stale] }] });
    expect(update().status).toBe(0);
    expect(outcome().map((o) => o.checks)).toEqual([[], ["build", "lint"]]);
  });

  it("--merge-policy-only --dry-run fails where the real run would", () => {
    given({ rulesets: [restricted(7, NAME), { ...restricted(9, "org"), source_type: "Organization" }] });
    for (const args of [["--dry-run"], []]) {
      const r = update("--merge-policy-only", "--allow-self-merge", ...args);
      expect(r.status).not.toBe(0);
      expect(r.output).toContain("restricts updates");
    }
    expect(writes()).toEqual([]);
  });

  it("names a required check that the type does not list", () => {
    const checks = { type: "required_status_checks", parameters: { required_status_checks: [{ context: "sonar" }] } };
    given({ rulesets: [{ ...restricted(7, "x"), rules: [{ type: "pull_request" }, checks] }] });
    expect(update("--merge-policy-only").output).toMatch(/does not list.*: sonar/);
  });

  it("--merge-policy-only says so when there is nothing to change", () => {
    given({ repo: "test-org/unknown.kind", rulesets: [restricted(7, "x")] });
    const r = update("--merge-policy-only");
    expect(r.output).toContain("nothing to change");
    expect(r.output).not.toContain("Merge policy applied");
  });

  it("leaves out a check the repository does not report, with a warning", () => {
    given({ workflows: { "ci.yml": "on: pull_request\njobs:\n  lint: {}\n" } });
    const r = update();
    expect(r.status).toBe(0);
    expect(r.output).toMatch(/not required: build/);
    expect(outcome()[0]?.checks).toEqual(["lint"]);
  });

  it.each([["rules/branches"], [".default_branch"], ["graphql"]])("writes no ruleset when '%s' cannot be read", (failing) => {
    given({ rulesets: [restricted(7, NAME)], fail: [failing] });
    for (const args of [[], ["--allow-self-merge", "--merge-policy-only"]]) {
      const r = update(...args);
      expect(r.status).not.toBe(0);
      expect(r.output).toContain("merge policy");
    }
    expect(writes()).toEqual([]);
  });

  it("repo-reset-merge-config keeps the setting too", () => {
    given({ rulesets: [restricted(7, NAME)] });
    const r = runTool("repo-reset-merge-config", ["--apply", "tool.demo"], { env: { DEVENV_ROOT: ROOT, PATH: pathWithStubs(BIN), REPO_TYPES_CONFIG: join(ROOT, "types.yaml") } });
    expect(r.status, r.output).toBe(0);
    expect(outcome()[0]?.restricted).toBe(true);
  });

  it("a flag for a type without a ruleset is an error, not silently ignored", () => {
    given();
    const r = update("--type", "bare", "--restrict-merge");
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("has no ruleset");
  });

  it.each([
    ["restricts the new repository", [], 0],
    ["fails when the restriction could not be applied", ["-X POST repos/"], 1],
  ])("repo-create --restrict-merge %s", (_what, fail, status) => {
    // A create that works end to end: the clone comes from a local bare repository.
    const origin = join(TMP, "origin", "test-org", "tool.new.git");
    spawnSync("git", ["init", "-q", "--bare", "-b", "master", origin]);
    given({ repo: "test-org/tool.new", repoMissingUntilCreated: true, fail });
    mkdirSync(join(ROOT, "repos"), { recursive: true });
    const base = `${join(TMP, "origin")}/`;
    const r = runTool("repo-create", ["tool.new", "--type", "tool", "--no-template", "--restrict-merge"], {
      env: {
        DEVENV_ROOT: ROOT,
        PATH: pathWithStubs(BIN),
        REPO_TYPES_CONFIG: join(ROOT, "types.yaml"),
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: `url.${base}.insteadOf`,
        GIT_CONFIG_VALUE_0: "git@github.com:",
        GIT_CONFIG_KEY_1: `url.${base}.insteadOf`,
        GIT_CONFIG_VALUE_1: "https://github.com/",
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@e.test",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@e.test",
      },
    });
    expect(r.status, r.output).toBe(status);
    expect(outcome(), r.output).toEqual(status === 0 ? [{ restricted: true, checks: ["build", "lint"] }] : []);
    expect(r.output.includes("--restrict-merge may not be in force")).toBe(status !== 0);
  });

  it("--merge-policy-only changes only the merge policy, whatever the ruleset is called", () => {
    const before = restricted(7, "old {{name}}");
    given({ rulesets: [before] });
    expect(update("--merge-policy-only", "--allow-self-merge").status).toBe(0);
    const after = gh.state().rulesets;
    expect(after).toHaveLength(1);
    expect({ ...after[0], rules: [] }).toEqual({ ...before, rules: [] });
    expect(after[0]?.rules.map((r) => r.type)).toEqual(["deletion", "pull_request", "required_status_checks"]);
    expect(mutations().filter((c) => !c.includes("/rulesets/"))).toEqual([]);
  });

  it("--merge-policy-only leaves an unprotected repository alone and says so", () => {
    given();
    const r = update("--merge-policy-only", "--restrict-merge");
    expect(r.status).toBe(0);
    expect(r.output).toContain("no protection of its own");
    expect(r.output).not.toContain("Merge policy applied");
    expect(writes()).toEqual([]);
  });

  it("--merge-policy-only works without a detected type and then keeps the checks", () => {
    given({ repo: "test-org/unknown.kind", rulesets: [restricted(7, "x")] });
    const r = update("--merge-policy-only", "--allow-self-merge");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toContain("requires no checks");
    expect(outcome()).toEqual([{ restricted: false, checks: [] }]);
  });

  it("--dry-run shows the policy and writes nothing", () => {
    given({ rulesets: [restricted(7, NAME)] });
    for (const args of [["--allow-self-merge"], ["--allow-self-merge", "--merge-policy-only"]]) {
      const r = update("--dry-run", ...args);
      expect(r.status).toBe(0);
      expect(r.output).toContain("would set merge policy on test-org/tool.demo: self-merge allowed, required checks build, lint");
    }
    expect(writes()).toEqual([]);
  });

  it("the two merge flags together are a usage error", () => {
    given();
    expect(update("--allow-self-merge", "--restrict-merge").status).toBe(2);
  });
});
