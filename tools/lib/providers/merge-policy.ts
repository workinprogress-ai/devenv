// merge-policy.ts — the host-neutral merge policy of a repository's default
// branch, shared by the facade and both provider modules. How a host stores it
// (a ruleset rule, a branch policy) stays inside that provider.

/** Whether the protection of the branch lets an author merge their own pull
 * request without a bypass. Other rules, such as a number of approvals or
 * required checks, are separate and still apply. */
export type SelfMerge = "allowed" | "restricted";

export interface MergePolicy {
  /** The repository itself has the protection that carries the self-merge
   * setting. Protection inherited from an organization or project does not
   * count. */
  protected: boolean;
  /** The repository's own setting. */
  selfMerge: SelfMerge;
  /** Inherited protection stops an author from merging alone, whatever the
   * repository's own setting is; it cannot be changed from the repository. */
  inheritedRestriction: boolean;
  /** Names of the checks that must pass before a merge. */
  requiredChecks: string[];
}

/** What to change; an absent field is left as it is. */
export interface MergePolicyChange {
  selfMerge?: SelfMerge;
  /** The complete list: a check it does not name stops being required. */
  requiredChecks?: string[];
}
