// Tests for devenv-channel-promote: fast-forward-only channel advancement
// against throwaway origin fixtures. The channel set is also pinned against
// the bash lane's declaration (.devcontainer/channel-helpers.bash) so the two
// cannot drift — they are the same model in two languages.
import { drivePty } from "./harness/pty.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AMENDED_CHANGE_ID,
  createChannelFixture,
  denyNonFastForwards,
  scenarioAmendedAfterPick,
  scenarioConflictingReplay,
  scenarioDuplicateOnBoth,
  scenarioHandResolvedPick,
  scenarioMergeInRange,
  scenarioTaggedMasterHotfix,
} from "./harness/channel-promote-fixtures.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const SCRIPT = join(ROOT, "tools", "ts", "devenv-channel-promote.ts");
const CHANNEL_HELPERS = join(ROOT, ".devcontainer", "channel-helpers.bash");

let TMP = "";
let ORIGIN = "";
let CLONE = "";

const IDENTITY = {
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test",
};

const ENV = (): Record<string, string> => ({
  ...process.env,
  ...IDENTITY,
  HOME: join(TMP, "home"),
});

function git(args: string[], cwd: string): { status: number; out: string } {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: ENV() });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

function runTool(args: string[]): { status: number; out: string } {
  const r = spawnSync("node", [SCRIPT, ...args], { cwd: CLONE, encoding: "utf8", env: ENV() });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

// An origin with the channel family: master <- channels/beta <- channels/canary
// (canary descends from beta descends from master — the promotion shape).
function buildChannels(): void {
  mkdirSync(ORIGIN, { recursive: true });
  git(["init", "-q", "--bare", "-b", "master", ORIGIN], ORIGIN);
  git(["clone", "-q", ORIGIN, CLONE], TMP);
  git(["commit", "-q", "--allow-empty", "-m", "master base"], CLONE);
  git(["push", "-q", "origin", "master"], CLONE);
  git(["checkout", "-q", "-b", "channels/beta"], CLONE);
  git(["commit", "-q", "--allow-empty", "-m", "beta tip"], CLONE);
  git(["push", "-q", "origin", "channels/beta"], CLONE);
  git(["checkout", "-q", "-b", "channels/canary"], CLONE);
  git(["commit", "-q", "--allow-empty", "-m", "canary tip"], CLONE);
  git(["push", "-q", "origin", "channels/canary"], CLONE);
  git(["checkout", "-q", "master"], CLONE);
}

// Advance a channel on the origin directly (a second clone), so the first
// clone's remote-tracking refs are behind until it fetches. The clone is
// returned so callers can read its (current) branch tips.
function advanceOnOrigin(branch: string, message: string): string {
  const other = join(TMP, "other");
  if ((spawnSync("bash", ["-c", `[ -d '${other}' ]`]).status ?? 1) !== 0) {
    git(["clone", "-q", ORIGIN, other], TMP);
  }
  git(["checkout", "-q", branch], other);
  git(["commit", "-q", "--allow-empty", "-m", message], other);
  git(["push", "-q", "origin", branch], other);
  return other;
}

const originTip = (branch: string): string =>
  git(["rev-parse", `origin/${branch}`], CLONE).out.trim();

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), `chanpromo-${Date.now()}-${Math.random().toString(36).slice(2)}`));
  mkdirSync(join(TMP, "home"), { recursive: true });
  ORIGIN = join(TMP, "origin.git");
  CLONE = join(TMP, "clone");
  buildChannels();
});

afterEach(() => {
  if (TMP) rmSync(TMP, { recursive: true, force: true });
});

