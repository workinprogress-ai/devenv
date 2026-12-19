// Tests for the devenv-update shell function (generated into
// .runtime/bash-functions.sh by tools/ts/setup-steps/bash-functions.ts,
// sourced by every interactive shell via devenvrc). The function's runtime
// sequence is executed against throwaway fixture clones with stubbed
// git-update / bootstrap.sh / post-update.bash, locking current observable
// behavior: pre-HEAD capture, git-update invocation, GIT_UPDATE_SCAN_BASE
// parsing (present and absent), bootstrap run_update_tasks, devenv_post_update
// invocation, return-code propagation, and cd-back.
//
// Extraction follows the bootstrap-functions suite's pattern: sed-extract the
// function body from the file the step actually generates, source it, run it.
// The generated file is produced by running the real step module against a
// scratch root (same as the key-update-* generation test), so the tests pin
// the artifact, not a hand-copied approximation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const STEP = join(ROOT, "tools", "ts", "setup-steps", "bash-functions.ts");

const IDENTITY = {
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test",
};

let TMP = "";
let GEN = "";

// The single doorway to scratch space: refuses to hand out a path unless TMP
// is an absolute directory under os.tmpdir() (the bootstrap-functions suite's
// guard — fixtures can never land outside tmp).
function tmpPath(...parts: string[]): string {
  const base = tmpdir();
  if (!TMP || !isAbsolute(TMP) || !TMP.startsWith(base)) {
    throw new Error(
      `scratch-dir guard: TMP=${JSON.stringify(TMP)} is not an absolute path under ${base} — refusing to write test artifacts outside the OS temp dir`,
    );
  }
  return join(TMP, ...parts);
}

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), `devenvupdate-${Date.now()}-${Math.random().toString(36).slice(2)}`));
  // Run the real step module into a scratch root; the generated file is the
  // extraction source. The step writes into <root>/.runtime/.
  const root = tmpPath("root");
  mkdirSync(root, { recursive: true });
  const r = spawnSync("node", [STEP], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, DEVENV_TOOLBOX_ROOT: root },
  });
  if (r.status !== 0) {
    throw new Error(`bash-functions step failed in scratch root: ${(r.stderr ?? "") + (r.stdout ?? "")}`);
  }
  GEN = join(root, ".runtime", "bash-functions.sh");
});

afterEach(() => {
  if (TMP) rmSync(TMP, { recursive: true, force: true });
});

// Build a fixture devenv root: a bin dir with stub git-update on PATH, a
// stub bootstrap.sh, a stub post-update.bash defining devenv_post_update,
// and a git repo at the root itself (DEVENV_ROOT is the repo). The real
// channel-helpers.bash is copied in — the generated function sources it
// from $DEVENV_ROOT/.devcontainer/.
// All stubs append to $DEVENV_UPDATE_LOG so the call order is assertable.
function fixtureRoot(opts: { gitUpdateOut?: string[]; gitUpdateRc?: number; postUpdateRc?: number } = {}): { root: string; log: string; bin: string } {
  const root = tmpPath("devenv");
  const bin = tmpPath("bin");
  const log = tmpPath("events.log");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(root, ".devcontainer"), { recursive: true });
  cpSync(join(ROOT, ".devcontainer", "channel-helpers.bash"), join(root, ".devcontainer", "channel-helpers.bash"));

  const gitUpdateOut = opts.gitUpdateOut ?? [];
  const gitUpdate = [
    "#!/usr/bin/env bash",
    'echo git-update >> "$DEVENV_UPDATE_LOG"',
    ...gitUpdateOut.map((l: string) => `printf '%s\\n' ${JSON.stringify(l)}`),
    `exit ${opts.gitUpdateRc ?? 0}`,
    "",
  ].join("\n");
  writeFileSync(join(bin, "git-update"), gitUpdate);

  const bootstrap = [
    "#!/usr/bin/env bash",
    'echo "bootstrap:$1" >> "$DEVENV_UPDATE_LOG"',
    "exit 0",
    "",
  ].join("\n");

  const postUpdate = [
    "#!/usr/bin/env bash",
    "_DEVENV_POST_UPDATE_LOADED=1",
    "devenv_post_update() {",
    '  echo "post-update:$1:$2:$3" >> "$DEVENV_UPDATE_LOG"',
    `  return ${opts.postUpdateRc ?? 0}`,
    "}",
    "",
  ].join("\n");

  mkdirSync(join(root, ".devcontainer"), { recursive: true });
  writeFileSync(join(root, ".devcontainer", "bootstrap.sh"), bootstrap);
  writeFileSync(join(root, ".devcontainer", "post-update.bash"), postUpdate);
  chmodSync(join(bin, "git-update"), 0o755);
  chmodSync(join(root, ".devcontainer", "bootstrap.sh"), 0o755);

  return { root, log, bin };
}

