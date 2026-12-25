// The background fast-forward sync must authenticate
// the way the active provider expects (header shape: GitHub vs Azure).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const TOOLS = join(ROOT, "tools");

let TMP = "";
let DEVENV_ROOT = "";
let GIT_ARGS_LOG = "";

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), `cknow-${Date.now()}-${Math.random().toString(36).slice(2)}`));
  DEVENV_ROOT = join(TMP, "devenv-root");
  GIT_ARGS_LOG = join(TMP, "git-args.log");
  mkdirSync(join(TMP, "bin"), { recursive: true });
  mkdirSync(join(TMP, "repo", ".git"), { recursive: true });
  mkdirSync(DEVENV_ROOT, { recursive: true });
  writeFileSync(GIT_ARGS_LOG, "");
  // Spawned fixtures configure the provider per-test via their own devenv.config;
  // an inherited provider selection from the parent shell would beat that config
  // (provider_load short-circuits on a non-empty PROVIDER_NAME).
  delete process.env.PROVIDER_NAME;
  // nohup runs its command synchronously here so the test can read what git received.
  writeFileSync(join(TMP, "bin", "nohup"), '#!/usr/bin/env bash\nexec "$@"\n');
  writeFileSync(join(TMP, "bin", "git"), 'printf "%s\\n" "$*" >> "$GIT_ARGS_LOG"\nexit 0\n');
  chmodSync(join(TMP, "bin", "nohup"), 0o755);
  chmodSync(join(TMP, "bin", "git"), 0o755);
});

// run_sync <provider-config-block>: sources the library under that config,
// fakes the token, and runs one background-style sync of $TMP/repo.
function runSync(configBlock: string): { status: number; out: string } {
  writeFileSync(join(DEVENV_ROOT, "devenv.config"), configBlock.replace(/\\n/g, "\n"));
  const r = spawnSync(
    "bash",
    [
      "-c",
      `export DEVENV_ROOT='${DEVENV_ROOT}' DEVENV_ROOT_SET=1\n` +
      `source '${TOOLS}/lib/copilot-knowledge.bash'\n` +
      `provider_secret_get() { echo sekret; }\n` +
      `pull_copilot_side_repo_on_container_start '${join(TMP, "repo")}' x\n` +
      `wait\n`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DEVENV_TOOLS: TOOLS,
        GIT_ARGS_LOG,
        PATH: `${join(TMP, "bin")}:${process.env.PATH ?? ""}`,
      },
    },
  );
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

describe("copilot knowledge sync auth", () => {
  it("github provider: the sync authenticates with the GitHub basic-auth header", () => {
    runSync("[organization]\\nname=t\\norg=acme\\n");
    const expected = spawnSync("bash", ["-c", "printf 'x-access-token:sekret' | base64 -w0"], { encoding: "utf8" }).stdout?.trim();
    expect(GIT_ARGS_LOG.length > 0 || spawnSync("test", ["-s", GIT_ARGS_LOG]).status === 0).toBe(true);
    expect(
      spawnSync("grep", ["-q", `AUTHORIZATION: basic ${expected}`, GIT_ARGS_LOG]).status,
      `log: ${spawnSync("cat", [GIT_ARGS_LOG], { encoding: "utf8" }).stdout}`,
    ).toBe(0);
  });

  it("azure provider: the sync authenticates with the Azure PAT basic-auth header, not the GitHub one", () => {
    runSync("[organization]\\nname=t\\norg=acme\\n[provider]\\nname=azure\\nazure_org=acme\\nazure_project=proj\\n");
    const azure = spawnSync("bash", ["-c", "printf ':sekret' | base64 -w0"], { encoding: "utf8" }).stdout?.trim();
    const github = spawnSync("bash", ["-c", "printf 'x-access-token:sekret' | base64 -w0"], { encoding: "utf8" }).stdout?.trim();
    expect(spawnSync("grep", ["-q", `AUTHORIZATION: Basic ${azure}`, GIT_ARGS_LOG]).status).toBe(0);
    expect(spawnSync("grep", ["-F", github ?? "", GIT_ARGS_LOG]).status).not.toBe(0);
  });
});

