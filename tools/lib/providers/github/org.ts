// github/org.ts - GitHub implementation of the org domain facade: rulesets.
//
// Ports the provider_org_rulesets_* verbs the repo-types domain consumes
// (configure_rulesets_for_type). The rest of the org domain (releases,
// packages, feeds, issue-types beyond the issues.ts mirror) ports with its
// consuming batch per the family-batch doctrine. All ruleset endpoints are
// repository-scoped REST (`repos/{repo}/rulesets`).

import { ProviderError, providerDeclareCapability, providerRequireCapability } from "../provider-core.ts";
import { readFileSync } from "node:fs";
import type { MergePolicy, MergePolicyChange } from "../merge-policy.ts";
import { ghApi, ghApiSync, type GhResult } from "./transport.ts";

// Capability declarations (bash org.bash's declarations, carried over).
providerDeclareCapability("rulesets");

/** List rulesets for a repo (paginated). Returns gh's raw JSON array. */
export function orgRulesetsList(repo: string): string {
  providerRequireCapability("rulesets");
  const r = ghApiSync(["api", `repos/${repo}/rulesets`, "--paginate"], { tolerateFailure: true });
  if (r.status !== 0) throw new Error(`orgRulesetsList failed for '${repo}': ${r.stderr.trim()}`);
  return r.stdout;
}

/** Get a single ruleset (host-shaped). */
export function orgRulesetGet(repo: string, id: string): string {
  providerRequireCapability("rulesets");
  const r = ghApiSync(["api", `repos/${repo}/rulesets/${id}`], { tolerateFailure: true });
  if (r.status !== 0) throw new Error(`orgRulesetGet failed for '${repo}' '${id}': ${r.stderr.trim()}`);
  return r.stdout;
}

export interface RulesetMutationResult {
  ok: boolean;
  /** gh's own error text (name conflict, 403 upgrade guidance, ...) — the
   * caller classifies it the way bash's configure_rulesets_for_type did. */
  stderr: string;
}

function sendRuleset(method: "POST" | "PUT", path: string, body: unknown): RulesetMutationResult {
  const r = ghApiSync(["api", "--input", "-", "-X", method, path], { input: JSON.stringify(body), tolerateFailure: true });
  return { ok: r.status === 0, stderr: r.stderr };
}

/** Create a ruleset from a JSON payload file, with a merge policy worked into
 * its rules: one request, so the branch is never briefly protected by the
 * file's rules alone. */
export function orgRulesetCreate(repo: string, payloadFile: string, policy: MergePolicyChange = {}): RulesetMutationResult {
  providerRequireCapability("rulesets");
  if (policy.selfMerge === undefined && policy.requiredChecks === undefined) {
    const r = ghApiSync(["api", "--input", payloadFile, "-X", "POST", `repos/${repo}/rulesets`], { tolerateFailure: true });
    return { ok: r.status === 0, stderr: r.stderr };
  }
  const payload = JSON.parse(readFileSync(payloadFile, "utf8")) as { rules?: Rule[] };
  return sendRuleset("POST", `repos/${repo}/rulesets`, { ...payload, rules: rulesWithMergePolicy(payload.rules ?? [], policy) });
}

/** Update a ruleset from a JSON payload file, with the merge policy worked in
 * the same way. The checks the ruleset requires now are kept, with their
 * settings, unless the policy lists the required checks. */
export function orgRulesetUpdate(repo: string, id: string, payloadFile: string, policy: MergePolicyChange = {}): RulesetMutationResult {
  providerRequireCapability("rulesets");
  const payload = JSON.parse(readFileSync(payloadFile, "utf8")) as { rules?: Rule[] };
  let present: Rule[] | undefined;
  try {
    present = (JSON.parse(orgRulesetGet(repo, id)) as { rules?: Rule[] }).rules;
  } catch (err) {
    return { ok: false, stderr: err instanceof Error ? err.message : String(err) };
  }
  if (!Array.isArray(present)) return { ok: false, stderr: `ruleset ${id} of '${repo}' cannot be read in full` };
  const rules = rulesWithMergePolicy(withPresentChecks(payload.rules ?? [], present), policy);
  return sendRuleset("PUT", `repos/${repo}/rulesets/${id}`, { ...payload, rules });
}

