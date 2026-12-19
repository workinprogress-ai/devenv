// harness/channel-promote-fixtures.ts — throwaway origin + clone fixtures for the
// release-channel divergence scenarios (a tagged master hotfix, a change that
// landed on two channels under different hashes, hand-resolved and amended
// picks, conflicting and merge-containing replays, and an origin that refuses
// non-fast-forward pushes). Every builder starts from a fresh fixture holding
// only a `base` commit on master, pushes the branches it needs to the origin,
// and leaves the clone on master.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const IDENTITY = {
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test",
};

export interface GitResult { status: number; out: string }

export interface ChannelFixture {
  dir: string;
  origin: string;
  clone: string;
  /** Run git in `cwd` (default: the clone). */
  git(args: string[], cwd?: string, env?: Record<string, string>): GitResult;
  /** Write `content` to `file`, commit it on the current branch, return the new sha. */
  commit(file: string, content: string, message: string, date?: string): string;
  /** Switch to `branch`, creating it from `startPoint` (default: HEAD) when it does not exist. */
  checkout(branch: string, startPoint?: string): void;
  /** The origin's current tip of `branch`. */
  originTip(branch: string): string;
}

const BASE_FILE = "one\ntwo\nthree\n";
const DEFAULT_DATE = "2026-01-01T00:00:00Z";

/** A fresh origin (bare) + clone, with `base` pushed to master. */
export function createChannelFixture(dir: string): ChannelFixture {
  const origin = join(dir, "origin.git");
  const clone = join(dir, "clone");
  const home = join(dir, "home");
  mkdirSync(origin, { recursive: true });
  mkdirSync(home, { recursive: true });

  const env = (extra: Record<string, string> = {}): Record<string, string> => ({
    ...(process.env as Record<string, string>),
    ...IDENTITY,
    HOME: home,
    GIT_AUTHOR_DATE: DEFAULT_DATE,
    GIT_COMMITTER_DATE: DEFAULT_DATE,
    ...extra,
  });

  const git = (args: string[], cwd: string = clone, extra: Record<string, string> = {}): GitResult => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env: env(extra) });
    return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
  };

  git(["init", "-q", "--bare", "-b", "master", origin], origin);
  git(["clone", "-q", origin, clone], dir);

  const fx: ChannelFixture = {
    dir,
    origin,
    clone,
    git,
    commit(file, content, message, date = DEFAULT_DATE) {
      writeFileSync(join(clone, file), content);
      git(["add", file]);
      const r = git(["commit", "-q", "-m", message], clone, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
      if (r.status !== 0) throw new Error(`fixture commit failed: ${r.out}`);
      return git(["rev-parse", "HEAD"]).out.trim();
    },
    checkout(branch, startPoint) {
      const exists = git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0;
      const args = exists ? ["checkout", "-q", branch] : ["checkout", "-q", "-b", branch, ...(startPoint ? [startPoint] : [])];
      const r = git(args);
      if (r.status !== 0) throw new Error(`fixture checkout failed: ${r.out}`);
    },
    originTip(branch) {
      return git(["rev-parse", `refs/heads/${branch}`], origin).out.trim();
    },
  };

  fx.commit("a.txt", BASE_FILE, "base");
  git(["push", "-q", "origin", "master"]);
  return fx;
}

function push(fx: ChannelFixture, ...branches: string[]): void {
  const r = fx.git(["push", "-q", "origin", ...branches]);
  if (r.status !== 0) throw new Error(`fixture push failed: ${r.out}`);
}

/** Replace line 2 of a.txt (the line every scenario edits) with `line`. */
function a(line: string, rest = "three\n"): string {
  return `one\n${line}\n${rest}`;
}

export interface TaggedMasterHotfix { base: string; beta1: string; canary1: string; hotfix: string }

/** master carries a tagged hotfix (`v1.0.1`) that beta and canary lack; canary descends from beta. */
export function scenarioTaggedMasterHotfix(fx: ChannelFixture): TaggedMasterHotfix {
  const base = fx.git(["rev-parse", "HEAD"]).out.trim();
  fx.git(["tag", "-a", "-m", "v1.0.0", "v1.0.0"]);
  fx.checkout("channels/beta", base);
  const beta1 = fx.commit("b.txt", "beta\n", "feat: beta change");
  fx.checkout("channels/canary", beta1);
  const canary1 = fx.commit("c.txt", "canary\n", "feat: canary change");
  fx.checkout("master");
  const hotfix = fx.commit("hotfix.txt", "hotfix\n", "fix: hotfix on master");
  fx.git(["tag", "-a", "-m", "v1.0.1", "v1.0.1"]);
  push(fx, "master", "channels/beta", "channels/canary", "--tags");
  return { base, beta1, canary1, hotfix };
}

export interface DuplicateOnBoth { base: string; betaCopy: string; canaryCopy: string; canaryOnly: string[] }