// The start script runs in a terminal that closes when it ends, which sends a hangup to everything still attached to it.
describe("a pull that is still running when the start script ends", () => {
  it.each([["with a token", "sekret"], ["without a token", ""]])("finishes and leaves the toolbox locked (%s)", async (_name, token) => {
    const toolbox = join(TMP, "toolbox");
    const code = join(toolbox, "tools", "ts", "t.ts");
    const started = join(TMP, "pull-started");
    const finished = join(TMP, "pull-finished");
    const lock = join(toolbox, ".runtime", "guard-lock", "writer.lock.d");
    const remote = join(TMP, "remote-call-while-open");
    mkdirSync(join(toolbox, "tools", "ts"), { recursive: true });
    mkdirSync(join(toolbox, "copilot", "knowledge", ".git"), { recursive: true });
    mkdirSync(join(toolbox, ".runtime"));
    writeFileSync(code, "x");
    symlinkSync(join(TOOLS, "ts", "devenv-guard-lock.ts"), join(toolbox, "tools", "ts", "devenv-guard-lock.ts"));
    writeFileSync(join(DEVENV_ROOT, "devenv.config"), "[organization]\nname=t\norg=acme\n");
    // The real nohup, and a pull slow enough to outlive the script.
    rmSync(join(TMP, "bin", "nohup"));
    writeFileSync(join(TMP, "bin", "git"), `#!/bin/bash\ncase "$*" in\n*" merge "*) touch '${started}'; sleep 1; touch '${finished}';;\n*" fetch "* | *" pull "*) [ -d '${lock}' ] && touch '${remote}';;\nesac\nexit 0\n`);
    const start = join(TMP, "start.sh");
    writeFileSync(
      start,
      `source '${TOOLS}/lib/copilot-knowledge.bash'\n` +
        `provider_secret_get() { printf '%s' '${token}'; }\n` +
        `pull_copilot_side_repo_on_container_start '${join(toolbox, "copilot", "knowledge")}' x\n` +
        `for _ in $(seq 300); do [ -e '${started}' ] && exit 0; sleep 0.1; done\nexit 1\n`,
    );
    const r = spawnSync("script", ["-qec", `bash '${start}'`, "/dev/null"], {
      encoding: "utf8",
      input: "",
      env: { ...process.env, DEVENV_ROOT, DEVENV_ROOT_SET: "1", DEVENV_TOOLS: TOOLS, PATH: `${join(TMP, "bin")}:${process.env.PATH ?? ""}` },
    });
    expect(r.status, r.stdout).toBe(0);

    for (let i = 0; i < 100 && existsSync(lock); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(existsSync(finished)).toBe(true);
    // A stalled network must not keep the toolbox open.
    expect(existsSync(remote)).toBe(false);
    expect(existsSync(lock)).toBe(false);
    expect(statSync(code).mode & 0o222).toBe(0);
  });
});

it("the start-up pull brings a side repo up to date with its remote", () => {
  const sh = [
    "set -e",
    "export GIT_CONFIG_GLOBAL=/dev/null GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t",
    `cd '${TMP}'`,
    "git init -q -b trunk upstream; echo one > upstream/f; git -C upstream add f; git -C upstream commit -qm one",
    "git clone -q upstream side",
    "echo two > upstream/f; git -C upstream commit -qam two",
    `source '${TOOLS}/lib/copilot-knowledge.bash'`,
    "provider_secret_get() { :; }",
    `pull_copilot_side_repo_on_container_start '${join(TMP, "side")}' x`,
    "wait",
    "cat side/f",
  ].join("\n");
  writeFileSync(join(DEVENV_ROOT, "devenv.config"), "[organization]\nname=t\norg=acme\n");
  const r = spawnSync("bash", ["-c", sh], { encoding: "utf8", env: { ...process.env, DEVENV_ROOT, DEVENV_ROOT_SET: "1", DEVENV_TOOLS: TOOLS } });
  expect(r.stdout, r.stderr).toBe("two\n");
});