// ---------------------------------------------------------------------------
// Merge policy: the `update` rule ("Restrict updates", which only bypass
// actors pass, merges included) and the `required_status_checks` rule.
// ---------------------------------------------------------------------------

interface Rule {
  type: string;
  parameters?: Record<string, unknown>;
}

/** A rule in force on a branch, with the ruleset it comes from. */
interface BranchRule extends Rule {
  ruleset_id: number;
  ruleset_source_type: string;
  ruleset_source: string;
}

type StatusCheck = Record<string, unknown> & { context: string };

const statusChecks = (r: Rule | undefined): StatusCheck[] => (r?.parameters?.["required_status_checks"] as StatusCheck[] | undefined) ?? [];

/** A ruleset file's rules, with the checks required now added to the file's
 * own. For a check in both, the present settings win. */
function withPresentChecks(rules: Rule[], present: Rule[]): Rule[] {
  const now = present.find((r) => r.type === "required_status_checks");
  if (now === undefined) return rules;
  const fromFile = rules.find((r) => r.type === "required_status_checks");
  const kept = statusChecks(now);
  const added = statusChecks(fromFile).filter((c) => !kept.some((k) => k.context === c.context));
  const merged: Rule = { ...now, parameters: { ...fromFile?.parameters, ...now.parameters, required_status_checks: [...kept, ...added] } };
  return fromFile === undefined ? [...rules, merged] : rules.map((r) => (r === fromFile ? merged : r));
}

/** The rules with the policy applied; every other rule is kept as it is, and
 * so are the settings of a check that stays required. */
function rulesWithMergePolicy(rules: Rule[], policy: MergePolicyChange): Rule[] {
  let out = rules;
  if (policy.selfMerge === "allowed") out = out.filter((r) => r.type !== "update");
  if (policy.selfMerge === "restricted" && !out.some((r) => r.type === "update")) out = [...out, { type: "update" }];
  if (policy.requiredChecks !== undefined) {
    const wanted = policy.requiredChecks;
    const at = out.findIndex((r) => r.type === "required_status_checks");
    const present = statusChecks(out[at]);
    const same = wanted.every((c) => present.some((p) => p.context === c)) && present.every((p) => wanted.includes(p.context));
    const rule: Rule = {
      type: "required_status_checks",
      parameters: {
        // A pull request need not be rebased onto the latest default branch first.
        strict_required_status_checks_policy: false,
        ...out[at]?.parameters,
        required_status_checks: wanted.flatMap((context) => {
          const kept = present.filter((c) => c.context === context);
          return kept.length > 0 ? kept : [{ context }];
        }),
      },
    };
    const required = wanted.length > 0 ? [rule] : [];
    if (!same || (at >= 0 && wanted.length === 0)) out = at < 0 ? [...out, ...required] : out.toSpliced(at, 1, ...required);
  }
  const approvals = Number(out.find((r) => r.type === "pull_request")?.parameters?.["required_approving_review_count"] ?? 0);
  if (policy.selfMerge === "allowed" && approvals > 0) {
    console.error(`WARN: the ruleset still asks for ${approvals} approval(s), which on GitHub an author cannot give`);
  }
  return out;
}

/** The rules in force on the default branch. GitHub matches the rulesets to
 * the branch and leaves out disabled ones. An answer that does not name each
 * rule's ruleset is an error: it must never read as "no protection". */
function defaultBranchRules(repo: string): { branch: string; rules: BranchRule[] } {
  providerRequireCapability("rulesets");
  const view = ghApiSync(["api", `repos/${repo}`, "--jq", ".default_branch"], { tolerateFailure: true });
  const branch = view.stdout.trim();
  if (view.status !== 0 || branch === "" || branch === "null") {
    throw new ProviderError(`could not read the default branch of '${repo}': ${view.stderr.trim()}`);
  }
  const r = ghApiSync(["api", `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`, "--paginate", "--slurp"], {
    tolerateFailure: true,
  });
  if (r.status !== 0) throw new ProviderError(`could not read the branch rules of '${repo}': ${r.stderr.trim()}`);
  let pages: unknown;
  try {
    pages = JSON.parse(r.stdout);
  } catch {
    pages = null;
  }
  const rules = Array.isArray(pages) ? (pages.flat() as Array<Partial<BranchRule>>) : null;
  if (
    rules === null ||
    rules.some((x) => typeof x?.type !== "string" || typeof x.ruleset_id !== "number" || typeof x.ruleset_source_type !== "string")
  ) {
    throw new ProviderError(`unexpected answer for the branch rules of '${repo}'`);
  }
  return { branch, rules: rules as BranchRule[] };
}

