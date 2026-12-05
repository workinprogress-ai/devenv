#!/usr/bin/env node
// claude-guard.ts — provision step: install the command guard as a Claude Code PreToolUse hook
// in ~/.claude/settings.json, or take it out again, depending on one machine-local flag.
//
// Inert by default. The step converges to the enable flag
// (${XDG_CONFIG_HOME:-~/.config}/devenv/guard-enabled):
//   flag present  install — after the script passes its offline canary and the tier snapshot is
//                 fresh, merge the guard's tagged hook entry (and attribution suppression)
//   flag absent   remove only the guard's own entries; a lost home lands back here, in the safe state
// Order when installing: verify, canary, then write; a failure stops the step before the file is
// touched. A settings file that is not a JSON object is never rewritten.
//
// Idempotent: a converged file is not rewritten.

import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync, mkdirSync, statSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { toolbox, home } from "./lib.ts";
import { DescriptorReaderError } from "../../lib/domain/command-descriptors.ts";
import { DESCRIPTOR_OUTPUTS, syncOutput } from "../../lib/domain/descriptor-outputs.ts";
import {
  SettingsError,
  enableFlagPath,
  hookCommand,
  installGuard,
  parseSettings,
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

const root = toolbox();
const file = settingsPath(home());
const flag = enableFlagPath(process.env, home());
const enabled = existsSync(flag);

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
    if (!existsSync(engine)) fail(`refusing to install: ${engine} does not exist`);
    const output = DESCRIPTOR_OUTPUTS.find((o) => o.id === "tier-snapshot");
    if (output === undefined) fail("the tier-snapshot output is not registered");
    if (syncOutput(output, false).drift.length > 0) {
      fail(`refusing to install over a missing or stale tier snapshot; run: ${REGENERATE}`);
    }
    const canary = runOfflineCanary(engine, "claude", hookCommand(root));
    if (!canary.ok) fail(`refusing to install: the guard script failed its canary:\n  - ${canary.problems.join("\n  - ")}`);
    result = installGuard(current, hookCommand(root));
  } else {
    result = removeGuard(current);
  }
} catch (e) {
  if (e instanceof SettingsError || e instanceof DescriptorReaderError) fail(e.message);
  throw e;
}

if (!result.changed) {
  console.log(`claude-guard: ${enabled ? "installed, unchanged" : "inert (no enable flag), nothing to remove"}`);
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
console.log(enabled ? `claude-guard: installed the guard hook in ${file}` : `claude-guard: inert (no enable flag): removed the guard's entries from ${file}`);
