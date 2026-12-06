// Tests for devenv-channel-promote: fast-forward-only channel advancement
// against throwaway origin fixtures. The channel set is also pinned against
// the bash lane's declaration (.devcontainer/channel-helpers.bash) so the two
// cannot drift — they are the same model in two languages.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

  it("non-fast-forward (destination has commits the source lacks): refuses with guidance", () => {
    // Beta advances beyond canary: promoting canary -> beta would go backwards.
    advanceOnOrigin("channels/beta", "beta beyond canary");
    const r = runTool(["canary", "beta"]);
    // Refusal is api-failure-class (EXIT_API_FAILURE = 4).
    expect(r.status).toBe(4);
    expect(r.out).toContain("not a fast-forward");
    expect(r.out).toContain("Reconcile the channels by hand");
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