const ownRules = (rules: BranchRule[]): BranchRule[] => rules.filter((r) => r.ruleset_source_type === "Repository");

/** Read the default branch's merge policy. */
export function orgMergePolicyGet(repo: string): MergePolicy {
  const { rules } = defaultBranchRules(repo);
  const own = ownRules(rules);
  const checks = rules.flatMap((r) => (r.type === "required_status_checks" ? statusChecks(r) : [])).map((c) => c.context);
  return {
    // A ruleset that only stops deletion, say, carries no merge setting.
    protected: own.some((r) => r.type === "pull_request" || r.type === "update"),
    selfMerge: own.some((r) => r.type === "update") ? "restricted" : "allowed",
    inheritedRestriction: rules.some((r) => r.type === "update" && !own.includes(r)),
    requiredChecks: [...new Set(checks)],
  };
}

/** Change the merge policy in the rulesets that protect the default branch
 * now. Rulesets are found by the branch they cover, not by name, so a renamed
 * or duplicate one cannot keep blocking. A ruleset that also covers other
 * branches is not rewritten: when one has to change, that is an error naming
 * it. Creates no ruleset. `dryRun` makes every check and writes nothing. */
export function orgMergePolicySet(repo: string, change: MergePolicyChange, opts: { dryRun?: boolean } = {}): RulesetMutationResult {
  const { branch, rules } = defaultBranchRules(repo);
  const inherited = rules.find((r) => r.type === "update" && r.ruleset_source_type !== "Repository");
  if (change.selfMerge === "allowed" && inherited !== undefined) {
    return {
      ok: false,
      stderr: `ruleset ${inherited.ruleset_id} of ${inherited.ruleset_source} restricts updates; it cannot be changed from the repository`,
    };
  }

  // Everything is read and checked before the first write.
  const own = [...new Set(ownRules(rules).map((r) => r.ruleset_id))].map((id) => {
    const body = JSON.parse(orgRulesetGet(repo, String(id))) as Record<string, unknown> & {
      rules?: Rule[];
      conditions?: { ref_name?: { include?: string[] } };
    };
    const covers = body.conditions?.ref_name?.include ?? [];
    return {
      id,
      body,
      covers,
      rules: body.rules ?? [],
      onlyDefault: covers.every((ref) => ref === "~DEFAULT_BRANCH" || ref === `refs/heads/${branch}`),
    };
  });
  const has = (r: { rules: Rule[] }, type: string): boolean => r.rules.some((x) => x.type === type);
  const checksOf = (r: { rules: Rule[] }): string[] => statusChecks(r.rules.find((x) => x.type === "required_status_checks")).map((c) => c.context);
  // What has to be added goes into one ruleset, preferably one made for it.
  const candidates = own.filter((r) => r.onlyDefault);
  const main =
    candidates.find((r) => has(r, "required_status_checks")) ?? candidates.find((r) => has(r, "pull_request")) ?? candidates[0] ?? own[0];
  if (main === undefined) return { ok: false, stderr: `no ruleset of '${repo}' protects its default branch` };

  const restricted = own.some((r) => has(r, "update"));
  // The restriction needs a ruleset with a bypass list: in one without, it
  // would keep admins from merging too.
  const passable = candidates.filter((r) => !Array.isArray(r.body["bypass_actors"]) || r.body["bypass_actors"].length > 0);
  const gate = passable.find((r) => has(r, "pull_request")) ?? passable[0];
  if (change.selfMerge === "restricted" && !restricted && gate === undefined) {
    return { ok: false, stderr: `no ruleset for the default branch of '${repo}' alone has a bypass list; restricting merges would stop admins too` };
  }
  const elsewhere = own.filter((r) => r !== main).flatMap(checksOf);
  const edits: Array<{ id: number; body: unknown }> = [];
  // The main ruleset goes first: it carries the required checks, which must be
  // in force before the last restriction is lifted.
  for (const r of [main, ...own.filter((x) => x !== main)]) {
    const edit: MergePolicyChange = {};
    if (change.selfMerge === "allowed") edit.selfMerge = "allowed";
    if (change.selfMerge === "restricted" && !restricted && r === gate) edit.selfMerge = "restricted";
    if (change.requiredChecks !== undefined) {
      // The list is complete, so no ruleset may keep requiring more; a check
      // another ruleset requires already is not added a second time.
      const present = checksOf(r);
      edit.requiredChecks = change.requiredChecks.filter((c) => present.includes(c) || (r === main && !elsewhere.includes(c)));
    }
    const next = rulesWithMergePolicy(r.rules, edit);
    if (JSON.stringify(next) === JSON.stringify(r.rules)) continue;
    // GitHub leaves bypass_actors out for a caller who may not edit the
    // ruleset; writing without it could drop the bypass list.
    if (!Array.isArray(r.body["bypass_actors"])) {
      return { ok: false, stderr: `ruleset ${r.id} of '${repo}' cannot be read in full (permission to edit rulesets is needed)` };
    }
    if (!r.onlyDefault) {
      return { ok: false, stderr: `ruleset ${r.id} of '${repo}' also covers other branches (${r.covers.join(", ")}); edit it on GitHub` };
    }
    const { name, target, enforcement, conditions, bypass_actors } = r.body;
    edits.push({ id: r.id, body: { name, target, enforcement, conditions, bypass_actors, rules: next } });
  }
  if (opts.dryRun === true) return { ok: true, stderr: "" };
  const written: number[] = [];
  for (const { id, body } of edits) {
    const sent = sendRuleset("PUT", `repos/${repo}/rulesets/${id}`, body);
    if (!sent.ok) {
      return { ok: false, stderr: `ruleset ${id}: ${sent.stderr.trim()}${written.length > 0 ? ` (already changed: ruleset ${written.join(", ")})` : ""}` };
    }
    written.push(id);
  }
  return { ok: true, stderr: "" };
}

