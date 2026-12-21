#!/usr/bin/env node
// setup-steps/lib.ts — shared helpers for the setup step modules.
//
// Step modules are short-lived processes executed by the setup orchestrator
// (tools/ts/setup.ts): stdio is inherited (or piped under --json), failures
// exit non-zero, output chatter goes to stdout, warnings to stderr — matching
// the bash step functions they replace.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configGetRaw } from "../../lib/core/config.ts";
import { selfRoot } from "../../lib/core/self-root.ts";

/** The toolbox root every step operates on (the orchestrator passes it
 * through DEVENV_TOOLBOX_ROOT; default matches the orchestrator's own). */
export function toolbox(): string {
  return process.env.DEVENV_TOOLBOX_ROOT || "/workspaces/devenv";
}

/** The checkout this code runs from: the directory that holds the guard engine and its tier snapshot.
 * Derived from the module's own location, never from DEVENV_TOOLBOX_ROOT or a hardcoded default, so
 * a hand-run step or the doctor from any checkout names that checkout's engine, never a missing one. */
export function guardRoot(): string {
  return selfRoot(fileURLToPath(import.meta.url));
}

/** The step's view of HOME (tests drive it via the env; the orchestrator and
 * the bootstrap always provide it). A missing HOME is an error, never a cue to
 * fall back to a real home directory: a step run without HOME would otherwise
 * write shared files such as ~/.devenvrc into the wrong place. */
export function home(): string {
  const h = process.env["HOME"];
  if (h === undefined || h === "") {
    throw new Error("HOME-is-unset: provision step refuses real-home fallback");
  }
  return h;
}

/** Run a shell snippet (string-interpolation free — callers pass scripts
 * with already-resolved absolute paths, mirroring the bash functions' local
 * variables). Returns stdout; non-zero exits throw. */
export function sh(script: string): string {
  return execFileSync("bash", ["-c", script], {
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"],
  });
}

/** sh() variant tolerating failure: returns "" instead of throwing. */
export function shOk(script: string): string {
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  return r.status === 0 ? (r.stdout ?? "") : "";
}

/** True when COMMAND resolves on PATH (bash `command -v`). */
export function have(cmd: string): boolean {
  return spawnSync("bash", ["-c", `command -v '${cmd}' >/dev/null 2>&1`]).status === 0;
}

/** Run ARGS with live output (sudo apt, piped installs). Non-zero throws. */
export function run(cmd: string, args: string[]): void {
  execFileSync(cmd, args, {
    stdio: "inherit",
    env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" },
  });
}

/** The .setup seed files directory. */
export function setupDir(): string {
  return join(toolbox(), ".setup");
}

/** Read a seed file, trimmed; "" when absent. */
export function seed(name: string): string {
  const p = join(setupDir(), name);
  try {
    return readFileSync(p, "utf8").trim();
  } catch {
    return "";
  }
}

/** Read a config value via the shared INI reader (last occurrence wins). */
export function configGet(section: string, key: string): string {
  return configGetRaw(join(toolbox(), "devenv.config"), section, key) ?? "";
}