// git-init the fixture root so `git rev-parse HEAD` resolves; commit once.
function gitify(root: string): string {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test",
    GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test",
    HOME: join(TMP, "home"),
  };
  const init = spawnSync("git", ["init", "-q", "-b", "master", "."], { cwd: root, encoding: "utf8", env });
  const commit = spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "base"], { cwd: root, encoding: "utf8", env });
  if (init.status !== 0 || commit.status !== 0) {
    throw new Error(`fixture gitify failed: ${(init.stderr ?? "") + (commit.stderr ?? "")}`);
  }
  const sha = (spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", env }).stdout ?? "").trim();
  if (sha === "") throw new Error("fixture gitify failed: no HEAD");
  return sha;
}

// Source the generated file, cd to a start dir, run devenv-update, then
// report cwd-after and the log. The script exits with the function's own
// return code (the trailing echo would otherwise mask it).
function runUpdate(root: string, bin: string, log: string, startDir: string): { status: number; out: string } {
  const script = [
    `source '${GEN}'`,
    `cd '${startDir}'`,
    `devenv-update; rc=$?`,
    `echo "cwd-after=$(pwd)"`,
    "exit $rc",
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      DEVENV_ROOT: root,
      DEVENV_UPDATE_LOG: log,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
    },
  });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

const readLog = (log: string): string[] =>
  spawnSync("cat", [log], { encoding: "utf8" }).stdout?.split("\n").filter((l) => l !== "") ?? [];

