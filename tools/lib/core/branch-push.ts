// branch-push.ts — push the checked-out branch under its own name, never by force.
//
// Everything that can be known beforehand is checked before the caller commits: a
// branch that must not be pushed is refused while nothing has changed yet. The push
// names its destination, so push.default and the upstream cannot send it elsewhere.
//
// Strip-only compatible: runs natively under `node <file>.ts`.

import { spawnSync } from "node:child_process";
import { notOnProtected } from "./commit-identity.ts";
import { getCurrentBranch, gitCheck } from "./git.ts";
import { isProtectedBranch } from "./protected-branch.ts";

export interface PushPlan {
  branch: string;
  remote: string;
  /** The remote-tracking ref of the branch, or null when it was never pushed. */
  remoteRef: string | null;
  setUpstream: boolean;
}

export type PushCheck = { ok: true; plan: PushPlan } | { ok: false; reason: string[] };

const config = (key: string): string => gitCheck(null, ["config", "--get", key]).out.trim();
const isAncestor = (a: string, b: string): boolean => gitCheck(null, ["merge-base", "--is-ancestor", a, b]).ok;

const FORCE_IS_THE_USERS = "a force push is the user's: git push --force-with-lease";

/** Whether the checked-out branch may be pushed, and where to. Reads only. */
export function planPush(): PushCheck {
  const branch = getCurrentBranch();
  if (branch === null || branch === "" || branch === "HEAD") return { ok: false, reason: ["HEAD is detached: there is no branch to push"] };
  if (isProtectedBranch(branch)) {
    return { ok: false, reason: [`'${branch}' is a protected branch and is never pushed to directly`, "work on a branch of its own and open a PR"] };
  }
  if (branch.startsWith("scratchpad/")) return { ok: false, reason: [`'${branch}' is a scratchpad branch; its commits never reach a remote`] };

  const remotes = gitCheck(null, ["remote"]).out.split("\n").map((r) => r.trim()).filter((r) => r !== "");
  const wanted = [config(`branch.${branch}.pushRemote`), config("remote.pushDefault"), config(`branch.${branch}.remote`), "origin"];
  const remote = wanted.find((r) => remotes.includes(r)) ?? (remotes.length === 1 ? remotes[0] : undefined);
  if (remote === undefined) return { ok: false, reason: ["this repository has no remote to push to"] };

  const ref = `refs/remotes/${remote}/${branch}`;
  const remoteRef = gitCheck(null, ["rev-parse", "--verify", "--quiet", ref]).ok ? ref : null;
  if (remoteRef !== null && !isAncestor(remoteRef, "HEAD")) {
    return {
      ok: false,
      reason: [`${remote}/${branch} has commits that '${branch}' does not have, so the push would need force`, `take them over first, or, if they were rewritten here, ${FORCE_IS_THE_USERS}`],
    };
  }
  const setUpstream = config(`branch.${branch}.remote`) !== remote || config(`branch.${branch}.merge`) !== `refs/heads/${branch}`;
  return { ok: true, plan: { branch, remote, remoteRef, setUpstream } };
}

export interface OutgoingCommit {
  sha: string;
  subject: string;
}

/**
 * The commits that the push would add to the remote branch, oldest first, without those of a
 * protected branch. One that is only on another ticket's branch counts: it goes along here too.
 */
export function outgoing(plan: PushPlan): OutgoingCommit[] {
  const log = gitCheck(null, ["log", "--reverse", "--format=%H%x00%s", "HEAD", ...(plan.remoteRef === null ? [] : [`^${plan.remoteRef}`]), ...notOnProtected(null, plan.remote), "--"]);
  if (!log.ok) throw new Error(`cannot list the commits to push: ${log.err.trim()}`);
  return log.out.split("\n").filter((l) => l !== "").map((l) => {
    const [sha = "", subject = ""] = l.split("\0");
    return { sha, subject };
  });
}

/** Why rewriting `sha` would make the planned push need force; null when it would not. */
export function rewriteNeedsForce(plan: PushPlan, sha: string): string[] | null {
  if (plan.remoteRef === null || !isAncestor(sha, plan.remoteRef)) return null;
  return [`the commit is already on ${plan.remote}/${plan.branch}, so pushing the rewritten one would need force`, `rewrite it without --push; ${FORCE_IS_THE_USERS}`];
}

/** Push HEAD to the branch's own name. git's output passes through; no password prompt can hang it. */
export function pushBranch(plan: PushPlan): boolean {
  const args = ["push", ...(plan.setUpstream ? ["--set-upstream"] : []), plan.remote, `HEAD:refs/heads/${plan.branch}`];
  return spawnSync("git", args, { stdio: "inherit", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).status === 0;
}