// ghApi is imported for interface parity with the other domain modules; the
// ruleset verbs above use the sync transport because callers branch on their output synchronously.
export { ghApi };

/** List releases for a repo, newest first. Flags (--limit N, --json FIELDS)
 * forward to gh verbatim. */
export function orgReleasesList(repo: string, flags: string[]): string {
  if (repo === "" || !repo.includes("/")) {
    throw new Error("orgReleasesList: repo must be owner/repo form");
  }
  const r = ghApiSync(["release", "list", "-R", repo, ...flags], { tolerateFailure: true });
  if (r.status !== 0) throw new Error(`orgReleasesList failed for '${repo}': ${r.stderr.trim()}`);
  return r.stdout;
}

/** The REST scope of a package query: one repository's packages, else the
 * owner's. */
function packagesScope(owner: string, repo: string | undefined): string {
  return repo !== undefined && repo !== "" ? `/repos/${owner}/${repo}` : `/users/${owner}`;
}

/** Query GitHub Packages (REST); `paginate` follows every page and slurps
 * them into one JSON array of pages. The result is gh's own, failure
 * included: callers classify an empty answer and an error-shaped one
 * differently. */
export async function orgPackagesQuery(owner: string, opts: { type?: string; repo?: string; paginate?: boolean } = {}): Promise<GhResult> {
  const args = ["api", `${packagesScope(owner, opts.repo)}/packages`, "--method", "GET"];
  if (opts.paginate === true) args.push("--paginate", "--slurp");
  if (opts.type !== undefined && opts.type !== "") args.push("-f", `package_type=${opts.type}`);
  return ghApi(args, { tolerateFailure: true });
}

/** Query the versions of one GitHub package (REST); `paginate` follows every
 * page and slurps them into one JSON array of pages. The result is gh's own,
 * failure included. */
export async function orgPackageVersionsQuery(
  owner: string,
  type: string,
  name: string,
  opts: { repo?: string; paginate?: boolean } = {},
): Promise<GhResult> {
  const args = ["api", `${packagesScope(owner, opts.repo)}/packages/${type}/${name}/versions`];
  if (opts.paginate === true) args.push("--paginate", "--slurp");
  return ghApi(args, { tolerateFailure: true });
}
