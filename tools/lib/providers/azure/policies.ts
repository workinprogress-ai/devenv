// azure/policies.ts — Azure DevOps implementation of the ruleset surface:
// the repo-scoped policy configuration set is
// azure's analog of the other provider's org rulesets. Contract: throw
// ProviderError on failure; never process.exit.

import { ProviderError } from "../provider-core.ts";
import type { MergePolicy, MergePolicyChange } from "../merge-policy.ts";
import { azureHttp, azureHttpPaginate } from "./http.ts";
import { policyScopeCovers } from "./prs.ts";
import { azureBranchRef, azureRepoParts, azureUri } from "./urls.ts";
import {
  assertSingleScope,
  listPolicyConfigurations,
  policyOnRepo,
  repoGuidShared,
  repoPipelines,
  reposDefaultBranch,
  type PolicyConfiguration,
} from "./repos.ts";

/** The Minimum number of reviewers policy type id. */
export const AZURE_POLICY_MIN_REVIEWERS_TYPE = "fa4e907d-c16b-4a4c-9dfa-4906e5d171dd";

/** The Build validation policy type id. */
export const AZURE_POLICY_BUILD_TYPE = "0609b952-1397-4640-95ec-e00a01b2c241";

/** Marks the build policies this module made; only those are ever removed. */
const REQUIRED_CHECK_PREFIX = "Required check: ";

/** Project-scoped policy base for a repo spec's org and project. */
function policyBase(repo: string): string {
  const { org, project } = azureRepoParts(repo);
  return `https://dev.azure.com/${azureUri(org)}/${azureUri(project)}/_apis/policy`;
}

interface RulesetPayload {
  /** active (default) | evaluate | disabled. */
  enforcement?: string;
  conditions?: { ref_name?: { include?: string[] } };
  rules?: Array<{ type?: string; parameters?: Record<string, unknown> }>;
}

/** pull_request parameters that become part of the minimum-reviewers policy. */
const TRANSLATED_PR_PARAMETERS = new Set(["required_approving_review_count", "dismiss_stale_reviews_on_push"]);

/** The error for a ruleset that leaves no branch to protect. */
function noBranchError(verb: string): never {
  throw new ProviderError(
    `${verb}: the ruleset names no branch an Azure policy can protect; use refs/heads/<name>, ~DEFAULT_BRANCH or ~ALL (a branch pattern with a wildcard, a tag ref or a bare name does not qualify)`,
  );
}

/** The branches a ruleset applies to. No ref condition → the default branch.
 * Otherwise every explicit refs/heads/<name> in include, plus the default
 * branch when the list carries ~DEFAULT_BRANCH or ~ALL. A wildcard pattern
 * has no single branch to name — skipped with a warning. */
