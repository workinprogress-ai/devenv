// Behavioral tests for the key commands the doctl and tailscale install extras
// install. Locks: closed stdin refuses without hanging, the DO token is saved
// only after doctl accepts it and never travels in argv, and --help/-h is never
// consumed as a token or key. doctl, sudo and tailscale are PATH stubs.
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, chmodSync, readFileSync, existsSync, statSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const PROJECT_ROOT = join(__dirname, "../../..");
const DO_TOOL = join(PROJECT_ROOT, ".devcontainer/install-extras/doctl/digital-ocean-key-update.sh");
const TS_TOOL = join(PROJECT_ROOT, ".devcontainer/install-extras/tailscale/tailscale-key-update.sh");

let root: string;      // sandbox root
let binDir: string;    // PATH stubs
let callLog: string;
let devenvRoot: string;

function stub(name: string, body: string): void {
  const p = join(binDir, name);
  writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(p, 0o755);
}

// Each script runs from tools/custom/ of a fixture checkout, where install-extras puts it. The
// checkout carries the real env-var updater behind a hand-written stub.
let fixtureCheckout: string;

function buildFixtureCheckout(): string {
  const co = join(root, "checkout");
  mkdirSync(join(co, "tools", "custom"), { recursive: true });
  cpSync(join(PROJECT_ROOT, "tools/ts"), join(co, "tools/ts"), { recursive: true });
  cpSync(join(PROJECT_ROOT, "tools/lib"), join(co, "tools/lib"), { recursive: true });
  const stubPath = join(co, "tools", "devenv-add-env-vars");
  writeFileSync(stubPath, '#!/bin/bash\nexec node "$(dirname "$0")/ts/devenv-add-env-vars.ts" "$@"\n');
  chmodSync(stubPath, 0o755);
  for (const tool of [DO_TOOL, TS_TOOL]) cpSync(tool, join(co, "tools", "custom", basename(tool)));
  return co;
}

function runTool(tool: string, args: string[], input: string | null): { status: number; out: string } {
  const r = spawnSync("bash", [join(fixtureCheckout, "tools", "custom", basename(tool)), ...args], {
    encoding: "utf8",
    input: input ?? "",
    env: {
      HOME: root,
      DEVENV_ROOT: devenvRoot,
      CALL_LOG: callLog,
      PATH: `${binDir}:${process.env["PATH"]}`,
    },
  });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

function readCalls(): string {
  return existsSync(callLog) ? readFileSync(callLog, "utf8") : "";
}

beforeEach(() => {
  root = join(tmpdir(), `keyupd-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  binDir = join(root, "bin");
  devenvRoot = join(root, "devroot");
  callLog = join(root, "calls.log");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(join(devenvRoot, ".setup"), { recursive: true });
  mkdirSync(join(devenvRoot, ".runtime"), { recursive: true });
  // The updater requires the env-vars file to pre-exist (its own contract);
  // the bootstrap creates it before any key rotation can run.
  writeFileSync(join(devenvRoot, ".runtime", "env-vars.sh"), "#!/bin/bash\n# generated\n");
  writeFileSync(callLog, "");
  fixtureCheckout = buildFixtureCheckout();
  cpSync(join(fixtureCheckout, "tools"), join(devenvRoot, "tools"), { recursive: true });

  // PATH stubs for the tailscale path.
  stub("sudo", 'echo "sudo $*" >> "${CALL_LOG:?}"\nexec "$@"');
  stub(
    "tailscale",
    `echo "tailscale $*" >> "\${CALL_LOG:?}"
case "$1 $2" in
    "status --json") echo '{"HostName": "testhost"}' ;;
    up) exit 0 ;;
    status) echo "testhost   user@   -" ;;
    *) exit 0 ;;
