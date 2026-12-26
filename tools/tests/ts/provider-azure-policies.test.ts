// Ruleset → Azure policy translation and the write path: every rule or
// parameter that has no Azure counterpart is named, the payload's enforcement
// is honored, configuration reads are filtered and paged, an existing policy
// is found through any of its scope entries, and a policy that names no branch
// is never retired.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { azureJson, stubAzureFetch, useAzureEnv } from "./harness/azure-stub.ts";
import {
  AZURE_POLICY_BUILD_TYPE,
  AZURE_POLICY_MIN_REVIEWERS_TYPE,
  orgMergePolicyGet,
  orgMergePolicySet,
  orgRulesetCreate,
  orgRulesetUpdate,
  orgRulesetsList,
  translateRuleset,
} from "../../lib/providers/azure/policies.ts";
import { pipelinesCheckNames } from "../../lib/providers/azure/pipelines.ts";

const REPO_URL = "https://dev.azure.com/test-org/test-project/_apis/git/repositories/widgets?api-version=7.1";
const CONFIGS = /\/_apis\/policy\/configurations/;
const GUID = "g1";

let restoreEnv: () => void = () => {};
let warnings = "";

beforeEach(() => {
  restoreEnv = useAzureEnv("test-org", "test-project");
  warnings = "";
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
    warnings += a.join(" ") + "\n";
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  restoreEnv();
});

const settingsOf = (doc: Record<string, unknown> | undefined) => doc?.["settings"] as Record<string, unknown>;

describe("translateRuleset warnings", () => {
  it("warns once per untranslated rule type, even when another rule translates", () => {
    translateRuleset(
      {
        rules: [
          { type: "pull_request", parameters: { required_approving_review_count: 2 } },
          { type: "required_status_checks" },
          { type: "required_status_checks" },
          { type: "non_fast_forward" },
        ],
      },
      GUID,
      "main",
    );
    expect(warnings.match(/required_status_checks/g)).toHaveLength(1);
    expect(warnings).toContain("non_fast_forward");
  });

  it("names every pull_request parameter Azure has no setting for", () => {
    translateRuleset(
      {
        rules: [
          {
            type: "pull_request",
            parameters: { required_approving_review_count: 1, require_code_owner_review: true, allowed_merge_methods: ["rebase"] },
          },
        ],
      },
      GUID,
      "main",
    );
    expect(warnings).toContain("require_code_owner_review");
    expect(warnings).toContain("allowed_merge_methods");
    expect(warnings).not.toContain("required_approving_review_count");
  });

  it("is quiet for a payload that translates completely", () => {
    translateRuleset({ rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }] }, GUID, "main");
    expect(warnings).toBe("");
  });
});

describe("translateRuleset settings", () => {
  const pr = (parameters: Record<string, unknown>, enforcement?: string) =>
    translateRuleset({ ...(enforcement !== undefined ? { enforcement } : {}), rules: [{ type: "pull_request", parameters }] }, GUID, "main")[0];

  it("passes the approval count through, zero included, and defaults to one", () => {
    expect(settingsOf(pr({ required_approving_review_count: 0 }))["minimumApproverCount"]).toBe(0);
    expect(settingsOf(pr({ required_approving_review_count: 2 }))["minimumApproverCount"]).toBe(2);
    expect(settingsOf(pr({}))["minimumApproverCount"]).toBe(1);
  });

  it("does not count the author's vote", () => {
    expect(settingsOf(pr({}))["creatorVoteCounts"]).toBe(false);
  });

  it("maps dismiss_stale_reviews_on_push to resetOnSourcePush", () => {
    expect(settingsOf(pr({ dismiss_stale_reviews_on_push: true }))["resetOnSourcePush"]).toBe(true);
    expect(settingsOf(pr({}))["resetOnSourcePush"]).toBe(false);
  });

  it("warns about an unknown enforcement value and treats it as active", () => {
    const doc = pr({}, "Enforced");
    expect(warnings).toContain("Enforced");
    expect(doc?.["isEnabled"]).toBe(true);
    expect(doc?.["isBlocking"]).toBe(true);
  });

  it.each([
    ["active", true, true],
    [undefined, true, true],
    ["evaluate", true, false],
    ["disabled", false, false],
  ])("maps enforcement %s to enabled=%s blocking=%s", (enforcement, enabled, blocking) => {
    const doc = pr({}, enforcement);
    expect(doc?.["isEnabled"]).toBe(enabled);
    expect(doc?.["isBlocking"]).toBe(blocking);
  });
});

