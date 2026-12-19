// The replay engine and the diverged-channel plan, against throwaway origins.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pairCommits, replayCommits, tagsOrphanedByRewrite } from "../../lib/domain/channel-replay.ts";
import {
  createChannelFixture,
  denyNonFastForwards,
  scenarioAmendedAfterPick,
  scenarioConflictingReplay,
  scenarioDuplicateOnBoth,
  scenarioHandResolvedPick,
  scenarioMergeInRange,
  scenarioTaggedMasterHotfix,
  type ChannelFixture,
} from "./harness/channel-promote-fixtures.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "ts", "devenv-channel-promote.ts");

let TMP = "";
let SCRATCH = "";
let fx: ChannelFixture;

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), "chanrec-"));
  fx = createChannelFixture(join(TMP, "fx"));
  SCRATCH = join(TMP, "scratch");
  mkdirSync(SCRATCH);
  // The engine (in-process and in the tool) puts its worktrees under TMPDIR.
  vi.stubEnv("TMPDIR", SCRATCH);
  vi.stubEnv("HOME", join(TMP, "fx", "home"));
  for (const who of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${who}_NAME`, "t");
    vi.stubEnv(`GIT_${who}_EMAIL`, "t@example.test");
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(TMP, { recursive: true, force: true });
});

const tool = (args: string[], env: Record<string, string> = {}): { status: number; out: string } => {
  const r = spawnSync("node", [SCRIPT, ...args], { cwd: fx.clone, encoding: "utf8", env: { ...process.env, ...env } });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
};

const refs = (): string => fx.git(["for-each-ref"], fx.origin).out;
const short = (sha: string): string => sha.slice(0, 12);

function expectNoLeftovers(): void {
  expect(fx.git(["worktree", "list"]).out.trim().split("\n")).toHaveLength(1);
  expect(readdirSync(SCRATCH).filter((n) => n.startsWith("channel-replay-"))).toEqual([]);
}

/** Add a commit to a channel on the origin, leaving the clone back on master. */
function advance(branch: string, message: string, file?: string): string {
  fx.checkout(branch, `origin/${branch}`);
  if (file === undefined) fx.git(["commit", "-q", "--allow-empty", "-m", message]);
  else fx.commit(file, `${message}\n`, message);
  const sha = fx.git(["rev-parse", "HEAD"]).out.trim();
  fx.git(["push", "-q", "origin", branch]);
  fx.checkout("master");
  return sha;
}

describe("pairCommits", () => {
  const classify = (source: string, destination: string) =>
    pairCommits(fx.clone, `origin/${source}`, `origin/${destination}`);

  it("drops a commit whose patch is on the destination and keeps the rest in order", () => {
    const s = scenarioDuplicateOnBoth(fx);
    const c = classify("channels/canary", "channels/beta");
    expect(c.dropped.map((d) => [d.sha, d.reason])).toEqual([[s.canaryCopy, "same-patch"]]);
    expect(c.replay.map((r) => r.sha)).toEqual(s.canaryOnly);
    expect(c.refused).toEqual([]);
  });

  it("drops a commit the destination cites, even though the patches differ", () => {
    const s = scenarioHandResolvedPick(fx);
    const c = classify("channels/canary", "master");
    expect(c.dropped.map((d) => [d.sha, d.reason])).toEqual([[s.original, "cited"]]);
    expect(c.replay).toEqual([]);
  });

  it("refuses a merge commit", () => {
    const s = scenarioMergeInRange(fx);
    advance("channels/beta", "feat: beta only", "beta.txt");
    expect(classify("channels/canary", "channels/beta").refused).toMatchObject([{ sha: s.merge, reason: "merge-commit" }]);
  });

  it("never drops an empty commit just because the destination has an empty one too", () => {
    fx.git(["branch", "channels/beta", "master"]);
    fx.git(["branch", "channels/canary", "master"]);
    fx.git(["push", "-q", "origin", "channels/beta", "channels/canary"]);
    advance("channels/beta", "chore: empty on beta");
    const own = advance("channels/canary", "chore: trailer only\n\nDevenv-Action: bootstrap");
    const c = classify("channels/canary", "channels/beta");
    expect(c.replay.map((r) => r.sha)).toEqual([own]);
    expect(c.dropped).toEqual([]);
  });
});

describe("pairCommits with empty commits sharing a Change-Id", () => {
  it("drops the source one when the destination's is empty too", () => {
    fx.git(["branch", "channels/beta", "master"]);
    fx.git(["branch", "channels/canary", "master"]);
    fx.git(["push", "-q", "origin", "channels/beta", "channels/canary"]);
    advance("channels/beta", "chore: trailer (copy)\n\nChange-Id: Empty0000001");
    const own = advance("channels/canary", "chore: trailer\n\nChange-Id: Empty0000001");
    const c = pairCommits(fx.clone, "origin/channels/canary", "origin/channels/beta");
    expect(c.dropped.map((d) => [d.sha, d.reason])).toEqual([[own, "same-change-id"]]);
    expect(c.refused).toEqual([]);
  });
});

// master, channels/beta and channels/canary all at one commit of a nine-line file.
function channels(): void {
  fx.commit("n.txt", numbered(), "feat: numbered");
  fx.git(["push", "-q", "origin", "master"]);
  fx.git(["branch", "channels/beta", "master"]);
  fx.git(["branch", "channels/canary", "master"]);
  fx.git(["push", "-q", "origin", "channels/beta", "channels/canary"]);
}

const numbered = (edits: Record<number, string> = {}): string =>
  Array.from({ length: 9 }, (_, i) => `${edits[i + 1] ?? `line ${i + 1}`}\n`).join("");

/** Commit files on a channel of the origin. */
function change(branch: string, message: string, files: Record<string, string>): string {
  fx.git(["checkout", "-q", "-B", branch, `origin/${branch}`]);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(fx.clone, name), content);
    fx.git(["add", name]);
  }
  fx.git(["commit", "-q", "-m", message]);
  const sha = fx.git(["rev-parse", "HEAD"]).out.trim();
  const pushed = fx.git(["push", "-q", "origin", branch]);
  if (pushed.status !== 0) throw new Error(`push failed: ${pushed.out}`);
  fx.checkout("master");
  return sha;
}

describe("what may be dropped", () => {
  const classify = () => pairCommits(fx.clone, "origin/channels/canary", "origin/channels/beta");

  it("matches each destination commit once, so a reverted and reapplied change survives", () => {
    channels();
    const feature = { "n.txt": numbered({ 5: "five" }) };
    change("channels/canary", "feat: five", feature);
    const undo = change("channels/canary", "revert: five", { "n.txt": numbered() });
    const redo = change("channels/canary", "feat: five again", feature);
    change("channels/beta", "feat: five (copy)", feature);
    const c = classify();
    expect(c.dropped).toHaveLength(1);
    expect(c.replay.map((r) => r.sha)).toEqual([undo, redo]);
  });

  it("pairs the same change from a subfolder when git is configured to show relative diffs", () => {
    channels();
    change("channels/canary", "feat: five", { "n.txt": numbered({ 5: "five" }) });
    change("channels/beta", "feat: five (copy)", { "n.txt": numbered({ 5: "five" }) });
    fx.git(["config", "diff.relative", "true"]);
    const sub = join(fx.clone, "sub");
    mkdirSync(sub);
    const p = pairCommits(sub, "origin/channels/canary", "origin/channels/beta");
    expect(p.dropped.map((d) => d.reason)).toEqual(["same-patch"]);
  });

  it("finds the same patch when git is configured to always colour", () => {
    channels();
    change("channels/canary", "feat: five", { "n.txt": numbered({ 5: "five" }) });
    change("channels/beta", "feat: five (copy)", { "n.txt": numbered({ 5: "five" }) });
    fx.git(["config", "color.ui", "always"]);
    expect(classify().dropped.map((d) => d.reason)).toEqual(["same-patch"]);
  });

  it("stops at the replay when the reverted file is edited again by the source", () => {
    channels();
    const x = change("channels/canary", "feat: x", { "x.txt": "x\n" });
    change("channels/canary", "feat: x again", { "x.txt": "x2\n" });
    change("channels/beta", `feat: x\n\n(cherry picked from commit ${x})`, { "x.txt": "x\n" });
    fx.git(["checkout", "-q", "-B", "channels/beta", "origin/channels/beta"]);
    fx.git(["rm", "-q", "x.txt"]);
    fx.git(["commit", "-q", "-m", "revert: x"]);
    fx.git(["push", "-q", "origin", "channels/beta"]);
    fx.checkout("master");
    const r = tool(["canary", "beta"]);
    expect(r.status).toBe(4);
    expect(r.out).toContain("conflicts at");
  });

  it("pairs the identical patch first among commits sharing a Change-Id", () => {
    channels();
    const id = "Change-Id: Ordering0001";
    change("channels/beta", `feat: five\n\n${id}`, { "n.txt": numbered({ 5: "five" }) });
    change("channels/canary", `feat: nine\n\n${id}`, { "n.txt": numbered({ 9: "nine" }) });
    change("channels/canary", `feat: five\n\n${id}`, { "n.txt": numbered({ 5: "five", 9: "nine" }) });
    const c = classify();
    expect(c.dropped.map((d) => d.subject)).toEqual(["feat: five"]);
    expect(c.replay).toEqual([]);
    expect(c.refused).toMatchObject([{ subject: "feat: nine", reason: "duplicate-change-id" }]);
  });

  it("refuses two source commits sharing a Change-Id", () => {
    channels();
    const id = "Change-Id: Twice0000001";
    change("channels/canary", `feat: five\n\n${id}`, { "n.txt": numbered({ 5: "five" }) });
    change("channels/canary", `feat: nine\n\n${id}`, { "n.txt": numbered({ 5: "five", 9: "nine" }) });
    change("channels/beta", "fix: other", { "other.txt": "other\n" });
    const before = refs();
    const r = tool(["canary", "beta", "--push"]);
    expect(r.status).toBe(4);
    expect(r.out).toContain("two commits would share a Change-Id");
    expect(refs()).toBe(before);
  });

  it("lets the source keep editing a file whose first change is already promoted", () => {
    channels();
    change("channels/canary", "feat: x", { "x.txt": "x\n" });
    change("channels/canary", "feat: x again", { "x.txt": "x2\n" });
    change("channels/beta", "feat: x (copy)", { "x.txt": "x\n" });
    expect(tool(["canary", "beta", "--push"]).status).toBe(0);
    expect(fx.git(["show", "channels/beta:x.txt"], fx.origin).out).toBe("x2\n");
  });

  it("finds the matching copy among several commits sharing a Change-Id", () => {
    channels();
    const id = "Change-Id: Shared000001";
    change("channels/beta", `feat: other\n\n${id}`, { "other.txt": "other\n" });
    change("channels/beta", `feat: five\n\n${id}`, { "n.txt": numbered({ 7: "seven" }) });
    change("channels/beta", `feat: nine here\n\n${id}`, { "n.txt": numbered({ 7: "seven", 9: "nine" }) });
    change("channels/canary", `feat: nine\n\n${id}`, { "n.txt": numbered({ 9: "nine" }) });
    expect(classify().dropped.map((d) => d.reason)).toEqual(["same-change-id"]);
  });

  it("moves only the source when every source commit is dropped", () => {
    channels();
    change("channels/canary", "feat: five", { "n.txt": numbered({ 5: "five" }) });
    const copy = change("channels/beta", "feat: five (copy)", { "n.txt": numbered({ 5: "five" }) });
    const r = tool(["canary", "beta", "--push"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("it did not move");
    expect(fx.originTip("channels/beta")).toBe(copy);
    expect(fx.originTip("channels/canary")).toBe(copy);
  });

  it("does not treat changes that differ only in indentation as the same patch", () => {
    channels();
    const own = change("channels/canary", "feat: nested", { "k.yml": "  c: 2\n" });
    change("channels/beta", "feat: top level", { "k.yml": "c: 2\n" });
    expect(classify().replay.map((r) => r.sha)).toEqual([own]);
  });

  it("refuses to drop a commit whose Devenv-Action the copy lacks", () => {
    channels();
    change("channels/canary", "feat: five\n\nDevenv-Action: recreate", { "n.txt": numbered({ 5: "five" }) });
    change("channels/beta", "feat: five", { "n.txt": numbered({ 5: "five" }) });
    expect(classify().refused).toMatchObject([{ reason: "action-lost" }]);
    expect(tool(["canary", "beta"]).out).toContain("would lose its Devenv-Action");
  });

  it("lets canary follow after a release over a nearby hotfix changed the copy's context", () => {
    channels();
    change("channels/beta", "feat: five\n\nChange-Id: Nearby000001", { "n.txt": numbered({ 5: "five" }) });
    fx.git(["push", "-q", "-f", "origin", "origin/channels/beta:refs/heads/channels/canary"]);
    const own = change("channels/canary", "feat: canary only", { "own.txt": "own\n" });
    change("master", "fix: nearby hotfix", { "n.txt": numbered({ 3: "three" }) });
    expect(tool(["beta", "master", "--push"]).status).toBe(0);
    fx.git(["fetch", "-q", "origin"]);
    const c = classify();
    expect(c.dropped.map((d) => d.reason)).toEqual(["same-change-id"]);
    expect(c.replay.map((r) => r.sha)).toEqual([own]);
    expect(tool(["canary", "beta", "--push"]).status).toBe(0);
  });

  it("drops a released commit even when a later released one re-edits its lines", () => {
    channels();
    change("channels/beta", "feat: five\n\nChange-Id: Followup0001", { "n.txt": numbered({ 5: "five" }) });
    change("channels/beta", "feat: five!\n\nChange-Id: Followup0002", { "n.txt": numbered({ 5: "five!" }) });
    fx.git(["push", "-q", "-f", "origin", "origin/channels/beta:refs/heads/channels/canary"]);
    const own = change("channels/canary", "feat: canary only", { "own.txt": "own\n" });
    change("master", "fix: nearby hotfix", { "n.txt": numbered({ 3: "three" }) });
    expect(tool(["beta", "master", "--push"]).status).toBe(0);
    fx.git(["fetch", "-q", "origin"]);
    const c = classify();
    expect(c.refused).toEqual([]);
    expect(c.replay.map((r) => r.sha)).toEqual([own]);
    expect(tool(["canary", "beta", "--push"]).status).toBe(0);
  });

  it("says the destination did not move when only the source does", () => {
    channels();
    change("channels/beta", "fix: beta only", { "b.txt": "b\n" });
    const r = tool(["canary", "beta", "--push"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("it did not move");
    expect(r.out).not.toContain("Promoted:");
    expect(fx.originTip("channels/canary")).toBe(fx.originTip("channels/beta"));
  });
});

describe("replayCommits", () => {
  const message = (sha: string): string => fx.git(["log", "-1", "--format=%an%x09%ad%n%B", sha]).out;

  it("keeps author and message byte for byte, runs no hooks, and leaves the checkout alone", async () => {
    const s = scenarioDuplicateOnBoth(fx);
    const hook = join(fx.clone, ".git", "hooks", "prepare-commit-msg");
    writeFileSync(hook, '#!/bin/sh\necho "added by hook" >> "$1"\n');
    chmodSync(hook, 0o755);
    const head = fx.git(["rev-parse", "HEAD"]).out;

    const r = await replayCommits({ repo: fx.clone, baseRef: s.betaCopy, commits: s.canaryOnly, citeSource: false });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(message(r.tip)).toBe(message(s.canaryOnly[1] ?? ""));
    expect(fx.git(["rev-parse", `${r.tip}~2`]).out.trim()).toBe(s.betaCopy);
    expect(fx.git(["rev-parse", "HEAD"]).out).toBe(head);
    expect(fx.git(["status", "--porcelain"]).out).toBe("");
    expectNoLeftovers();
  });

  it("cites the source when asked to", async () => {
    const s = scenarioDuplicateOnBoth(fx);
    const first = s.canaryOnly[0] ?? "";
    const r = await replayCommits({ repo: fx.clone, baseRef: s.betaCopy, commits: [first], citeSource: true });
    expect(r.ok && message(r.tip)).toContain(`(cherry picked from commit ${first})`);
  });

  it("reports the conflicting commit and cleans up", async () => {
    const s = scenarioConflictingReplay(fx);
    const r = await replayCommits({ repo: fx.clone, baseRef: s.masterEdit, commits: [s.betaEdit], citeSource: false });
    expect(r).toEqual({ ok: false, conflictSha: s.betaEdit });
    expectNoLeftovers();
  });

  it("cleans up when git fails part-way", async () => {
    const s = scenarioDuplicateOnBoth(fx);
    const commits = [s.canaryOnly[0] ?? "", "0".repeat(40)];
    await expect(replayCommits({ repo: fx.clone, baseRef: s.betaCopy, commits, citeSource: false })).rejects.toThrow("failed");
    expectNoLeftovers();
  });
});

describe("tagsOrphanedByRewrite", () => {
  it("ignores tags the destination holds and names tags only the source holds", () => {
    const s = scenarioTaggedMasterHotfix(fx);
    expect(tagsOrphanedByRewrite(fx.clone, "origin/channels/beta", "origin/master")).toEqual([]);
    fx.git(["tag", "on-beta", s.beta1]);
    expect(tagsOrphanedByRewrite(fx.clone, "origin/channels/beta", "origin/master")).toEqual(["on-beta"]);
  });
});

describe("devenv-channel-promote with diverged channels", () => {
  it("plans a release over a tagged hotfix on master and changes nothing", () => {
    const s = scenarioTaggedMasterHotfix(fx);
    const before = refs();
    const r = tool(["beta", "master"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("Planned promotion: master <- beta (reconcile)");
    expect(r.out).toContain(`${short(s.beta1)} feat: beta change`);
    expect(r.out).toContain("channels/beta rewritten");
    expect(r.out).toContain("Trial replay: applies cleanly");
    expect(r.out).toContain("publishes a release");
    expect(refs()).toBe(before);
    expectNoLeftovers();
  });

  it("refuses when a tag sits on a commit that would be rewritten", () => {
    const s = scenarioTaggedMasterHotfix(fx);
    fx.git(["tag", "on-beta", s.beta1]);
    const r = tool(["beta", "master"]);
    expect(r.status).toBe(4);
    expect(r.out).toContain("would orphan these tags: on-beta");
  });

  it("lists dropped commits", () => {
    const s = scenarioDuplicateOnBoth(fx);
    const r = tool(["canary", "beta"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain(`${short(s.canaryCopy)} fix: shared change   [same patch]`);
  });

  it("calls it a fast-forward when the source has nothing of its own", () => {
    fx.git(["branch", "channels/beta", "master"]);
    fx.git(["branch", "channels/canary", "master"]);
    fx.git(["push", "-q", "origin", "channels/beta", "channels/canary"]);
    advance("channels/beta", "fix: beta only", "beta.txt");
    const r = tool(["canary", "beta"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("channels/canary fast-forwards to");
    expect(r.out).not.toContain("rewritten");
  });

  it("refuses a Change-Id pair whose content differs", () => {
    const s = scenarioAmendedAfterPick(fx);
    const r = tool(["canary", "master"]);
    expect(r.status).toBe(4);
    expect(r.out).toContain("gives different files: a.txt");
    expect(r.out).toContain(short(s.masterCopy));
    expect(r.out).toContain(short(s.canaryAmended));
  });

  it("exits with a failure on a conflicting trial and leaves nothing behind", () => {
    const s = scenarioConflictingReplay(fx);
    const before = refs();
    const r = tool(["beta", "master"]);
    expect(r.status).toBe(4);
    expect(r.out).toContain(`conflicts at ${short(s.betaEdit)}`);
    expect(refs()).toBe(before);
    expectNoLeftovers();
  });

  /** A `git` on PATH that runs `before` when the tool calls the given subcommand. */
  const shim = (subcommand: string, before: string): Record<string, string> => {
    const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const bin = join(TMP, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\nREAL=${realGit}\ncase " $* " in *" ${subcommand} "*) ${before} ;; esac\nexec $REAL "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    return { PATH: `${bin}:${process.env["PATH"] ?? ""}` };
  };
  const isAncestor = (older: string, newer: string): boolean =>
    fx.git(["merge-base", "--is-ancestor", older, newer], fx.origin).status === 0;

  it("--push reconciles: the destination only fast-forwards and both channels match", () => {
    const s = scenarioDuplicateOnBoth(fx);
    const r = tool(["canary", "beta", "--push"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("Promoted: beta holds canary");
    expect(r.out).toContain("git-update");
    expect(r.out).not.toContain("Push with:");
    const tip = fx.originTip("channels/beta");
    expect(fx.originTip("channels/canary")).toBe(tip);
    expect(isAncestor(s.betaCopy, tip)).toBe(true);
    expect(fx.git(["rev-list", "--count", `${s.betaCopy}..${tip}`], fx.origin).out.trim()).toBe("2");
    expectNoLeftovers();
  });

  it("--push releases over a tagged hotfix and keeps every tag in master's history", () => {
    const s = scenarioTaggedMasterHotfix(fx);
    const r = tool(["beta", "master", "--push"]);
    expect(r.status).toBe(0);
    const tip = fx.originTip("master");
    expect(isAncestor(s.hotfix, tip)).toBe(true);
    for (const tag of ["v1.0.0", "v1.0.1"]) expect(isAncestor(tag, tip)).toBe(true);
    expect(fx.originTip("channels/beta")).toBe(tip);
    expect(fx.originTip("channels/canary")).toBe(s.canary1);
  });

  it("changes no ref when the source moved after it was inspected", () => {
    scenarioDuplicateOnBoth(fx);
    const beta = fx.originTip("channels/beta");
    const moved = fx.git(["commit-tree", "-p", "channels/canary", "-m", "late", "channels/canary^{tree}"], fx.origin).out.trim();
    const r = tool(["canary", "beta", "--push"], shim("push", `$REAL --git-dir=${fx.origin} update-ref refs/heads/channels/canary ${moved}`));
    expect(r.status).toBe(4);
    expect(r.out).toContain("no channel was changed");
    expect(fx.originTip("channels/beta")).toBe(beta);
    expect(fx.originTip("channels/canary")).toBe(moved);
  });

  it("changes no ref when the destination moved after it was inspected", () => {
    scenarioDuplicateOnBoth(fx);
    const canary = fx.originTip("channels/canary");
    const moved = fx.git(["commit-tree", "-p", "channels/beta", "-m", "late", "channels/beta^{tree}"], fx.origin).out.trim();
    const r = tool(["canary", "beta", "--push"], shim("push", `$REAL --git-dir=${fx.origin} update-ref refs/heads/channels/beta ${moved}`));
    expect(r.status).toBe(4);
    expect(fx.originTip("channels/canary")).toBe(canary);
    expect(fx.originTip("channels/beta")).toBe(moved);
  });

  it("changes no ref when the server refuses the rewrite", () => {
    scenarioDuplicateOnBoth(fx);
    denyNonFastForwards(fx);
    const before = refs();
    const r = tool(["canary", "beta", "--push"]);
    expect(r.status).toBe(4);
    expect(r.out).toContain("push refused");
    expect(refs()).toBe(before);
  });

  it("--push pushes nothing when the replay conflicts", () => {
    scenarioConflictingReplay(fx);
    const before = refs();
    expect(tool(["beta", "master", "--push"]).status).toBe(4);
    expect(refs()).toBe(before);
  });

  it("removes the temporary worktree when signalled mid-replay", () => {
    scenarioDuplicateOnBoth(fx);
    const r = tool(["canary", "beta"], shim("cherry-pick", "kill -TERM $PPID"));

    expect(r.status).toBe(143);
    expect(r.out).toContain("interrupted by SIGTERM");
    expectNoLeftovers();
  });
});
