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
// Idempotent: a converged file is not rewritten.

import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync, mkdirSync, statSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { guardRoot, toolbox, home } from "./lib.ts";
import { DescriptorReaderError } from "../../lib/domain/command-descriptors.ts";
import { DESCRIPTOR_OUTPUTS, syncOutput } from "../../lib/domain/descriptor-outputs.ts";
import {
  SettingsError,
  optOutPath,
  hookCommand,
  installGuard,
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

if (!result.changed) {
  console.log(`claude-guard: ${enabled ? "installed, unchanged" : `off (opt-out file ${optOut} present), nothing to remove`}`);
  process.exit(0);
}

// Write beside the file and rename; a settings file that is a link is written through, never replaced.
const target = existsSync(file) ? realpathSync(file) : file;
mkdirSync(dirname(target), { recursive: true });
const part = `${target}.${process.pid}.part`;
// An existing file keeps its permission bits (a settings file is often 0600); a new one is written as usual.
const mode = existsSync(target) ? statSync(target).mode & 0o7777 : undefined;
writeFileSync(part, settingsText(result.settings), mode === undefined ? undefined : { mode });
if (mode !== undefined) chmodSync(part, mode);
renameSync(part, target);
console.log(enabled ? `claude-guard: installed the guard hook in ${file}` : `claude-guard: off (opt-out file ${optOut} present): removed the guard's entries from ${file}`);
