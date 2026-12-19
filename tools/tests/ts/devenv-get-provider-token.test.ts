// devenv-get-provider-token: the stdout contract other tools depend on. Every run
// is a child process against a scratch devenv.config and a stand-in `gh`, so no
// credential store is read.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TOOL = join(import.meta.dirname, "../../ts/devenv-get-provider-token.ts");
let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "provider-token-"));
  // Stands in for `gh auth token`. It echoes an env token if one reaches it, as
  // the real CLI does, so a test sees whether the variable was scrubbed.
  writeFileSync(
    join(root, "gh"),
    `#!/bin/sh
[ "$*" = "auth token" ] || exit 64
if [ -n "$GH_TOKEN" ]; then echo "$GH_TOKEN"; exit 0; fi
[ -n "$STUB_STORE" ] || { echo "not logged in" >&2; exit 1; }
echo "$STUB_STORE"
`,
  );
  chmodSync(join(root, "gh"), 0o755);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(args: string[], opts: { allowlist?: string; env?: Record<string, string> } = {}) {
  writeFileSync(join(root, "devenv.config"), `[provider]\nname=github\ntoken_env_allowlist=${opts.allowlist ?? ""}\n`);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "GH_TOKEN" && k !== "GITHUB_TOKEN") env[k] = v;
  }
  env["PATH"] = `${root}${delimiter}${process.env["PATH"] ?? ""}`;
  env["DEVENV_ROOT"] = root;
  return spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", env: { ...env, ...opts.env } });
}

describe("devenv-get-provider-token", () => {
  it("prints the stored token and nothing else", () => {
    const r = run(["--print"], { env: { STUB_STORE: "store-token" } });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("store-token\n");
  });

  it("with no token exits non-zero with empty stdout", () => {
    const r = run(["--print"], { env: { STUB_STORE: "" } });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("No provider token is available");
  });

  it("takes GH_TOKEN only when the allowlist names it", () => {
    const env = { GH_TOKEN: "env-token", STUB_STORE: "store-token" };
    expect(run(["--print"], { allowlist: "GH_TOKEN", env }).stdout).toBe("env-token\n");
    const refused = run(["--print"], { env });
    expect(refused.stdout).toBe("store-token\n");
    expect(refused.stderr).not.toContain("env-token");
  });

  it("never prints a blank or padded token", () => {
    const blank = run(["--print"], { allowlist: "GH_TOKEN", env: { GH_TOKEN: " " } });
    expect(blank.status).toBe(1);
    expect(blank.stdout).toBe("");
    const padded = run(["--print"], { allowlist: "GH_TOKEN", env: { GH_TOKEN: " env-token\n" } });
    expect(padded.stdout).toBe("env-token\n");
  });

  it("without a config exits non-zero with empty stdout", () => {
    const r = run(["--print"], { env: { DEVENV_ROOT: join(root, "nowhere"), STUB_STORE: "store-token" } });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
  });

  it.each([[[]], [["--help"]], [["--help", "--print"]]])("shows usage and no token for %j", (args) => {
    const r = run(args, { env: { STUB_STORE: "store-token" } });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: devenv-get-provider-token");
    expect(r.stdout + r.stderr).not.toContain("store-token");
  });

  it("refuses unknown input without printing a token", () => {
    for (const args of [["--prnt"], ["--print", "extra"]]) {
      const r = run(args, { env: { STUB_STORE: "store-token" } });
      expect(r.status).toBe(2);
      expect(r.stdout).toBe("");
    }
  });
});