export function rulesetBranches(payload: RulesetPayload, defaultBranch: string): string[] {
  const includes = payload.conditions?.ref_name?.include ?? [];
  if (includes.length === 0) return [defaultBranch];
  const wildcards = includes.filter((i) => i.startsWith("refs/heads/") && i.includes("*"));
  if (wildcards.length > 0) {
    console.error(`WARN: azure ruleset: skipping a branch pattern with no single branch to protect: ${wildcards.join(",")}`);
  }
  const out: string[] = [];
  for (const inc of includes) {
    if (inc.startsWith("refs/heads/") && !inc.includes("*")) {
      out.push(inc.replace(/^refs\/heads\//, ""));
    }
  }
  if (includes.includes("~ALL")) {
    console.error("WARN: azure ruleset: ~ALL protects the default branch only (an Azure policy names one branch)");
  }
  if (includes.includes("~DEFAULT_BRANCH") || includes.includes("~ALL")) {
    out.push(defaultBranch);
  }
  return [...new Set(out.filter((b) => b !== ""))];
}

/** Translate a ruleset payload into azure policy documents. Only
 * pull_request becomes a policy (minimum reviewers); each other rule type and
 * each pull_request parameter without an Azure setting is named in one
 * warning, once. The payload's enforcement sets the policy's enabled and
 * blocking flags (evaluate is enabled but not blocking). A self-merge setting
 * needs at least one approval and decides whether the author's vote counts. */
export function translateRuleset(
  payload: RulesetPayload,
  repoGuid: string,
  branch: string,
  selfMerge?: MergePolicyChange["selfMerge"],
): Array<Record<string, unknown>> {
  if (repoGuid === "") throw new ProviderError("translate_ruleset: repo guid required");
  if (branch === "") throw new ProviderError("translate_ruleset: target branch required");
  const docs: Array<Record<string, unknown>> = [];
  const rules = payload.rules ?? [];
  const prRule = rules.find((r) => r.type === "pull_request");
  const untranslated = [...new Set(rules.map((r) => r.type ?? "").filter((t) => t !== "" && t !== "pull_request"))].filter(
    // The self-merge setting stands in for the update rule.
    (t) => t !== "update" || selfMerge === undefined,
  );
  for (const type of untranslated) {
    console.error(`WARN: translate_ruleset: rule '${type}' has no Azure policy equivalent — not translated`);
  }
  if (prRule !== undefined) {
    const params = prRule.parameters ?? {};
    for (const name of Object.keys(params)) {
      if (!TRANSLATED_PR_PARAMETERS.has(name)) {
        console.error(`WARN: translate_ruleset: pull_request parameter '${name}' has no Azure setting — ignored`);
      }
    }
    const given = params["required_approving_review_count"];
    const count = typeof given === "number" ? given : 1;
    let enforcement = payload.enforcement ?? "active";
    if (!["active", "evaluate", "disabled"].includes(enforcement)) {
      console.error(`WARN: translate_ruleset: unknown enforcement '${enforcement}' — treated as active`);
      enforcement = "active";
    }
    docs.push({
      type: { id: AZURE_POLICY_MIN_REVIEWERS_TYPE },
      isEnabled: enforcement !== "disabled",
      isBlocking: enforcement === "active",
      settings: {
        scope: [{ repositoryId: repoGuid, matchKind: "exact", refName: `refs/heads/${branch}` }],
        minimumApproverCount: selfMerge === undefined ? count : Math.max(1, count),
        creatorVoteCounts: selfMerge === "allowed",
        allowDownvotes: false,
        resetOnSourcePush: params["dismiss_stale_reviews_on_push"] === true,
      },
    });
  }
  if (docs.length === 0) {
    console.error(
      "WARN: translate_ruleset: no translatable rules in payload (only pull_request maps to an azure policy)",
    );
  }
  return docs;
}

/** List a repo's policy configurations, seam-shaped [{id,name,enforcement}]. */
export async function orgRulesetsList(repo: string): Promise<string> {
  const guid = await repoGuidShared(repo);
  const rows = (await listPolicyConfigurations(policyBase(repo), guid)).map((c) => ({
    id: String(c.id),
    name: c.type?.displayName ?? c.settings?.displayName ?? "policy",
    enforcement: c.isEnabled === true ? "active" : "disabled",
  }));
  return JSON.stringify(rows);
}

/** Get one policy configuration (raw JSON). */
export async function orgRulesetGet(repo: string, policyId: string): Promise<unknown> {
  return azureHttp("GET", `${policyBase(repo)}/configurations/${policyId}`);
}

/** Shared write path: for each branch × translated policy, update in place
 * when the repo+branch already carries one of the type (a retry after a
 * partial failure lands there), else POST. */
async function writeTranslated(
  repo: string,
  payload: RulesetPayload,
  verb: string,
  policy: MergePolicyChange,
): Promise<number> {
  const guid = await repoGuidShared(repo);
  const base = policyBase(repo);
  const defaultBranch = await reposDefaultBranch(repo);
  const branches = rulesetBranches(payload, defaultBranch);
  if (branches.length === 0) noBranchError(verb);
  const existing = await listPolicyConfigurations(base, guid, AZURE_POLICY_MIN_REVIEWERS_TYPE);
  // Resolved before any write, so an unknown pipeline name changes nothing.
  const checks = await resolveChecks(repo, policy.requiredChecks);
  const onRef = (ref: string): PolicyConfiguration | undefined =>
    existing.find((c) => (c.settings?.scope ?? []).some((e) => e.repositoryId === guid && e.refName === ref));
  const translated = branches.map((branch) => ({ branch, docs: translateRuleset(payload, guid, branch, policy.selfMerge) }));
  // Refused before any write, like an unknown pipeline.
  for (const { branch, docs } of translated) {
    const hit = docs.length > 0 ? onRef(`refs/heads/${branch}`) : undefined;
    if (hit !== undefined) assertSingleScope(hit);
  }
  let created = 0;
  for (const { branch, docs } of translated) {
    // Required checks first: they must be in force before self-merge opens.
    // They share the ruleset's enforcement, so only an active one gets them.
    if (docs.length > 0 && checks !== undefined && docs[0]!["isBlocking"] === true) {
      await requireChecks(base, guid, azureBranchRef(branch), checks);
    }
    for (const doc of docs) {
      const settings = doc.settings as { scope: Array<{ refName: string }>; minimumApproverCount: number; creatorVoteCounts: boolean };
      const hit = onRef(settings.scope[0]!.refName);
      if (policy.selfMerge === "allowed") warnOtherApprovals(settings);
      if (hit !== undefined) {
        // Without a setting to apply, the author's vote keeps its present weight.
        if (policy.selfMerge === undefined) settings.creatorVoteCounts = hit.settings?.["creatorVoteCounts"] === true;
        await azureHttp("PUT", `${base}/configurations/${hit.id}`, {
          body: JSON.stringify(doc),
        });
      } else {
        await azureHttp("POST", `${base}/configurations`, {
          body: JSON.stringify(doc),
        });
      }
      created++;
    }
  }
  return created;
}

/** Create policies from a ruleset payload. Creating the same ruleset twice is
 * safe (in-place update). Fails when nothing was written. */
export async function orgRulesetCreate(
  repo: string,
  payload: RulesetPayload,
  policy: MergePolicyChange = {},
): Promise<void> {
  const created = await writeTranslated(repo, payload, "org_ruleset_create", policy);
  if (created === 0) throw new ProviderError("org_ruleset_create: nothing written");
}

/** Update: write the payload's policies, then retire RULESET_ID when it is a
 * reviewers policy on this repo that no write reused (DELETE) — policies on
 * other branches, including portal-made ones, and other policy types are
 * never touched. A failed write leaves the previous protection in place
 * (throws before retirement). */
export async function orgRulesetUpdate(
  repo: string,
  policyId: string,
  payload: RulesetPayload,
  policy: MergePolicyChange = {},
): Promise<void> {
  const guid = await repoGuidShared(repo);
  const base = policyBase(repo);
  const created = await writeTranslated(repo, payload, "org_ruleset_update", policy);
  if (created === 0) {
    throw new ProviderError("org_ruleset_update: nothing written");
  }
  // Retire the replaced policy when no write reused it (its branch moved):
  // a reviewers policy on this repo, DELETEd. Kept ids are the ones writes
  // landed on in this call — writeTranslated does not surface them, so the
  // check is the state after: a policy still matching the payload's branches
  // was reused, anything else matching the id is retired.
  if (policyId === "") return;
  const existing = await listPolicyConfigurations(base, guid, AZURE_POLICY_MIN_REVIEWERS_TYPE);
  const replaced: PolicyConfiguration | undefined = existing.find((c) => String(c.id) === policyId);
  // A policy that names no branch (portal-made, prefix match) has nothing the
  // payload could have moved away from: it is left alone.
  const ref = replaced?.settings?.scope?.find((e) => e.repositoryId === guid)?.refName ?? "";
  // A policy shared with other scopes would lose them on deletion: it is left
  // alone, like one that names no branch.
  if (replaced !== undefined && policyOnRepo(replaced, guid) && ref !== "" && (replaced.settings?.scope ?? []).length === 1) {
    const defaultBranch = await reposDefaultBranch(repo);
    const payloadBranches = rulesetBranches(payload, defaultBranch).map(
      (b) => `refs/heads/${b}`,
    );
    if (payloadBranches.includes(ref)) return; // reused by a write
    console.error(
      `WARN: org_ruleset_update: retiring policy ${policyId} on ${ref}: the payload no longer covers it`,
    );
    await azureHttp("DELETE", `${base}/configurations/${policyId}`);
  }
}

// ---------------------------------------------------------------------------
// Merge policy: the minimum-reviewers policy (does the author's vote count?)
// and one build validation policy per required check (a pipeline).
// ---------------------------------------------------------------------------

type CoveringPolicy = PolicyConfiguration & { isBlocking?: boolean; isDeleted?: boolean };
type Pipeline = Awaited<ReturnType<typeof repoPipelines>>[number];

/** The pipelines a list of check names stands for. */
async function resolveChecks(repo: string, names: string[] | undefined): Promise<Pipeline[] | undefined> {
  if (names === undefined || names.length === 0) return names === undefined ? undefined : [];
  const definitions = await repoPipelines(repo);
  return names.map((name) => {
    const hits = definitions.filter((d) => d.name === name);
    if (hits.length === 1) return hits[0]!;
    throw new ProviderError(
      hits.length === 0
        ? `required check '${name}': '${repo}' has no pipeline of that name`
        : `required check '${name}': '${repo}' has several pipelines of that name (${hits.map((d) => d.id).join(", ")})`,
    );
  });
}

/** Whether a policy covers this one branch and nothing else. One scope entry
 * can still cover more: a prefix, or no branch at all. */
function onlyOn(c: CoveringPolicy, guid: string, ref: string, defaultRef?: string): boolean {
  const scope: Array<{ repositoryId?: string; refName?: string; matchKind?: string }> = c.settings?.scope ?? [];
  const e = scope[0];
  if (scope.length !== 1 || e === undefined || e.repositoryId !== guid) return false;
  const kind = (e.matchKind ?? "exact").toLowerCase();
  return (kind === "exact" && e.refName === ref) || (kind === "defaultbranch" && ref === defaultRef);
}

/** Whether this module made a build policy, and it still covers this branch
 * only: one extended to more is not rewritten or removed. */
const ownBuildPolicy = (c: CoveringPolicy, guid: string, ref: string): boolean =>
  String(c.settings?.displayName ?? "").startsWith(REQUIRED_CHECK_PREFIX) && onlyOn(c, guid, ref);

/** Say so when an author whose vote counts still needs somebody else. */
function warnOtherApprovals(settings: Record<string, unknown>): void {
  const count = Number(settings["minimumApproverCount"] ?? 1);
  if (count > 1 || settings["blockLastPusherVote"] === true) {
    console.error(`WARN: the reviewers policy still needs somebody else's vote (${count} approvals${settings["blockLastPusherVote"] === true ? ", the last pusher's vote is ignored" : ""})`);
  }
}

/** Make exactly these pipelines required on a branch. A policy someone made in
 * the portal is reused when it always covers the pipeline (one with a path
 * filter does not) and is never removed. */
async function requireChecks(base: string, guid: string, ref: string, checks: Pipeline[]): Promise<void> {
  const onBranch = (await listPolicyConfigurations(base, guid, AZURE_POLICY_BUILD_TYPE)).filter(
    (c): c is CoveringPolicy => (c.settings?.scope ?? []).some((e) => policyScopeCovers(e, guid, ref)),
  );
  for (const check of checks) {
    const forCheck = onBranch.filter((c) => c.settings?.["buildDefinitionId"] === check.id);
    const filtered = (c: CoveringPolicy): boolean => ((c.settings?.["filenamePatterns"] as unknown[] | null | undefined) ?? []).length > 0;
    if (forCheck.some((c) => c.isEnabled === true && c.isBlocking === true && !filtered(c))) continue;
    const mine = forCheck.find((c) => ownBuildPolicy(c, guid, ref));
    const body = JSON.stringify({
      type: { id: AZURE_POLICY_BUILD_TYPE },
      isEnabled: true,
      isBlocking: true,
      settings: {
        buildDefinitionId: check.id,
        displayName: `${REQUIRED_CHECK_PREFIX}${check.name}`,
        manualQueueOnly: false,
        // A result stays valid until the source branch changes; the pull
        // request need not be rebuilt when the target branch moves.
        queueOnSourceUpdateOnly: true,
        validDuration: 0,
        scope: [{ repositoryId: guid, matchKind: "exact", refName: ref }],
      },
    });
    await (mine !== undefined
      ? azureHttp("PUT", `${base}/configurations/${mine.id}`, { body })
      : azureHttp("POST", `${base}/configurations`, { body }));
  }
  const wanted = new Set(checks.map((c) => c.id));
  for (const c of onBranch) {
    if (wanted.has(Number(c.settings?.["buildDefinitionId"]))) continue;
    if (ownBuildPolicy(c, guid, ref)) await azureHttp("DELETE", `${base}/configurations/${c.id}`);
    else if (c.isEnabled === true && c.isBlocking === true) {
      console.error(`WARN: policy ${c.id} still requires pipeline ${String(c.settings?.["buildDefinitionId"])}; it was made or extended in the portal and is left alone`);
    }
  }
}

/** The enabled, blocking policies of one type that cover the default branch,
 * project-wide ones included. */
async function coveringPolicies(base: string, guid: string, ref: string, typeId: string): Promise<CoveringPolicy[]> {
  const all = await azureHttpPaginate<CoveringPolicy>(
    `${base}/configurations?repositoryId=${azureUri(guid)}&refName=${azureUri(ref)}&policyType=${typeId}`,
  );
  return all.filter(
    (c) =>
      c.type?.id === typeId &&
      c.isEnabled === true &&
      c.isBlocking === true &&
      c.isDeleted !== true &&
      (c.settings?.scope ?? []).some((e) => policyScopeCovers(e, guid, ref, ref)),
  );
}

const approvals = (c: CoveringPolicy): number => Number(c.settings?.["minimumApproverCount"] ?? 1);

/** Whether a reviewers policy ignores the author's vote. */
const restrictsAuthor = (c: CoveringPolicy): boolean => c.settings?.["creatorVoteCounts"] !== true && approvals(c) > 0;

async function policyTarget(repo: string): Promise<{ base: string; guid: string; ref: string }> {
  const guid = await repoGuidShared(repo);
  if (guid === "") throw new ProviderError(`repository '${repo}' not found`);
  return { base: policyBase(repo), guid, ref: azureBranchRef(await reposDefaultBranch(repo)) };
}

/** Read the default branch's merge policy. */
export async function orgMergePolicyGet(repo: string): Promise<MergePolicy> {
  const { base, guid, ref } = await policyTarget(repo);
  const reviewers = await coveringPolicies(base, guid, ref, AZURE_POLICY_MIN_REVIEWERS_TYPE);
  const builds = await coveringPolicies(base, guid, ref, AZURE_POLICY_BUILD_TYPE);
  const names = new Map(builds.length > 0 ? (await repoPipelines(repo)).map((d) => [d.id, d.name]) : []);
  const checks = builds.map((c) => {
    const id = Number(c.settings?.["buildDefinitionId"]);
    return names.get(id) ?? String(id);
  });
  const own = reviewers.filter((c) => policyOnRepo(c, guid));
  return {
    protected: own.length > 0,
    selfMerge: own.some(restrictsAuthor) ? "restricted" : "allowed",
    inheritedRestriction: reviewers.some((c) => !own.includes(c) && restrictsAuthor(c)),
    requiredChecks: [...new Set(checks)],
  };
}

/** Change the merge policy in the policies that protect the default branch
 * now. A policy that also covers other repositories or branches is not
 * rewritten: that is an error naming it. Creates no reviewers policy.
 * `dryRun` makes every check and writes nothing. */
export async function orgMergePolicySet(repo: string, change: MergePolicyChange, opts: { dryRun?: boolean } = {}): Promise<void> {
  const { base, guid, ref } = await policyTarget(repo);
  const reviewers = await coveringPolicies(base, guid, ref, AZURE_POLICY_MIN_REVIEWERS_TYPE);
  const own = reviewers.filter((c) => onlyOn(c, guid, ref, ref));
  if (!reviewers.some((c) => policyOnRepo(c, guid))) {
    throw new ProviderError(`no reviewers policy of '${repo}' protects its default branch`);
  }
  const checks = await resolveChecks(repo, change.requiredChecks);

  let edits: CoveringPolicy[] = [];
  if (change.selfMerge === "allowed") {
    edits = reviewers.filter(restrictsAuthor);
    const shared = edits.filter((c) => !own.includes(c));
    if (shared.length > 0) {
      throw new ProviderError(
        `policy ${shared.map((c) => c.id).join(", ")} does not count the author's vote and also covers other repositories or branches; edit it in the Azure DevOps portal`,
      );
    }
    for (const c of reviewers) warnOtherApprovals(c.settings ?? {});
  } else if (change.selfMerge === "restricted" && !reviewers.some((c) => policyOnRepo(c, guid) && restrictsAuthor(c))) {
    if (own[0] === undefined) throw new ProviderError(`'${repo}' has no reviewers policy for its default branch alone; restrict it in the Azure DevOps portal`);
    edits = [own[0]];
  }

  if (opts.dryRun === true) return;

  // Required checks first: they must be in force before self-merge opens.
  if (checks !== undefined) await requireChecks(base, guid, ref, checks);
  for (const c of edits) {
    await azureHttp("PUT", `${base}/configurations/${c.id}`, {
      body: JSON.stringify({
        type: { id: AZURE_POLICY_MIN_REVIEWERS_TYPE },
        isEnabled: c.isEnabled,
        isBlocking: c.isBlocking,
        settings: { ...c.settings, minimumApproverCount: Math.max(1, approvals(c)), creatorVoteCounts: change.selfMerge === "allowed" },
      }),
    });
  }
}