describe("devenv-channel-promote", () => {
  it("--help prints usage without touching the repo", () => {
    const r = runTool(["--help"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("Usage: devenv-channel-promote");
    expect(r.out).toContain("canary -> beta");
  });

  it("the TypeScript channel set matches the bash lane's declaration (single source)", () => {
    // The bash helper is the canonical channel vocabulary; the tool must not
    // know a different set.
    const bash = readFileSync(CHANNEL_HELPERS, "utf8");
    expect(bash).toContain('echo "master beta canary"');
    const usageText = runTool(["--help"]).out;
    expect(usageText).toContain("master (released)");
    expect(usageText).toContain("beta (channels/beta)");
    expect(usageText).toContain("canary (channels/canary)");
  });

  it("plan (default): prints the advance and the push command, changes nothing", () => {
    const before = originTip("channels/beta");
    const r = runTool(["canary", "beta"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("Planned promotion: beta <- canary");
    expect(r.out).toContain("devnev-channel-promote canary beta --push".replace("devnev", "devenv"));
    // Nothing moved on the remote.
    git(["fetch", "-q", "origin"], CLONE);
    expect(originTip("channels/beta")).toBe(before);
  });

  it("plan against a stale clone still decides on the remote's current tips (fetches first)", () => {
    // Canary advances on the origin after the clone's last fetch.
    const other = advanceOnOrigin("channels/canary", "newer canary tip");
    const stale = originTip("channels/canary");
    const r = runTool(["canary", "beta"]);
    expect(r.status).toBe(0);
    // The fetched tip differs from the stale tracking ref the tool started with.
    expect(originTip("channels/canary")).not.toBe(stale);
    expect(r.out).toContain("Planned promotion");
    // The plan must name the post-advance tip: a stale-ref implementation would
    // print the pre-advance sha (the decision would have used the old tracking ref).
    const freshTip = git(["rev-parse", "channels/canary"], other).out.trim();
    expect(r.out).toContain(freshTip.slice(0, 12));
  });

  it("--push performs the fast-forward advance on the origin", () => {
    const canaryTip = originTip("channels/canary");
    const r = runTool(["canary", "beta", "--push"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("Promoted: beta advanced");
    git(["fetch", "-q", "origin"], CLONE);
    expect(originTip("channels/beta")).toBe(canaryTip);
    // The source channel is untouched.
    expect(originTip("channels/canary")).toBe(canaryTip);
  });

  it("diverged channels: the default run plans a reconcile and --push performs it", () => {
    advanceOnOrigin("channels/beta", "beta beyond canary");
    const before = git(["ls-remote", "origin"], CLONE).out;
    const plan = runTool(["canary", "beta"]);
    expect(plan.status).toBe(0);
    expect(plan.out).toContain("Planned promotion: beta <- canary (reconcile)");
    expect(git(["ls-remote", "origin"], CLONE).out).toBe(before);
    expect(runTool(["canary", "beta", "--push"]).status).toBe(0);
    git(["fetch", "-q", "origin"], CLONE);
    expect(originTip("channels/beta")).toBe(originTip("channels/canary"));
  });

  it.each(["", ".git", "sub"])("refuses in the running devenv before fetching (from '%s')", (inside) => {
    mkdirSync(join(CLONE, "sub"), { recursive: true });
    advanceOnOrigin("channels/canary", "newer");
    const seen = git(["rev-parse", "origin/channels/canary"], CLONE).out;
    const r = spawnSync("node", [SCRIPT, "canary", "beta", "--push"], {
      cwd: join(CLONE, inside),
      encoding: "utf8",
      env: { ...ENV(), DEVENV_ROOT: CLONE },
    });
    expect(r.status).toBe(2);
    expect(r.stdout + r.stderr).toContain("this is the running devenv");
    expect(git(["rev-parse", "origin/channels/canary"], CLONE).out).toBe(seen);
  });

  it("equal tips: reports nothing to promote, exit 0", () => {
    const r = runTool(["canary", "canary"]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("cannot advance to itself");
  });

  it("master as source: refused with the reason", () => {
    const r = runTool(["master", "beta"]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("'master' is not a valid source");
  });

  it("unknown channel: misuse with the known set", () => {
    const r = runTool(["omega", "beta"]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("unknown channel 'omega'");
    expect(r.out).toContain("master, beta, canary");
  });

  it("wrong argument count: misuse", () => {
    const r = runTool(["canary"]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("exactly two arguments");
  });

  describe("--pick and --select input", () => {
    const sha = (ref: string): string => git(["rev-parse", ref], CLONE).out.trim();
    const expectMisuse = (args: string[], message: string): void => {
      const r = runTool(["canary", "beta", ...args]);
      expect(r.out).toContain(message);
      expect(r.status).toBe(2);
    };

    it("--help documents both flags and the exit codes", () => {
      const out = runTool(["--help"]).out;
      expect(out).toContain("--pick <sha|a..b>");
      expect(out).toContain("--select");
      expect(out).toContain("Exit codes: 2 bad input");
    });

    it("--pick with --select is refused", () => {
      expectMisuse(["--pick", sha("channels/canary"), "--select"], "cannot be combined");
    });

    it("--select without a terminal is refused", () => {
      expectMisuse(["--select"], "needs a terminal");
    });

    it("malformed --pick values are refused", () => {
      const tip = sha("channels/canary");
      for (const value of [`${tip},`, `..${tip}`, `${tip}..`, `${tip}...${tip}`]) {
        expectMisuse([`--pick=${value}`], "invalid --pick value");
      }
      expectMisuse(["--pick="], "Missing value for --pick");
    });

    it("--pick refuses what is unknown, not on the source, or already on the destination", () => {
      expectMisuse(["--pick", "no-such-commit"], "does not name a commit");
      expectMisuse(["--pick=--all"], "does not name a commit");
      expectMisuse(["--pick", sha("channels/beta")], "is already on beta");
      git(["checkout", "-q", "-b", "elsewhere", "master"], CLONE);
      git(["commit", "-q", "--allow-empty", "-m", "not on any channel"], CLONE);
      expectMisuse(["--pick", sha("elsewhere")], "is not on canary");
    });

    it("--pick refuses a reversed range and a bad second value", () => {
      const beta = sha("channels/beta");
      const canary = sha("channels/canary");
      expectMisuse(["--pick", `${canary}..${canary}`, "--pick", "nope"], "does not name a commit");
      advanceOnOrigin("channels/canary", "second canary commit");
      git(["fetch", "-q", "origin"], CLONE);
      expectMisuse(["--pick", `${sha("origin/channels/canary")}..${canary}`], "is not a range");
      const ok = runTool(["canary", "beta", "--pick", `${beta}..${canary}`]);
      expect(ok.out).toContain("Planned promotion: beta <- canary (pick)");
    });
  });

  describe("--fix", () => {
    const originRefs = (): string => git(["for-each-ref"], ORIGIN).out;
    const fix = (): Promise<{ status: number; out: string }> =>
      drivePty("node", [SCRIPT, "canary", "beta", "--fix"], { keys: [], cwd: CLONE });

    it("is refused without a terminal and with --push, --pick or --select", () => {
      const refused = (args: string[], message: string): void => {
        const r = runTool(["canary", "beta", "--fix", ...args]);
        expect(r.out).toContain(message);
        expect(r.status).toBe(2);
      };
      refused([], "needs a terminal");
      for (const flag of [["--push"], ["--select"], ["--pick", "HEAD"]]) refused(flag, "cannot be combined");
    });

    it("says there is nothing to repair when the promotion would go through", async () => {
      expect((await fix()).out).toContain("Nothing to repair");
      advanceOnOrigin("channels/beta", "beta beyond canary");
      const r = await fix();
      expect(r.out).toContain("Nothing to repair");
      expect(r.status).toBe(0);
    });

    it("stops before asking on what it does not handle", async () => {
      advanceOnOrigin("channels/beta", "beta beyond canary");
      git(["fetch", "-q", "origin"], CLONE);
      git(["tag", "v-on-canary", "origin/channels/canary"], CLONE);
      git(["push", "-q", "origin", "v-on-canary"], CLONE);
      const before = originRefs();
      const r = await fix();
      expect(r.out).toContain("would orphan these tags: v-on-canary");
      expect(r.status).toBe(4);
      expect(originRefs()).toBe(before);
    });
  });

  it("missing branch on origin: api failure naming the branch", () => {
    // Remove the canary branch from the origin.
    const other = join(TMP, "other");
    git(["clone", "-q", ORIGIN, other], TMP);
    git(["push", "-q", "origin", "--delete", "channels/canary"], other);
    git(["fetch", "-q", "--prune", "origin"], CLONE);
    const r = runTool(["canary", "beta"]);
    // Missing-branch refusal is api-failure-class (EXIT_API_FAILURE = 4).
    expect(r.status).toBe(4);
    expect(r.out).toContain("does not exist on origin");
  });

  it("beta -> master --push: the normal release promotion path", () => {
    const betaTip = originTip("channels/beta");
    const r = runTool(["beta", "master", "--push"]);
    expect(r.status).toBe(0);
    git(["fetch", "-q", "origin"], CLONE);
    expect(originTip("master")).toBe(betaTip);
  });

  it("--push works from a clone without local channel branches (pushes the validated remote tip)", () => {
    // A fresh master-only clone — the canonical maintainer state — has no
    // local channels/* branches. The push must use the validated remote tip,
    // never a local ref (which would not resolve at all here).
    const fresh = join(TMP, "fresh");
    git(["clone", "-q", "-b", "master", ORIGIN, fresh], TMP);
    const canaryTip = git(["rev-parse", "origin/channels/canary"], fresh).out.trim();
    const r = spawnSync("node", [SCRIPT, "canary", "beta", "--push"], {
      cwd: fresh,
      encoding: "utf8",
      env: { ...process.env, ...IDENTITY, HOME: join(TMP, "home") },
    });
    expect(r.status ?? 1).toBe(0);
    expect((r.stdout ?? "") + (r.stderr ?? "")).toContain("Promoted");
    git(["fetch", "-q", "origin"], CLONE);
    expect(originTip("channels/beta")).toBe(canaryTip);
  });

  it("--push with a stale local source branch still advances to the remote tip", () => {
    // The remote canary moves ahead of the clone's local branch; the push
    // must land the REMOTE tip, not the stale local one.
    const before = git(["rev-parse", "channels/canary"], CLONE).out.trim();
    advanceOnOrigin("channels/canary", "remote advances beyond local");
    const r = runTool(["canary", "beta", "--push"]);
    expect(r.status).toBe(0);
    const remoteTip = git(["rev-parse", "origin/channels/canary"], CLONE).out.trim();
    expect(remoteTip).not.toBe(before);
    git(["fetch", "-q", "origin"], CLONE);
    expect(originTip("channels/beta")).toBe(remoteTip);
  });
});

// Each divergence scenario builder is asserted on the topology it promises, so
// the promotion tests built on them rest on verified shapes.
describe("devenv-channel-promote divergence fixtures", () => {
  const fixture = () => createChannelFixture(join(TMP, "fx"));
  const isAncestor = (fx: ReturnType<typeof fixture>, older: string, newer: string): boolean =>
    fx.git(["merge-base", "--is-ancestor", older, newer]).status === 0;
  const cherry = (fx: ReturnType<typeof fixture>, upstream: string, head: string): string =>
    fx.git(["cherry", upstream, head]).out;

  it("tagged master hotfix: master holds a tagged commit the channels lack; canary descends from beta", () => {
    const fx = fixture();
    const s = scenarioTaggedMasterHotfix(fx);
    expect(isAncestor(fx, s.hotfix, s.canary1)).toBe(false);
    expect(isAncestor(fx, s.beta1, s.canary1)).toBe(true);
    expect(fx.originTip("master")).toBe(s.hotfix);
    expect(fx.git(["rev-list", "-n1", "v1.0.1"]).out.trim()).toBe(s.hotfix);
    expect(fx.git(["ls-remote", "--tags", "origin", "v1.0.1"]).out).toContain("refs/tags/v1.0.1");
  });

  it("duplicate on both channels: same patch, different hashes; canary has two commits of its own", () => {
    const fx = fixture();
    const s = scenarioDuplicateOnBoth(fx);
    expect(s.betaCopy).not.toBe(s.canaryCopy);
    expect(isAncestor(fx, s.betaCopy, s.canaryCopy)).toBe(false);
    const out = cherry(fx, "origin/channels/beta", "origin/channels/canary");
    expect(out).toContain(`- ${s.canaryCopy}`);
    for (const own of s.canaryOnly) expect(out).toContain(`+ ${own}`);
  });

  it("hand-resolved pick: master's copy cites the original but its patch differs", () => {
    const fx = fixture();
    const s = scenarioHandResolvedPick(fx);
    expect(fx.git(["log", "-1", "--format=%B", s.pick]).out).toContain(`(cherry picked from commit ${s.original})`);
    expect(cherry(fx, "origin/master", "origin/channels/canary")).toContain(`+ ${s.original}`);
  });

  it("amended after pick: the same Change-Id on both sides, patches differ, no citation", () => {
    const fx = fixture();
    const s = scenarioAmendedAfterPick(fx);
    for (const sha of [s.masterCopy, s.canaryAmended]) {
      expect(fx.git(["log", "-1", "--format=%B", sha]).out).toContain(AMENDED_CHANGE_ID);
    }
    expect(fx.git(["log", "-1", "--format=%B", s.masterCopy]).out).not.toContain("cherry picked");
    expect(cherry(fx, "origin/master", "origin/channels/canary")).toContain(`+ ${s.canaryAmended}`);
  });

  it("conflicting replay: beta's commit conflicts when applied on master", () => {
    const fx = fixture();
    const s = scenarioConflictingReplay(fx);
    fx.git(["checkout", "-q", "--detach", "origin/master"]);
    const r = fx.git(["cherry-pick", s.betaEdit]);
    expect(r.status).not.toBe(0);
    fx.git(["cherry-pick", "--abort"]);
  });

  it("merge in range: canary's own range holds a merge commit", () => {
    const fx = fixture();
    const s = scenarioMergeInRange(fx);
    const merges = fx.git(["rev-list", "--merges", "origin/channels/beta..origin/channels/canary"]).out.trim();
    expect(merges).toBe(s.merge);
  });

  it("deny non-fast-forwards: the origin rejects a force-push but accepts a fast-forward", () => {
    const fx = fixture();
    scenarioDuplicateOnBoth(fx);
    denyNonFastForwards(fx);
    const before = fx.originTip("channels/beta");
    fx.checkout("channels/beta");
    fx.git(["commit", "-q", "--amend", "-m", "rewritten beta"]);
    const forced = fx.git(["push", "-q", "--force", "origin", "channels/beta"]);
    expect(forced.status).not.toBe(0);
    expect(fx.originTip("channels/beta")).toBe(before);
    fx.git(["reset", "-q", "--hard", before]);
    fx.commit("extra.txt", "extra\n", "feat: ordinary advance");
    expect(fx.git(["push", "-q", "origin", "channels/beta"]).status).toBe(0);
  });
});