describe("policy configuration reads and matching", () => {
  const reviewers = (id: number, scope: unknown[]) => ({
    id,
    type: { id: AZURE_POLICY_MIN_REVIEWERS_TYPE, displayName: "Minimum number of reviewers" },
    isEnabled: true,
    settings: { scope },
  });
  const repoRoute = { method: "GET", url: REPO_URL, respond: azureJson({ id: GUID, defaultBranch: "refs/heads/main" }) };
  const payload = { rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }] };

  it("filters the read by repository and policy type", async () => {
    const stub = stubAzureFetch([
      repoRoute,
      { method: "GET", url: CONFIGS, respond: azureJson({ value: [] }) },
      { method: "POST", url: CONFIGS, respond: azureJson({ id: 1 }) },
    ]);
    await orgRulesetCreate("widgets", payload);
    const read = stub.requests.find((r) => r.method === "GET" && CONFIGS.test(r.url))?.url ?? "";
    expect(read).toContain(`repositoryId=${GUID}`);
    expect(read).toContain(`policyType=${AZURE_POLICY_MIN_REVIEWERS_TYPE}`);
  });

  it("finds an existing policy on a later page instead of creating a duplicate", async () => {
    const mine = reviews(7);
    function reviews(id: number) {
      return reviewers(id, [{ repositoryId: GUID, matchKind: "exact", refName: "refs/heads/main" }]);
    }
    const stub = stubAzureFetch([
      repoRoute,
      {
        method: "GET",
        url: CONFIGS,
        respond: (req) =>
          req.url.includes("continuationToken=p2")
            ? azureJson({ value: [mine] })
            : azureJson({ value: [], continuationToken: "p2" }),
      },
      { method: "PUT", url: /configurations\/7\?/, respond: azureJson({ id: 7 }) },
    ]);
    await orgRulesetCreate("widgets", payload);
    expect(stub.requests.some((r) => r.method === "POST")).toBe(false);
    expect(stub.requests.some((r) => r.method === "PUT")).toBe(true);
  });

  it("refuses to overwrite a policy that covers several scopes", async () => {
    const shared = reviewers(11, [
      { repositoryId: GUID, matchKind: "exact", refName: "refs/heads/main" },
      { repositoryId: "other", matchKind: "exact", refName: "refs/heads/main" },
    ]);
    const stub = stubAzureFetch([repoRoute, { method: "GET", url: CONFIGS, respond: azureJson({ value: [shared] }) }]);
    await expect(orgRulesetCreate("widgets", payload)).rejects.toThrow(/several scopes/);
    expect(stub.requests.some((r) => r.method === "PUT" || r.method === "POST")).toBe(false);
  });

  it("does not retire a policy that covers several scopes", async () => {
    const shared = reviewers(12, [
      { repositoryId: GUID, matchKind: "exact", refName: "refs/heads/old" },
      { repositoryId: "other", matchKind: "exact", refName: "refs/heads/old" },
    ]);
    const stub = stubAzureFetch([
      repoRoute,
      { method: "GET", url: CONFIGS, respond: azureJson({ value: [shared] }) },
      { method: "POST", url: CONFIGS, respond: azureJson({ id: 13 }) },
      { method: "DELETE", url: /configurations\/12\?/, respond: azureJson({}) },
    ]);
    await orgRulesetUpdate("widgets", "12", payload);
    expect(stub.requests.some((r) => r.method === "DELETE")).toBe(false);
  });

  it("lists a repository's policies through any scope entry", async () => {
    stubAzureFetch([
      repoRoute,
      { method: "GET", url: CONFIGS, respond: azureJson({ value: [reviewers(3, [{ repositoryId: "other" }, { repositoryId: GUID }])] }) },
    ]);
    const rows = JSON.parse(await orgRulesetsList("widgets")) as Array<{ id: string }>;
    expect(rows.map((r) => r.id)).toEqual(["3"]);
  });

  it("does not retire a policy that names no branch", async () => {
    const portalMade = reviewers(5, [{ repositoryId: GUID }]);
    const stub = stubAzureFetch([
      repoRoute,
      { method: "GET", url: CONFIGS, respond: azureJson({ value: [portalMade] }) },
      { method: "POST", url: CONFIGS, respond: azureJson({ id: 6 }) },
      { method: "DELETE", url: /configurations\/5\?/, respond: azureJson({}) },
    ]);
    await orgRulesetUpdate("widgets", "5", payload);
    expect(stub.requests.some((r) => r.method === "DELETE")).toBe(false);
  });
});