esac`,
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("digital-ocean-key-update", () => {
  const TOKEN = "d0token1234567890abcdef1234567890";
  const tokenFile = (): string => join(devenvRoot, ".setup", "digitalocean_token.txt");
  const doctl = (status: number): void =>
    stub("doctl", `echo "doctl $* env=\${DIGITALOCEAN_ACCESS_TOKEN:-}" >> "\${CALL_LOG:?}"\nexit ${status}`);

  it("no token refuses without hanging and never calls doctl", () => {
    doctl(0);
    const r = runTool(DO_TOOL, [], "");
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("no token provided");
    expect(readCalls()).toBe("");
    expect(existsSync(tokenFile())).toBe(false);
  });

  it("a piped token logs doctl in through the environment and is saved 0600", () => {
    doctl(0);
    const r = runTool(DO_TOOL, [], TOKEN);
    expect(r.status, r.out).toBe(0);
    expect(readCalls()).toBe(`doctl auth init env=${TOKEN}\n`);
    expect(statSync(tokenFile()).mode & 0o777).toBe(0o600);
    expect(readFileSync(tokenFile(), "utf8")).toBe(`${TOKEN}\n`);
    expect(existsSync(join(devenvRoot, ".runtime", "env-vars.user.sh"))).toBe(false);
  });

  it("a token doctl rejects is not saved", () => {
    doctl(1);
    const r = runTool(DO_TOOL, [], `${TOKEN}\n`);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("nothing was saved");
    expect(existsSync(tokenFile())).toBe(false);
  });

  it("a token given as an argument is refused", () => {
    doctl(0);
    const r = runTool(DO_TOOL, [TOKEN], "");
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("not accepted as an argument");
    expect(readCalls()).toBe("");
  });

  it.each(["--help", "-h"])("%s exits 0 without prompting", (flag) => {
    const r = runTool(DO_TOOL, [flag], "");
    expect(r.status).toBe(0);
    expect(r.out).toContain("Usage: digital-ocean-key-update");
  });
});

describe("tailscale-key-update", () => {
  it("closed stdin refuses without hanging", () => {
    const r = runTool(TS_TOOL, [], "");
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("no key provided");
    expect(readCalls()).not.toContain("sudo tailscale up");
  });

  it("non-tskey input refuses before any daemon call", () => {
    const r = runTool(TS_TOOL, [], "not-a-tskey\n");
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("invalid key format");
    expect(readCalls()).not.toContain("sudo tailscale up");
  });

  it("valid key re-auths the daemon and persists the value", () => {
    const r = runTool(TS_TOOL, [], "tskey-abc123def456\n");
    expect(r.status).toBe(0);
    expect(r.out).toContain("re-connected");
    expect(readCalls()).toContain("sudo tailscale up --authkey=tskey-abc123def456");
    const envFile = join(devenvRoot, ".runtime", "env-vars.user.sh");
    expect(readFileSync(envFile, "utf8")).toContain("export TS_AUTHKEY=tskey-abc123def456");
  });

  it("a positional key is used without prompting, even if stdin never answers", () => {
    const r = runTool(TS_TOOL, ["tskey-posarg123"], null);
    expect(r.status).toBe(0);
    expect(r.out).toContain("re-connected");
    expect(readCalls()).toContain("sudo tailscale up --authkey=tskey-posarg123");
  });

  it("a positional key works with closed stdin", () => {
    const r = runTool(TS_TOOL, ["tskey-posarg123"], "");
    expect(r.status).toBe(0);
    expect(readCalls()).toContain("sudo tailscale up --authkey=tskey-posarg123");
  });

  it("a positional key wins over anything on stdin", () => {
    const r = runTool(TS_TOOL, ["tskey-fromarg"], "tskey-fromstdin\n");
    expect(r.status).toBe(0);
    expect(readCalls()).toContain("sudo tailscale up --authkey=tskey-fromarg");
    expect(readCalls()).not.toContain("tskey-fromstdin");
  });

  it("a positional key is validated like a prompted one", () => {
    const r = runTool(TS_TOOL, ["not-a-tskey"], "");
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("invalid key format");
    expect(readCalls()).not.toContain("sudo tailscale up");
  });

  it("--help exits 0 without prompting", () => {
    const r = runTool(TS_TOOL, ["--help"], "");
    expect(r.status).toBe(0);
    expect(r.out).toContain("Usage: tailscale-key-update");
  });

  it("-h short flag also exits 0", () => {
    const r = runTool(TS_TOOL, ["-h"], "");
    expect(r.status).toBe(0);
    expect(r.out).toContain("Usage:");
  });
});
