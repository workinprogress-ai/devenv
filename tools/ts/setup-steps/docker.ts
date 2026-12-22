#!/usr/bin/env node
// docker.ts — provision step: docker group membership and the nested Docker
// daemon's defaults (/etc/docker/daemon.json, or $DEVENV_DOCKER_DAEMON_JSON).
//
// Idempotent: usermod -aG and mkdir -p are repeatable; daemon.json is
// rewritten only when merging the defaults changes it, and every key not named
// in the defaults is preserved. The daemon reads daemon.json on boot, so a
// change applies after the next container restart, and only to containers
// created after it: Docker records each container's runtime at create time.

import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { toolbox } from "./lib.ts";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

// Deep-merge `defaults` over `target`: nested objects merge, any other value
// from `defaults` replaces; keys only in `target` are kept.
function mergeDefaults(target: Json, defaults: Json): Json {
  const out: Json = { ...target };
  for (const [key, value] of Object.entries(defaults)) {
    const existing = out[key];
    out[key] = isObject(value) && isObject(existing) ? mergeDefaults(existing, value) : value;
  }
  return out;
}

// Defaults for the nested Docker daemon: keys listed here win. Add future
// daemon defaults to this object.
const DOCKER_DAEMON_DEFAULTS: Json = {
  // Containers default to a soft open-files limit of 1024, which makes the
  // Mongo test container panic with "Too many open files" in a full test run.
  "default-ulimits": { nofile: { Name: "nofile", Hard: 1048576, Soft: 1048576 } },
};

// The runtime that clears dead device mounts before each container is created (.devcontainer/runc-heal.sh).
// It is registered only when the script is present and executable: a runtime path that does not resolve
// would stop every container from starting.
const HEAL_RUNTIME = "runc-heal";
const healScript = join(toolbox(), ".devcontainer", "runc-heal.sh");

function isExecutableFile(path: string): boolean {
  try {
    const st = statSync(path);
    return st.isFile() && (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

const daemonDefaults: Json = { ...DOCKER_DAEMON_DEFAULTS };
if (isExecutableFile(healScript)) {
  daemonDefaults["runtimes"] = { [HEAL_RUNTIME]: { path: healScript } };
  daemonDefaults["default-runtime"] = HEAL_RUNTIME;
} else {
  console.error(`WARN: ${healScript} is missing or not executable — the ${HEAL_RUNTIME} runtime is not registered`);
}

spawnSync("sudo", ["usermod", "-aG", "docker", "vscode"], { stdio: "ignore" });
spawnSync("sudo", ["mkdir", "-p", "/etc/docker"], { stdio: "ignore" });

// The daemon config path is overridable so a test run never rewrites the real daemon's config.
const daemonJson = process.env["DEVENV_DOCKER_DAEMON_JSON"] || "/etc/docker/daemon.json";
const read = spawnSync("sudo", ["cat", daemonJson], { encoding: "utf8" });
const raw = read.status === 0 ? read.stdout.trim() : "";
let current: unknown = {};
try {
  current = raw ? JSON.parse(raw) : {};
} catch {
  current = null;
}
if (!isObject(current)) {
  console.error(`WARN: ${daemonJson} is not a JSON object — left untouched, docker daemon defaults not applied`);
} else {
  const merged = mergeDefaults(current, daemonDefaults);
  if (JSON.stringify(merged) !== JSON.stringify(current)) {
    const wrote = spawnSync("sudo", ["tee", daemonJson], { input: JSON.stringify(merged, null, 2) + "\n", stdio: ["pipe", "ignore", "inherit"] });
    if (wrote.status !== 0) console.error(`WARN: could not write ${daemonJson} — docker daemon defaults not applied`);
  }
}

console.log("docker: ok");
