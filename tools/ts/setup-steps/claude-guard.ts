#!/usr/bin/env node
// claude-guard.ts — provision step: install the command guard as a Claude Code PreToolUse hook
// in ~/.claude/settings.json, or take it out again, depending on one machine-local opt-out file.
//
// On by default. The step converges to the opt-out file
// (${XDG_CONFIG_HOME:-~/.config}/devenv/guard-disabled); the legacy guard-enabled file is ignored:
//   no opt-out    install — after the script passes its offline canary and the tier snapshot is
//                 fresh, merge the guard's tagged hook entry (and attribution suppression); a
//                 rebuilt container or lost home lands here, so the guard comes back by itself
//   opt-out       remove only the guard's own entries
// Order when installing: verify, canary, then write; a failure stops the step before the file is
// touched. A settings file that is not a JSON object is never rewritten.
//
// The same hook is also written into Claude Code's managed settings (/etc/claude-code/managed-settings.json,
// through passwordless sudo), because a project's or the user's `disableAllHooks` cannot switch off a managed
// hook. A failed managed write warns loudly and leaves the user-level hook in place.
//
// Idempotent: a converged file is not rewritten.

import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, statSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { guardRoot, toolbox, home } from "./lib.ts";
import { DescriptorReaderError } from "../../lib/domain/command-descriptors.ts";
import { DESCRIPTOR_OUTPUTS, syncOutput } from "../../lib/domain/descriptor-outputs.ts";
import {
  SettingsError,
  optOutPath,
  hookCommand,
  installGuard,
  managedSettingsPath,
  parseSettings,
  guardCommands,
  removeGuard,
  settingsPath,
  settingsText,
} from "../../lib/domain/claude-guard.ts";
import { runOfflineCanary } from "../../lib/domain/guard-canary.ts";

process.env["DEVENV_ROOT"] ??= toolbox();

const REGENERATE = ["node", "tools/internal/devenv-generate-descriptor-outputs.ts", "--write"].join(" ");

function fail(message: string): never {
  console.error(`claude-guard: ${message}`);
  process.exit(1);
}

/** A failed install gate: say loudly that the guard is not being installed, what state that leaves, and the repair. */
function gateFail(message: string): never {
  const left = guardCommands(current).length > 0 ? "The hook already installed was left in place." : "Agents run with NO command guard until it is installed.";
  console.error(`claude-guard: WARNING: the command guard is NOT being installed: ${message}\nclaude-guard: ${left} Fix the cause above, then run: setup claude-guard (devenv-guard-doctor reports the state).`);
  process.exit(1);
}

const root = guardRoot();
const file = settingsPath(home());
const optOut = optOutPath(process.env, home());
const enabled = !existsSync(optOut);

let current: Record<string, unknown>;
try {
  current = parseSettings(existsSync(file) ? readFileSync(file, "utf8") : null);
} catch (e) {
  if (e instanceof SettingsError) fail(e.message);
  throw e;
}

let result: { settings: Record<string, unknown>; changed: boolean };
try {
  if (enabled) {
    const engine = join(root, "tools", "guard", "engine.ts");
    if (!existsSync(engine)) gateFail(`${engine} does not exist`);
    const output = DESCRIPTOR_OUTPUTS.find((o) => o.id === "tier-snapshot");
    if (output === undefined) gateFail("the tier-snapshot output is not registered");
    if (syncOutput(output, false).drift.length > 0) {
      gateFail(`refusing to install over a missing or stale tier snapshot; run: ${REGENERATE}`);
    }
    const canary = runOfflineCanary(engine, "claude", hookCommand(root));
    if (!canary.ok) gateFail(`the guard script failed its canary:\n  - ${canary.problems.join("\n  - ")}`);
    result = installGuard(current, hookCommand(root));
  } else {
    result = removeGuard(current);
  }
} catch (e) {
  if (e instanceof SettingsError || e instanceof DescriptorReaderError) fail(e.message);
  throw e;
}

// Write beside the file and rename; a settings file that is a link is written through, never replaced.
function writeUserFile(): void {
  const target = existsSync(file) ? realpathSync(file) : file;
  mkdirSync(dirname(target), { recursive: true });
  const part = `${target}.${process.pid}.part`;
  // An existing file keeps its permission bits (a settings file is often 0600); a new one is written as usual.
  const mode = existsSync(target) ? statSync(target).mode & 0o7777 : undefined;
  writeFileSync(part, settingsText(result.settings), mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(part, mode);
  renameSync(part, target);
}

if (!result.changed) {
  console.log(`claude-guard: ${enabled ? "installed, unchanged" : `off (opt-out file ${optOut} present), nothing to remove`}`);
} else {
  writeUserFile();
  console.log(enabled ? `claude-guard: installed the guard hook in ${file}` : `claude-guard: off (opt-out file ${optOut} present): removed the guard's entries from ${file}`);
}

// The managed settings file is the second copy of the hook: it is the one a project's or the user's
// `disableAllHooks` cannot switch off. It is root-owned, so a write goes through passwordless sudo. A
// failure here leaves the user-level hook in place, says so loudly, and does not fail the step: the doctor
// reports the missing layer until it is repaired.
function writeManaged(target: string, text: string): string | null {
  const scratch = mkdtempSync(join(tmpdir(), "claude-guard-managed-"));
  const part = join(scratch, "managed-settings.json");
  try {
    writeFileSync(part, text);
    const direct = spawnSync("install", ["-D", "-m", "644", part, target], { encoding: "utf8" });
    if (direct.status === 0) return null;
    const viaSudo = spawnSync("sudo", ["-n", "install", "-D", "-m", "644", part, target], { encoding: "utf8" });
    return viaSudo.status === 0 ? null : `${(viaSudo.stderr || direct.stderr || "install failed").trim()}`;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const managed = managedSettingsPath(process.env);
let managedCurrent: Record<string, unknown>;
try {
  managedCurrent = parseSettings(existsSync(managed) ? readFileSync(managed, "utf8") : null);
} catch (e) {
  if (e instanceof SettingsError) fail(`${managed}: ${e.message}`);
  throw e;
}
const managedResult = enabled ? installGuard(managedCurrent, hookCommand(root), { attribution: false }) : removeGuard(managedCurrent, { attribution: false });
if (!managedResult.changed) {
  console.log(`claude-guard: managed settings ${enabled ? "hold the hook, unchanged" : "hold no guard entry"} (${managed})`);
} else {
  const problem = writeManaged(managed, settingsText(managedResult.settings));
  if (problem === null) {
    console.log(enabled ? `claude-guard: installed the guard hook in the managed settings ${managed}` : `claude-guard: removed the guard's entries from the managed settings ${managed}`);
  } else {
    console.error(`claude-guard: WARNING: could not write the managed settings ${managed}: ${problem}\nclaude-guard: a project's disableAllHooks can switch the user-level hook off until it is written. Needs passwordless sudo; devenv-guard-doctor reports the state.`);
  }
}
