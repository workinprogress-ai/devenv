// Behaviour of the docker setup step (tools/ts/setup-steps/docker.ts): it merges the nested Docker
// daemon's defaults into /etc/docker/daemon.json. The step runs against a stubbed `sudo` that maps
// that path onto a scratch file, so nothing outside the temp directory is read or written.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALLS_LOG_NAME, pathWithStubs, rmrf, stubCli, tmpDir, TOOLS } from "./harness/index.ts";

const STEP = join(TOOLS, "ts", "setup-steps", "docker.ts");

let dir = "";
let daemonJson = "";
let toolbox = "";
let healScript = "";

// A `sudo` that serves the daemon.json reads and writes from the scratch file and logs every call.
const SUDO = (calls: string, file: string): string =>
  [
    "#!/usr/bin/env bash",
    `printf '%s\\n' "sudo $*" >> "${calls}"`,
    'case "$1" in',
    `  cat) [ -f "${file}" ] && cat "${file}" || exit 1 ;;`,
    `  tee) cat > "${file}" ;;`,
    "  *) exit 0 ;;",
    "esac",
  ].join("\n");

// Put an executable heal script into the scratch toolbox, as the running devenv has.
function installHealScript(mode = 0o755): void {
  mkdirSync(join(toolbox, ".devcontainer"), { recursive: true });
  writeFileSync(healScript, "#!/bin/bash\n");
  chmodSync(healScript, mode);
}

function runStep(extraEnv: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync("node", [STEP], {
    encoding: "utf8",
    env: { ...process.env, PATH: pathWithStubs(dir), DEVENV_TOOLBOX_ROOT: toolbox, DEVENV_DOCKER_DAEMON_JSON: "", ...extraEnv },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const teeCalls = (): number => {
  const log = join(dir, CALLS_LOG_NAME);
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("sudo tee")).length : 0;
};

beforeEach(() => {
  dir = tmpDir("docker-step");
  daemonJson = join(dir, "daemon.json");
  toolbox = join(dir, "toolbox");
  healScript = join(toolbox, ".devcontainer", "runc-heal.sh");
  mkdirSync(toolbox, { recursive: true });
  stubCli(dir, "sudo", SUDO(join(dir, CALLS_LOG_NAME), daemonJson));
});

afterEach(() => rmrf(dir));

describe("docker setup step: daemon.json defaults", () => {
  it("reads and writes the path in DEVENV_DOCKER_DAEMON_JSON, never the real daemon.json", () => {
    const scratch = join(dir, "other-daemon.json");
    expect(runStep({ DEVENV_DOCKER_DAEMON_JSON: scratch }).status).toBe(0);
    const calls = readFileSync(join(dir, CALLS_LOG_NAME), "utf8");
    expect(calls).toContain(`sudo cat ${scratch}`);
    expect(calls).toContain(`sudo tee ${scratch}`);
    expect(calls).not.toContain("/etc/docker/daemon.json");
  });

  it("creates the file with the default ulimits when none exists", () => {
    const r = runStep();
    expect(r.status).toBe(0);
    expect(JSON.parse(readFileSync(daemonJson, "utf8"))["default-ulimits"].nofile).toEqual({ Name: "nofile", Hard: 1048576, Soft: 1048576 });
  });

  it("keeps keys the defaults do not name", () => {
    writeFileSync(daemonJson, JSON.stringify({ "log-level": "warn", dns: ["10.0.0.1"] }));
    expect(runStep().status).toBe(0);
    const merged = JSON.parse(readFileSync(daemonJson, "utf8"));
    expect(merged["log-level"]).toBe("warn");
    expect(merged.dns).toEqual(["10.0.0.1"]);
    expect(merged["default-ulimits"]).toBeDefined();
  });

  it("lets the defaults win over an existing value for the same key", () => {
    writeFileSync(daemonJson, JSON.stringify({ "default-ulimits": { nofile: { Name: "nofile", Hard: 1, Soft: 1 } } }));
    expect(runStep().status).toBe(0);
    expect(JSON.parse(readFileSync(daemonJson, "utf8"))["default-ulimits"].nofile.Soft).toBe(1048576);
  });

  it("does not rewrite the file when the merge changes nothing", () => {
    expect(runStep().status).toBe(0);
    const firstWrites = teeCalls();
    expect(firstWrites).toBe(1);
    expect(runStep().status).toBe(0);
    expect(teeCalls()).toBe(firstWrites);
  });

  it("leaves a file that is not a JSON object untouched and warns", () => {
    writeFileSync(daemonJson, "[1, 2, 3]");
    const r = runStep();
    expect(r.status).toBe(0);
    expect(readFileSync(daemonJson, "utf8")).toBe("[1, 2, 3]");
    expect(r.stderr).toContain("left untouched");
    expect(teeCalls()).toBe(0);
  });
});

describe("docker setup step: runc-heal runtime", () => {
  it("registers the runtime and makes it the default when the script is executable", () => {
    installHealScript();
    expect(runStep().status).toBe(0);
    const merged = JSON.parse(readFileSync(daemonJson, "utf8"));
    expect(merged.runtimes).toEqual({ "runc-heal": { path: healScript } });
    expect(merged["default-runtime"]).toBe("runc-heal");
  });

  it("keeps other registered runtimes and every other key", () => {
    installHealScript();
    writeFileSync(daemonJson, JSON.stringify({ runtimes: { gvisor: { path: "/usr/local/bin/runsc" } }, "log-level": "warn" }));
    expect(runStep().status).toBe(0);
    const merged = JSON.parse(readFileSync(daemonJson, "utf8"));
    expect(merged.runtimes.gvisor).toEqual({ path: "/usr/local/bin/runsc" });
    expect(merged.runtimes["runc-heal"].path).toBe(healScript);
    expect(merged["log-level"]).toBe("warn");
  });

  it("repoints the runtime when the script path changed", () => {
    installHealScript();
    writeFileSync(daemonJson, JSON.stringify({ runtimes: { "runc-heal": { path: "/old/place/runc-heal.sh" } }, "default-runtime": "runc-heal" }));
    expect(runStep().status).toBe(0);
    expect(JSON.parse(readFileSync(daemonJson, "utf8")).runtimes["runc-heal"].path).toBe(healScript);
  });

  it("does not rewrite the file on a second run", () => {
    installHealScript();
    expect(runStep().status).toBe(0);
    expect(teeCalls()).toBe(1);
    expect(runStep().status).toBe(0);
    expect(teeCalls()).toBe(1);
  });

  it("does not register the runtime, and warns, when the script is missing", () => {
    const r = runStep();
    expect(r.status).toBe(0);
    const merged = JSON.parse(readFileSync(daemonJson, "utf8"));
    expect(merged.runtimes).toBeUndefined();
    expect(merged["default-runtime"]).toBeUndefined();
    expect(r.stderr).toContain("runc-heal runtime is not registered");
  });

  it("does not register the runtime when the script is not executable", () => {
    installHealScript(0o644);
    const r = runStep();
    expect(JSON.parse(readFileSync(daemonJson, "utf8"))["default-runtime"]).toBeUndefined();
    expect(r.stderr).toContain("not executable");
  });
});