// A channel-capable fixture: origin bare repo + clone with the three
// channels. Returns { root, log, bin, origin } where root is the clone
// (DEVENV_ROOT) and channel branches exist per `channels` (branch -> tip
// commit message helper "chan:<branch>").
function channelFixture(channels: string[]): { root: string; log: string; bin: string; origin: string } {
  const origin = tmpPath("origin.git");
  const root = tmpPath("devenv");
  const bin = tmpPath("bin");
  const log = tmpPath("events.log");
  mkdirSync(bin, { recursive: true });
  mkdirSync(root, { recursive: true });

  const env = { ...process.env, ...IDENTITY, HOME: tmpPath("home") };
  const run = (args: string[], cwd: string) => {
    let r = spawnSync("git", args, { cwd, encoding: "utf8", env });
    if (r.status !== 0) r = spawnSync("git", args, { cwd, encoding: "utf8", env });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr ?? ""}`);
  };
  mkdirSync(join(root, ".devcontainer"), { recursive: true });
  cpSync(join(ROOT, ".devcontainer", "channel-helpers.bash"), join(root, ".devcontainer", "channel-helpers.bash"));
  mkdirSync(origin, { recursive: true });
  run(["init", "-q", "--bare", "-b", "master", origin], origin);
  // Clone via a fresh dir and move it into place: git refuses to clone
  // into a non-empty directory, but the fixture needs .devcontainer/ to
  // pre-exist (the function sources channel-helpers.bash from it).
  const staging = tmpPath("staging");
  run(["clone", "-q", origin, staging], TMP);
  for (const entry of readdirSync(staging)) {
    renameSync(join(staging, entry), join(root, entry));
  }
  rmSync(staging, { recursive: true, force: true });
  // The channel helper must be TRACKED in the fixture: the function's
  // dirty-tree refusal fires on any untracked path, and a real devenv
  // clone has .devcontainer/ committed. All stubs are written before this
  // commit for the same reason.
  // Stub git-update: the channel tests assert git/update interactions at
  // the function's level; the real tool's own suite covers its logic.
  writeFileSync(
    join(bin, "git-update"),
    [
      "#!/usr/bin/env bash",
      'echo git-update >> "$DEVENV_UPDATE_LOG"',
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "git-update"), 0o755);

  // Stub bootstrap + post-update (same shape as fixtureRoot).
  writeFileSync(
    join(root, ".devcontainer", "bootstrap.sh"),
    [
      "#!/usr/bin/env bash",
      'echo "bootstrap:$1" >> "$DEVENV_UPDATE_LOG"',
      "exit 0",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(root, ".devcontainer", "post-update.bash"),
    [
      "#!/usr/bin/env bash",
      "_DEVENV_POST_UPDATE_LOADED=1",
      "devenv_post_update() {",
      '  echo "post-update:$1:$2:$3" >> "$DEVENV_UPDATE_LOG"',
      "  return 0",
      "}",
      "",
    ].join("\n"),
  );
  chmodSync(join(root, ".devcontainer", "bootstrap.sh"), 0o755);
  run(["add", "-A"], root);
  run(["commit", "-q", "-m", "fixture: channel helper + stubs"], root);
  run(["commit", "-q", "--allow-empty", "-m", "master base"], root);
  run(["push", "-q", "origin", "master"], root);
  for (const ch of channels) {
    const branch = ch === "master" ? "master" : `channels/${ch}`;
    if (ch === "master") continue;
    run(["checkout", "-q", "-b", branch], root);
    run(["commit", "-q", "--allow-empty", "-m", `chan:${branch}`], root);
    run(["push", "-q", "origin", branch], root);
    run(["checkout", "-q", "master"], root);
  }
  // Clean tree on master, all channels pushed.
  return { root, log, bin, origin };
}

function runSwitch(
  root: string, bin: string, log: string, args: string[], startDir: string,
): { status: number; out: string } {
  const script = [
    `source '${GEN}'`,
    `cd '${startDir}'`,
    `devenv-update ${args.map((a) => `'${a}'`).join(" ")}; rc=$?`,
    `echo "cwd-after=$(pwd)"`,
    "exit $rc",
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: {
      ...process.env, ...IDENTITY,
      DEVENV_ROOT: root,
      DEVENV_UPDATE_LOG: log,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
    },
  });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

const currentBranch = (root: string): string =>
  (spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } }).stdout ?? "").trim();



describe("devenv-update function (runtime sequence)", () => {
  it("runs the full sequence in order: git-update, bootstrap update tasks, post-update scan", () => {
    const { root, log, bin } = fixtureRoot();
    const sha = gitify(root);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runUpdate(root, bin, log, startDir);
    expect(r.status).toBe(0);
    // No scan base: the function passes the pre-update hash alone — the
    // new_ref defaulting to HEAD lives inside devenv_post_update itself.
    expect(readLog(log)).toEqual(["git-update", "bootstrap:run_update_tasks", `post-update:${sha}::`]);
    expect(r.out).toContain(`cwd-after=${startDir}`);
  });

  it("parses GIT_UPDATE_SCAN_BASE from git-update stdout and passes it as the scan base", () => {
    const { root, log, bin } = fixtureRoot({ gitUpdateOut: ["On branch 'master'.", "GIT_UPDATE_SCAN_BASE=deadbeef", "Fast-forward"] });
    const sha = gitify(root);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runUpdate(root, bin, log, startDir);
    expect(r.status).toBe(0);
    expect(readLog(log)).toEqual(["git-update", "bootstrap:run_update_tasks", `post-update:${sha}:HEAD:deadbeef`]);
    // The scan-base line is stripped from the passthrough output.
    expect(r.out).not.toContain("GIT_UPDATE_SCAN_BASE=deadbeef");
    expect(r.out).toContain("On branch 'master'.");
    expect(r.out).toContain("Fast-forward");
  });

  it("uses the LAST GIT_UPDATE_SCAN_BASE line when several are present", () => {
    const { root, log, bin } = fixtureRoot({ gitUpdateOut: ["GIT_UPDATE_SCAN_BASE=first", "GIT_UPDATE_SCAN_BASE=second"] });
    const sha = gitify(root);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runUpdate(root, bin, log, startDir);
    expect(r.status).toBe(0);
    expect(readLog(log)).toEqual(["git-update", "bootstrap:run_update_tasks", `post-update:${sha}:HEAD:second`]);
  });

  it("git-update failure: returns 1 early, no bootstrap, no post-update", () => {
    const { root, log, bin } = fixtureRoot({ gitUpdateRc: 1, gitUpdateOut: ["Error: diverged"] });
    gitify(root);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runUpdate(root, bin, log, startDir);
    expect(r.status).toBe(1);
    expect(readLog(log)).toEqual(["git-update"]);
    // The cd-back still happens on the failure path.
    expect(r.out).toContain(`cwd-after=${startDir}`);
  });

  it("post-update failure: function returns its exit code, sequence complete", () => {
    const { root, log, bin } = fixtureRoot({ postUpdateRc: 1 });
    const sha = gitify(root);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runUpdate(root, bin, log, startDir);
    expect(r.status).toBe(1);
    expect(readLog(log)).toEqual(["git-update", "bootstrap:run_update_tasks", `post-update:${sha}::`]);
  });

  it("pre-HEAD is captured before git-update runs (HEAD moves during update)", () => {
    // The stub git-update advances HEAD (commits on the fixture repo), then
    // the post-update stub asserts the OLD sha was passed — pre-HEAD capture.
    const { root, log, bin } = fixtureRoot();
    const oldSha = gitify(root);
    writeFileSync(
      join(bin, "git-update"),
      [
        "#!/usr/bin/env bash",
        'echo git-update >> "$DEVENV_UPDATE_LOG"',
        `git -C "$DEVENV_ROOT" commit -q --allow-empty -m advance`,
        "exit 0",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "git-update"), 0o755);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runUpdate(root, bin, log, startDir);
    expect(r.status).toBe(0);
    expect(readLog(log)).toEqual(["git-update", "bootstrap:run_update_tasks", `post-update:${oldSha}::`]);
  });
});

// ─── channel switching (devenv-update --channel <name>) ────────────────────
//
// These fixtures need a real origin with multiple branches so direction and
// checkout behavior are exercised against real git ancestry.

describe("devenv-update --channel (switching)", () => {
  it("forward switch (master -> beta): checks out the channel, runs the full update sequence", () => {
    const { root, log, bin } = channelFixture(["beta"]);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "beta"], startDir);
    expect(r.status).toBe(0);
    expect(currentBranch(root)).toBe("channels/beta");
    // Forward path: the standard sequence runs, and the scan covers the whole
    // channel delta — the scan base is the pre-switch (master) hash.
    const masterSha = (spawnSync("git", ["rev-parse", "master"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } }).stdout ?? "").trim();
    const betaSha = (spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } }).stdout ?? "").trim();
    expect(readLog(log)).toEqual(["git-update", "bootstrap:run_update_tasks", `post-update:${betaSha}:HEAD:${masterSha}`]);
    expect(r.out).toContain(`cwd-after=${startDir}`);
  });

  it("backward switch (beta -> master): updates target to remote tip, prints rebuild instruction, skips scan", () => {
    const { root, log, bin } = channelFixture(["beta"]);
    const env = { ...process.env, ...IDENTITY };
    spawnSync("git", ["checkout", "-q", "channels/beta"], { cwd: root, encoding: "utf8", env });
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "master"], startDir);
    expect(r.status).toBe(0);
    expect(currentBranch(root)).toBe("master");
    const head = (spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", env }).stdout ?? "").trim();
    const originMaster = (spawnSync("git", ["rev-parse", "origin/master"], { cwd: root, encoding: "utf8", env }).stdout ?? "").trim();
    expect(head).toBe(originMaster);
    expect(r.out).toContain("requires a container rebuild");
    expect(r.out).toContain("Rebuild Container");
    expect(readLog(log)).toEqual([]);
  });

  it("unknown channel: refused with usage, no repo mutation", () => {
    const { root, log, bin } = channelFixture(["beta"]);
    const before = currentBranch(root);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "omega"], startDir);
    expect(r.status).toBe(2);
    expect(r.out).toContain("unknown channel 'omega'");
    expect(currentBranch(root)).toBe(before);
    expect(readLog(log)).toEqual([]);
  });

  it("missing --channel value: usage error, exit 2", () => {
    const { root, log, bin } = channelFixture([]);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel"], startDir);
    expect(r.status).toBe(2);
    expect(r.out).toContain("requires a channel name");
  });

  it("unknown positional argument: refused with exit 2", () => {
    const { root, log, bin } = channelFixture([]);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["frobnicate"], startDir);
    expect(r.status).toBe(2);
    expect(r.out).toContain("unknown argument 'frobnicate'");
  });

  it("dirty tree: refused before any mutation, exit 1", () => {
    const { root, log, bin } = channelFixture(["beta"]);
    writeFileSync(join(root, "dirty.txt"), "x");
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "beta"], startDir);
    expect(r.status).toBe(1);
    expect(r.out).toContain("uncommitted or untracked changes");
    expect(currentBranch(root)).toBe("master");
    expect(readLog(log)).toEqual([]);
  });

  it("same-channel switch: no branch movement, plain update path", () => {
    const { root, log, bin } = channelFixture(["beta"]);
    const env = { ...process.env, ...IDENTITY };
    spawnSync("git", ["checkout", "-q", "channels/beta"], { cwd: root, encoding: "utf8", env });
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "beta"], startDir);
    expect(r.status).toBe(0);
    expect(r.out).toContain("Already on beta");
    expect(currentBranch(root)).toBe("channels/beta");
    expect(readLog(log).slice(0, 2)).toEqual(["git-update", "bootstrap:run_update_tasks"]);
  });

  it("diverged tips (beta local ahead, target master has its own commit): backward — rebuild required", () => {
    const { root, log, bin } = channelFixture(["beta"]);
    const env = { ...process.env, ...IDENTITY };
    spawnSync("git", ["checkout", "-q", "channels/beta"], { cwd: root, encoding: "utf8", env });
    spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "local beta work"], { cwd: root, encoding: "utf8", env });
    spawnSync("git", ["checkout", "-q", "master"], { cwd: root, encoding: "utf8", env });
    spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "master hotfix"], { cwd: root, encoding: "utf8", env });
    spawnSync("git", ["push", "-q", "origin", "master"], { cwd: root, encoding: "utf8", env });
    spawnSync("git", ["checkout", "-q", "channels/beta"], { cwd: root, encoding: "utf8", env });
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "master"], startDir);
    expect(r.status).toBe(0);
    expect(r.out).toContain("requires a container rebuild");
    expect(readLog(log)).toEqual([]);
  });

  it("forward switch scans from the pre-switch HEAD (the whole channel delta)", () => {
    // The trailer scan must cover pre-switch-HEAD..HEAD: a recreate trailer on
    // a commit BETWEEN master and beta fires on the first switch, even though
    // git-update is a no-op afterwards (the DWIM checkout lands on the tip).
    const { root, log, bin } = channelFixture(["beta"]);
    const env = { ...process.env, ...IDENTITY };
    // A commit with a Devenv-Action trailer between master and beta's tip.
    spawnSync("git", ["checkout", "-q", "channels/beta"], { cwd: root, encoding: "utf8", env });
    spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "needs rebuild", "-m", "Devenv-Action: recreate"], { cwd: root, encoding: "utf8", env });
    spawnSync("git", ["push", "-q", "origin", "channels/beta"], { cwd: root, encoding: "utf8", env });
    spawnSync("git", ["checkout", "-q", "master"], { cwd: root, encoding: "utf8", env });
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "beta"], startDir);
    expect(r.status).toBe(0);
    // The post-update stub logs old:new:scan_base — the scan base must be the
    // pre-switch (master) hash; the old ref is the post-checkout tip (HEAD at
    // pre_update_hash capture, after the DWIM checkout).
    const masterSha = (spawnSync("git", ["rev-parse", "master"], { cwd: root, encoding: "utf8", env }).stdout ?? "").trim();
    const betaTipSha = (spawnSync("git", ["rev-parse", "channels/beta"], { cwd: root, encoding: "utf8", env }).stdout ?? "").trim();
    const lines = readLog(log);
    expect(lines[2]).toContain(`post-update:${betaTipSha}:HEAD:${masterSha}`);
  });

  it("fetch failure during a switch: refuses, exit 1, nothing moved", () => {
    const { root, log, bin } = channelFixture(["beta"]);
    // Break the origin's URL so the fetch fails.
    const env = { ...process.env, ...IDENTITY };
    spawnSync("git", ["remote", "set-url", "origin", join(root, "no-such-remote.git")], { cwd: root, encoding: "utf8", env });
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "beta"], startDir);
    expect(r.status).toBe(1);
    expect(r.out).toContain("git fetch failed");
    expect(currentBranch(root)).toBe("master");
    expect(readLog(log)).toEqual([]);
  });

  it("the -c short flag switches channels like --channel", () => {
    const { root, log, bin } = channelFixture(["beta"]);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["-c", "beta"], startDir);
    expect(r.status).toBe(0);
    expect(currentBranch(root)).toBe("channels/beta");
  });

  it("--channel with an extra argument: refused, exit 2", () => {
    const { root, log, bin } = channelFixture(["beta"]);
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "beta", "extra"], startDir);
    expect(r.status).toBe(2);
    expect(r.out).toContain("takes exactly one value");
  });

  it("backward switch refuses when the local target branch is ahead of its remote", () => {
    // Local master carries an unpushed commit; switching beta -> master would
    // reset it away — the refusal fires before any movement.
    const { root, log, bin } = channelFixture(["beta"]);
    const env = { ...process.env, ...IDENTITY };
    spawnSync("git", ["checkout", "-q", "channels/beta"], { cwd: root, encoding: "utf8", env });
    // Make local master ahead WITHOUT touching the working tree: commit on a
    // temp branch, move master's ref, return to beta.
    spawnSync("git", ["branch", "-f", "master", "channels/beta"], { cwd: root, encoding: "utf8", env });
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runSwitch(root, bin, log, ["--channel", "master"], startDir);
    expect(r.status).toBe(1);
    expect(r.out).toContain("ahead of origin/master");
    expect(r.out).toContain("unpushed commits");
    expect(currentBranch(root)).toBe("channels/beta");
    expect(readLog(log)).toEqual([]);
  });
});

describe("devenv-update --version / --tag (pinning)", () => {
  // A pin-capable fixture: master with two release tags, v2.0.0 ahead of
  // v1.0.0 (master itself sits at v2.0.0). Returns { root, log, bin } with
  // DEVENV_ROOT as the clone; stubs tracked so the dirty-tree guard is quiet.
  function versionFixture(): { root: string; log: string; bin: string; v1: string; v2: string } {
    const { root, log, bin } = channelFixture([]);
    const env = { ...process.env, ...IDENTITY };
    const tag = (name: string) =>
      spawnSync("git", ["tag", name], { cwd: root, encoding: "utf8", env });
    tag("v1.0.0");
    const v1 = (spawnSync("git", ["rev-parse", "v1.0.0"], { cwd: root, encoding: "utf8", env }).stdout ?? "").trim();
    // One commit past v1.0.0 becomes v2.0.0 and the branch tip.
    spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "release 2"], { cwd: root, encoding: "utf8", env });
    tag("v2.0.0");
    const v2 = (spawnSync("git", ["rev-parse", "v2.0.0"], { cwd: root, encoding: "utf8", env }).stdout ?? "").trim();
    return { root, log, bin, v1, v2 };
  }

  function runPin(
    root: string, bin: string, log: string, args: string[], startDir: string,
  ): { status: number; out: string } {
    const script = [
      `source '${GEN}'`,
      `cd '${startDir}'`,
      `devenv-update ${args.map((a) => `'${a}'`).join(" ")}; rc=$?`,
      `echo "cwd-after=$(pwd)"`,
      "exit $rc",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      env: {
        ...process.env, ...IDENTITY,
        DEVENV_ROOT: root,
        DEVENV_UPDATE_LOG: log,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
      },
    });
    return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
  }

  const head = (root: string): string =>
    (spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } }).stdout ?? "").trim();
  const branch = (root: string): string =>
    (spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } }).stdout ?? "").trim();

  it("forward pin (--version v1): detaches at the tag, runs the scan from pre-checkout HEAD", () => {
    const { root, log, bin, v2 } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runPin(root, bin, log, ["--version", "v2.0.0"], startDir);
    // The fixture's master is AT v2.0.0's commit: HEAD is an ancestor
    // (identical), the forward lane runs, and the scan range is empty.
    expect(r.status).toBe(0);
    expect(head(root)).toBe(v2);
    expect(branch(root)).toBe("HEAD");
    expect(readLog(log)).toEqual(["bootstrap:run_update_tasks", `post-update:${v2}:HEAD:${v2}`]);
    expect(r.out).toContain(`cwd-after=${startDir}`);
  });

  it("forward pin with the bare version number normalizes to the v-prefixed tag", () => {
    const { root, log, bin } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    // v3 exists ahead of master: a genuine forward move onto the new tag.
    spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "release 3"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } });
    spawnSync("git", ["tag", "v3.0.0"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } });
    const r = runPin(root, bin, log, ["--version", "3.0.0"], startDir);
    expect(r.status).toBe(0);
    expect(branch(root)).toBe("HEAD");
    expect(head(root)).toBe(
      (spawnSync("git", ["rev-parse", "v3.0.0"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } }).stdout ?? "").trim(),
    );
  });

  it("--tag is a synonym for --version", () => {
    const { root, log, bin, v1 } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runPin(root, bin, log, ["--tag", "1.0.0"], startDir);
    expect(r.status).toBe(0);
    expect(head(root)).toBe(v1);
    expect(branch(root)).toBe("HEAD");
  });

  it("backward pin: detaches at the older tag, skips scan/bootstrap, prints the rebuild message", () => {
    const { root, log, bin, v1 } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runPin(root, bin, log, ["--version", "v1.0.0"], startDir);
    expect(r.status).toBe(0);
    expect(head(root)).toBe(v1);
    expect(branch(root)).toBe("HEAD");
    expect(r.out).toContain("Pinned to v1");
    expect(r.out).toContain("ALWAYS requires a container rebuild");
    expect(readLog(log)).toEqual([]);
  });

  it("unknown version: exit 2 with recent-tag hints, nothing moves", () => {
    const { root, log, bin } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const before = head(root);
    const r = runPin(root, bin, log, ["--version", "9.9.9"], startDir);
    expect(r.status).toBe(2);
    expect(r.out).toContain("unknown version '9.9.9'");
    expect(r.out).toContain("recent:");
    expect(head(root)).toBe(before);
    expect(branch(root)).toBe("master");
    expect(readLog(log)).toEqual([]);
  });

  it("--version with a missing value: usage error, exit 2", () => {
    const { root, log, bin } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runPin(root, bin, log, ["--version"], startDir);
    expect(r.status).toBe(2);
    expect(r.out).toContain("requires a release version");
  });

  it("--version with an extra argument: refused, exit 2", () => {
    const { root, log, bin } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    const r = runPin(root, bin, log, ["--version", "v1", "extra"], startDir);
    expect(r.status).toBe(2);
    expect(r.out).toContain("takes exactly one value");
  });

  it("dirty tree: refused before any mutation, exit 1", () => {
    const { root, log, bin } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    writeFileSync(join(root, "dirty.txt"), "x");
    const r = runPin(root, bin, log, ["--version", "v1"], startDir);
    expect(r.status).toBe(1);
    expect(r.out).toContain("before pinning a version");
    expect(branch(root)).toBe("master");
    expect(readLog(log)).toEqual([]);
  });

  it("plain devenv-update while pinned: refuses with the un-pin pointer, exit 1", () => {
    const { root, log, bin } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    spawnSync("git", ["checkout", "-q", "--detach", "v1.0.0"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } });
    const r = runPin(root, bin, log, [], startDir);
    expect(r.status).toBe(1);
    expect(r.out).toContain("pinned at v1.0.0");
    expect(r.out).toContain("--channel <name>");
    expect(readLog(log)).toEqual([]);
    expect(head(root)).toBe(
      (spawnSync("git", ["rev-parse", "v1.0.0"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } }).stdout ?? "").trim(),
    );
  });

  it("--channel while pinned: returns to the channel (un-pin path works)", () => {
    const { root, log, bin } = versionFixture();
    const startDir = tmpPath("start");
    mkdirSync(startDir, { recursive: true });
    spawnSync("git", ["checkout", "-q", "--detach", "v1.0.0"], { cwd: root, encoding: "utf8", env: { ...process.env, ...IDENTITY } });
    const r = runPin(root, bin, log, ["--channel", "master"], startDir);
    // master's tip is ahead of the pin: a forward move back onto the channel.
    expect(r.status).toBe(0);
    expect(branch(root)).toBe("master");
  });
});

describe("post-update trailer scan", () => {
  const SCAN = fileURLToPath(new URL("../../../.devcontainer/post-update.bash", import.meta.url));
  const env = (): NodeJS.ProcessEnv => ({ ...process.env, ...IDENTITY, HOME: tmpPath() });
  const git = (...args: string[]): string =>
    (spawnSync("git", args, { cwd: tmpPath("scan"), encoding: "utf8", env: env() }).stdout ?? "").trim();
  const commit = (message: string, file?: string): string => {
    if (file !== undefined) {
      writeFileSync(tmpPath("scan", file), `${file}\n`);
      git("add", file);
    }
    git("commit", "-q", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const highest = (oldRef: string, newRef: string): string =>
    (spawnSync("bash", ["-c", `source "${SCAN}"; devenv_highest_action ${oldRef} ${newRef}`], {
      cwd: tmpPath("scan"),
      encoding: "utf8",
      env: env(),
    }).stdout ?? "").trim();

  // `old` is what the user holds; `rewritten` replays the same change on a new base.
  function rewrittenHistory(): { old: string; rewritten: () => string } {
    mkdirSync(tmpPath("scan"), { recursive: true });
    git("init", "-q", "-b", "master");
    const base = commit("base");
    const seen = commit("feat: seen\n\nDevenv-Action: recreate", "seen.txt");
    git("checkout", "-q", "-b", "other", base);
    commit("fix: hotfix", "hotfix.txt");
    git("cherry-pick", seen);
    return { old: seen, rewritten: () => git("rev-parse", "HEAD") };
  }

  it("does not fire again for a commit that was only replayed", () => {
    const h = rewrittenHistory();
    expect(highest(h.old, h.rewritten())).toBe("nothing");
  });

  it("fires for a new commit, including an empty trailer-only one", () => {
    const h = rewrittenHistory();
    commit("chore: new\n\nDevenv-Action: restart", "new.txt");
    expect(highest(h.old, h.rewritten())).toBe("restart");
    commit("chore: rebuild\n\nDevenv-Action: bootstrap");
    expect(highest(h.old, h.rewritten())).toBe("bootstrap");
  });

  it("counts an empty commit even when the old side has an empty one too", () => {
    mkdirSync(tmpPath("scan"), { recursive: true });
    git("init", "-q", "-b", "master");
    const base = commit("base");
    const old = commit("chore: old empty");
    git("checkout", "-q", "-b", "other", base);
    expect(highest(old, commit("chore: new empty\n\nDevenv-Action: bootstrap"))).toBe("bootstrap");
  });

  it("fires for an amended commit that gained an action, with the patch unchanged", () => {
    const h = rewrittenHistory();
    git("commit", "-q", "--amend", "-m", "feat: seen", "-m", "Devenv-Action: bootstrap");
    expect(highest(h.old, h.rewritten())).toBe("bootstrap");
  });

  it("fires for an amend that only re-indents, keeping the action", () => {
    const h = rewrittenHistory();
    writeFileSync(tmpPath("scan", "seen.txt"), "  seen.txt\n");
    git("add", "seen.txt");
    git("commit", "-q", "--amend", "--no-edit");
    expect(highest(h.old, h.rewritten())).toBe("recreate");
  });

  it("still tells copies from re-indents when git is configured to always colour", () => {
    const h = rewrittenHistory();
    git("config", "color.ui", "always");
    expect(highest(h.old, h.rewritten())).toBe("nothing");
    writeFileSync(tmpPath("scan", "seen.txt"), "  seen.txt\n");
    git("add", "seen.txt");
    git("commit", "-q", "--amend", "--no-edit");
    expect(highest(h.old, h.rewritten())).toBe("recreate");
  });

  it("asks again when the rewrite removed a revert that carried an action", () => {
    const h = rewrittenHistory();
    git("checkout", "-q", "master");
    git("revert", "--no-edit", h.old);
    git("commit", "-q", "--amend", "-m", "revert: seen", "-m", "Devenv-Action: bootstrap");
    const reverted = git("rev-parse", "HEAD");
    git("checkout", "-q", "other");
    expect(highest(reverted, h.rewritten())).toBe("recreate");
  });

  it("asks again when the rewrite removed a plain revert", () => {
    const h = rewrittenHistory();
    git("checkout", "-q", "master");
    git("revert", "--no-edit", h.old);
    const reverted = git("rev-parse", "HEAD");
    git("checkout", "-q", "other");
    expect(highest(reverted, h.rewritten())).toBe("recreate");
  });

  it("is not misled by signature display being switched on", () => {
    const h = rewrittenHistory();
    git("config", "log.showSignature", "true");
    expect(highest(h.old, h.rewritten())).toBe("nothing");
  });

  it("scans a plain fast-forward range as before", () => {
    mkdirSync(tmpPath("scan"), { recursive: true });
    git("init", "-q", "-b", "master");
    const base = commit("base");
    expect(highest(base, commit("feat: x\n\nDevenv-Action: restart", "x.txt"))).toBe("restart");
  });
});