describe("merge policy", () => {
  interface Config {
    id: number;
    type: { id: string };
    isEnabled: boolean;
    isBlocking: boolean;
    settings: Record<string, unknown> & { scope: Array<Record<string, unknown>> };
  }
  const MAIN = { repositoryId: GUID, matchKind: "exact", refName: "refs/heads/main" };
  const reviewers = (id: number, creatorVoteCounts: boolean, scope: Array<Record<string, unknown>> = [MAIN], extra = {}): Config => ({
    id,
    type: { id: AZURE_POLICY_MIN_REVIEWERS_TYPE },
    isEnabled: true,
    isBlocking: true,
    settings: { minimumApproverCount: 1, creatorVoteCounts, allowDownvotes: true, resetOnSourcePush: true, scope, ...extra },
  });
  const build = (id: number, buildDefinitionId: number, displayName: string): Config => ({
    id,
    type: { id: AZURE_POLICY_BUILD_TYPE },
    isEnabled: true,
    isBlocking: true,
    settings: { buildDefinitionId, displayName, scope: [MAIN] },
  });

  /** A project that keeps its policies, so a test asserts the resulting state. */
  function project(initial: Config[], definitions: Array<Record<string, unknown>> = []) {
    let configs = initial;
    const idOf = (url: string) => Number(/configurations\/(\d+)/.exec(url)?.[1]);
    const stub = stubAzureFetch([
      { method: "GET", url: REPO_URL, respond: azureJson({ id: GUID, defaultBranch: "refs/heads/main" }) },
      { method: "GET", url: /\/_apis\/build\/definitions\?repositoryId=g1&/, respond: azureJson({ value: definitions }) },
      {
        method: "GET",
        url: CONFIGS,
        respond: (r) => azureJson({ value: configs.filter((c) => r.url.includes(`policyType=${c.type.id}`)) }),
      },
      {
        method: "POST",
        url: CONFIGS,
        respond: (r) => {
          configs = [...configs, { id: 100 + configs.length, ...(r.body as Omit<Config, "id">) }];
          return azureJson({});
        },
      },
      {
        method: "PUT",
        url: CONFIGS,
        respond: (r) => {
          configs = configs.map((c) => (c.id === idOf(r.url) ? { ...(r.body as Config), id: c.id } : c));
          return azureJson({});
        },
      },
      {
        method: "DELETE",
        url: CONFIGS,
        respond: (r) => {
          configs = configs.filter((c) => c.id !== idOf(r.url));
          return azureJson({}, 204);
        },
      },
    ]);
    const writes = () => stub.requests.filter((r) => r.method !== "GET");
    return { configs: () => configs, writes };
  }
  const CI = { id: 7, name: "ci", queueStatus: "enabled" };
  const LINT = { id: 8, name: "lint" };
  const payload = { rules: [{ type: "update" }, { type: "pull_request", parameters: { required_approving_review_count: 0 } }] };

  it.each<[string, unknown, boolean, string, boolean?]>([
    ["the author's vote does not count", reviewers(1, false), true, "restricted"],
    ["the author's vote counts", reviewers(1, true), true, "allowed"],
    ["no approval is needed", reviewers(1, false, [MAIN], { minimumApproverCount: 0 }), true, "allowed"],
    ["a project-wide policy restricts", reviewers(1, false, [{ repositoryId: null }]), false, "allowed", true],
    ["the policy is off", { ...reviewers(1, false), isEnabled: false }, false, "allowed"],
    ["the policy only advises", { ...reviewers(1, false), isBlocking: false }, false, "allowed"],
  ])("reads the setting when %s", async (_what, config, isProtected, selfMerge, inheritedRestriction = false) => {
    project([config as Config]);
    expect(await orgMergePolicyGet("widgets")).toEqual({ protected: isProtected, selfMerge, inheritedRestriction, requiredChecks: [] });
  });

  it("names the required pipelines, by id when the pipeline is gone", async () => {
    project([reviewers(1, true), build(2, 7, "x"), build(3, 99, "y")], [CI]);
    expect((await orgMergePolicyGet("widgets")).requiredChecks).toEqual(["ci", "99"]);
  });

  it("throws when the policies cannot be read", async () => {
    stubAzureFetch([
      { method: "GET", url: REPO_URL, respond: azureJson({ id: GUID, defaultBranch: "refs/heads/main" }) },
      { method: "GET", url: CONFIGS, respond: azureJson({ message: "no" }, 403) },
    ]);
    await expect(orgMergePolicyGet("widgets")).rejects.toThrow();
  });

  it("opens a repository, keeping the policy's other settings, and restricts it again", async () => {
    const before = reviewers(1, false, [MAIN], { minimumApproverCount: 2 });
    const p = project([before]);
    await orgMergePolicySet("widgets", { selfMerge: "allowed" });
    expect(p.configs()).toEqual([{ ...before, settings: { ...before.settings, creatorVoteCounts: true } }]);
    await orgMergePolicySet("widgets", { selfMerge: "restricted" });
    expect(p.configs()).toEqual([before]);
    await orgMergePolicySet("widgets", { selfMerge: "restricted" });
    expect(p.writes()).toHaveLength(2);
  });

  it("requires pipelines before it opens the repository", async () => {
    const p = project([reviewers(1, false)], [CI, LINT]);
    await orgMergePolicySet("widgets", { selfMerge: "allowed", requiredChecks: ["ci"] });
    expect(p.writes().map((r) => r.method)).toEqual(["POST", "PUT"]);
    expect(p.configs()[1]).toMatchObject({
      type: { id: AZURE_POLICY_BUILD_TYPE },
      isEnabled: true,
      isBlocking: true,
      settings: { buildDefinitionId: 7, scope: [MAIN] },
    });
  });

  it("drops a check it added, and never one someone else added", async () => {
    const p = project([reviewers(1, true), build(2, 7, "Required check: ci"), build(3, 8, "Team policy")], [CI, LINT]);
    await orgMergePolicySet("widgets", { requiredChecks: [] });
    expect(p.configs().map((c) => c.id)).toEqual([1, 3]);
  });

  it("does not add a second policy for a pipeline that is already required", async () => {
    const p = project([reviewers(1, true), build(3, 8, "Team policy")], [CI, LINT]);
    await orgMergePolicySet("widgets", { requiredChecks: ["lint"] });
    expect(p.writes()).toEqual([]);
  });

  it.each([
    ["is missing", [LINT], /no pipeline of that name/],
    ["is disabled", [{ ...CI, queueStatus: "disabled" }], /no pipeline of that name/],
    ["is not unique", [CI, { ...CI, id: 9 }], /several pipelines/],
  ])("changes nothing when a required pipeline %s", async (_what, definitions, message) => {
    const p = project([reviewers(1, false)], definitions);
    await expect(orgMergePolicySet("widgets", { selfMerge: "allowed", requiredChecks: ["ci"] })).rejects.toThrow(message);
    await expect(orgRulesetCreate("widgets", payload, { requiredChecks: ["ci"] })).rejects.toThrow(message);
    expect(p.writes()).toEqual([]);
  });

  it("refuses to rewrite a shared policy, naming it", async () => {
    const p = project([reviewers(1, false), reviewers(5, false, [MAIN, { ...MAIN, repositoryId: "other" }])]);
    await expect(orgMergePolicySet("widgets", { selfMerge: "allowed" })).rejects.toThrow(/policy 5 /);
    expect(p.writes()).toEqual([]);
  });

  it.each([
    ["a branch prefix", { repositoryId: GUID, matchKind: "prefix", refName: "refs/heads/" }],
    ["every branch", { repositoryId: GUID, refName: null }],
  ])("does not rewrite or remove policies whose one scope is %s", async (_what, scope) => {
    const check = build(2, 7, "Required check: ci");
    const p = project([reviewers(1, false, [scope]), { ...check, settings: { ...check.settings, scope: [scope] } }], [CI]);
    await expect(orgMergePolicySet("widgets", { selfMerge: "allowed" })).rejects.toThrow(/policy 1 /);
    await expect(orgMergePolicySet("widgets", { selfMerge: "allowed" }, { dryRun: true })).rejects.toThrow(/policy 1 /);
    await orgMergePolicySet("widgets", { requiredChecks: [] });
    expect(p.writes()).toEqual([]);
  });

  it("restricts the policy of the default branch, not a wider one", async () => {
    const p = project([reviewers(1, true, [{ repositoryId: GUID, matchKind: "prefix", refName: "refs/heads/" }]), reviewers(3, true)]);
    await orgMergePolicySet("widgets", { selfMerge: "restricted" }, { dryRun: true });
    expect(p.writes()).toEqual([]);
    await orgMergePolicySet("widgets", { selfMerge: "restricted" });
    expect(p.configs().map((c) => c.settings["creatorVoteCounts"])).toEqual([true, false]);
  });

  it("refuses a shared reviewers policy before it touches the required checks", async () => {
    const p = project([reviewers(5, false, [MAIN, { ...MAIN, repositoryId: "other" }]), build(2, 8, "Required check: lint")], [CI, LINT]);
    await expect(orgRulesetCreate("widgets", payload, { requiredChecks: ["ci"] })).rejects.toThrow(/several scopes/);
    expect(p.writes()).toEqual([]);
  });

  it.each([
    ["is shared with another repository and off", (c: Config): Config => ({ ...c, isEnabled: false, settings: { ...c.settings, scope: [MAIN, { ...MAIN, repositoryId: "other" }] } })],
    ["only covers some paths", (c: Config): Config => ({ ...c, settings: { ...c.settings, displayName: "Team policy", filenamePatterns: ["/src/*"] } })],
  ])("adds a policy of its own when the present one %s", async (_what, change) => {
    const present = change(build(2, 7, "Required check: ci"));
    const p = project([reviewers(1, true), present], [CI]);
    await orgMergePolicySet("widgets", { requiredChecks: ["ci"] });
    expect(p.configs()[1]).toEqual(present);
    expect(p.writes().map((r) => r.method)).toEqual(["POST"]);
  });

  it("creates nothing for an unprotected repository", async () => {
    const p = project([]);
    await expect(orgMergePolicySet("widgets", { selfMerge: "restricted" })).rejects.toThrow(/protects its default branch/);
    expect(p.writes()).toEqual([]);
  });

  it("applies the policy in a ruleset write: one approval, the author's vote, the checks first", async () => {
    const p = project([], [CI]);
    await orgRulesetCreate("widgets", payload, { selfMerge: "allowed", requiredChecks: ["ci"] });
    expect(p.configs().map((c) => c.type.id)).toEqual([AZURE_POLICY_BUILD_TYPE, AZURE_POLICY_MIN_REVIEWERS_TYPE]);
    expect(p.configs()[1]?.settings).toMatchObject({ minimumApproverCount: 1, creatorVoteCounts: true });
    expect(warnings).not.toContain("'update'");
  });

  it("a ruleset write without the setting keeps the weight of the author's vote", async () => {
    const p = project([reviewers(1, true)]);
    await orgRulesetUpdate("widgets", "0", payload);
    expect(p.configs()[0]?.settings["creatorVoteCounts"]).toBe(true);
  });

  it("a ruleset that is not enforced adds no required checks", async () => {
    const p = project([], [CI]);
    await orgRulesetCreate("widgets", { ...payload, enforcement: "evaluate" }, { requiredChecks: ["ci"] });
    expect(p.configs().map((c) => c.type.id)).toEqual([AZURE_POLICY_MIN_REVIEWERS_TYPE]);
  });

  it("offers the repository's enabled pipelines as checks", async () => {
    project([], [CI, LINT, { id: 9, name: "old", queueStatus: "disabled" }, { id: 10, name: "held", queueStatus: "paused" }]);
    expect(await pipelinesCheckNames("widgets")).toEqual(["ci", "lint"]);
  });
});