/** The same change (same patch and message, different dates) landed on beta and on canary; canary also has two commits of its own. */
export function scenarioDuplicateOnBoth(fx: ChannelFixture): DuplicateOnBoth {
  const base = fx.git(["rev-parse", "HEAD"]).out.trim();
  fx.checkout("channels/beta", base);
  const betaCopy = fx.commit("a.txt", a("TWO"), "fix: shared change", "2026-01-02T00:00:00Z");
  fx.checkout("channels/canary", base);
  const canaryCopy = fx.commit("a.txt", a("TWO"), "fix: shared change", "2026-01-03T00:00:00Z");
  const c1 = fx.commit("c1.txt", "c1\n", "feat: canary one", "2026-01-04T00:00:00Z");
  const c2 = fx.commit("c2.txt", "c2\n", "feat: canary two", "2026-01-05T00:00:00Z");
  fx.checkout("master");
  push(fx, "channels/beta", "channels/canary");
  return { base, betaCopy, canaryCopy, canaryOnly: [c1, c2] };
}

export interface HandResolvedPick { base: string; original: string; pick: string }

/** master holds a hand-resolved copy of a canary commit (different patch) that cites the original with `(cherry picked from commit ...)`. */
export function scenarioHandResolvedPick(fx: ChannelFixture): HandResolvedPick {
  const base = fx.git(["rev-parse", "HEAD"]).out.trim();
  fx.checkout("channels/canary", base);
  const original = fx.commit("a.txt", a("TWO"), "fix: hotfix", "2026-01-02T00:00:00Z");
  fx.checkout("master");
  const pick = fx.commit("a.txt", a("TWO", "three\nfour\n"), `fix: hotfix\n\n(cherry picked from commit ${original})`, "2026-01-03T00:00:00Z");
  fx.checkout("channels/beta", base);
  fx.checkout("master");
  push(fx, "master", "channels/beta", "channels/canary");
  return { base, original, pick };
}

export const AMENDED_CHANGE_ID = "Change-Id: Amended0000A";

export interface AmendedAfterPick { base: string; masterCopy: string; canaryAmended: string }

/** The same Change-Id on master and canary but different patches and no citation: the canary commit was amended after its copy landed on master. */
export function scenarioAmendedAfterPick(fx: ChannelFixture): AmendedAfterPick {
  const base = fx.git(["rev-parse", "HEAD"]).out.trim();
  fx.checkout("channels/canary", base);
  const canaryAmended = fx.commit("a.txt", a("TWO-AMENDED"), `fix: hotfix\n\n${AMENDED_CHANGE_ID}`, "2026-01-03T00:00:00Z");
  fx.checkout("master");
  const masterCopy = fx.commit("a.txt", a("TWO"), `fix: hotfix\n\n${AMENDED_CHANGE_ID}`, "2026-01-02T00:00:00Z");
  push(fx, "master", "channels/canary");
  return { base, masterCopy, canaryAmended };
}

export interface ConflictingReplay { base: string; masterEdit: string; betaEdit: string }

/** master and beta edit the same line differently, so replaying beta onto master conflicts. */
export function scenarioConflictingReplay(fx: ChannelFixture): ConflictingReplay {
  const base = fx.git(["rev-parse", "HEAD"]).out.trim();
  fx.checkout("channels/beta", base);
  const betaEdit = fx.commit("a.txt", a("beta line"), "feat: beta edits line two", "2026-01-02T00:00:00Z");
  fx.checkout("master");
  const masterEdit = fx.commit("a.txt", a("master line"), "fix: master edits line two", "2026-01-03T00:00:00Z");
  push(fx, "master", "channels/beta");
  return { base, masterEdit, betaEdit };
}

export interface MergeInRange { base: string; merge: string }

/** canary's own range contains a merge commit; beta and master stay at base. */
export function scenarioMergeInRange(fx: ChannelFixture): MergeInRange {
  const base = fx.git(["rev-parse", "HEAD"]).out.trim();
  fx.checkout("side", base);
  fx.commit("s.txt", "side\n", "feat: side work", "2026-01-02T00:00:00Z");
  fx.checkout("channels/canary", base);
  fx.commit("c.txt", "canary\n", "feat: canary work", "2026-01-03T00:00:00Z");
  const m = fx.git(["merge", "-q", "--no-ff", "-m", "merge side into canary", "side"], fx.clone, { GIT_AUTHOR_DATE: "2026-01-04T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-04T00:00:00Z" });
  if (m.status !== 0) throw new Error(`fixture merge failed: ${m.out}`);
  const merge = fx.git(["rev-parse", "HEAD"]).out.trim();
  fx.checkout("master");
  fx.git(["branch", "channels/beta", base]);
  push(fx, "channels/beta", "channels/canary");
  return { base, merge };
}

/** Make the origin refuse non-fast-forward updates (so a force-push is rejected server-side). */
export function denyNonFastForwards(fx: ChannelFixture): void {
  const r = fx.git(["config", "receive.denyNonFastForwards", "true"], fx.origin);
  if (r.status !== 0) throw new Error(`fixture config failed: ${r.out}`);
}
