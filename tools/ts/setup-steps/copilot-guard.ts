#!/usr/bin/env node
// copilot-guard.ts — provision step: install the command guard as a Copilot CLI preToolUse hook
// (its own file, ${COPILOT_HOME:-~/.copilot}/hooks/devenv-guard.json), or take it out again,
// depending on the same machine-local flag the Claude lane follows.
//
// Inert by default. The step converges to the enable flag
// (${XDG_CONFIG_HOME:-~/.config}/devenv/guard-enabled):
//   flag present  install — after the script passes its offline canary in the Copilot dialect and
//                 the tier snapshot is fresh, write the guard's file
//   flag absent   remove the guard's file; a lost home lands back here, in the safe state
// Order when installing: verify, canary, then write; a failure stops the step before anything is
// written. A file at the guard's path that the guard did not write is never overwritten or removed.
// The Copilot CLI reads its hooks only at start, so a running session needs a restart to see a change.
//
// Idempotent: a converged file is not rewritten.

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { toolbox, home } from "./lib.ts";
import { DescriptorReaderError } from "../../lib/domain/command-descriptors.ts";
import { DESCRIPTOR_OUTPUTS, syncOutput } from "../../lib/domain/descriptor-outputs.ts";
import { enableFlagPath, hookCommand } from "../../lib/domain/claude-guard.ts";
import { copilotHome, hookFilePath, hookFileText, isConverged, ownershipOf } from "../../lib/domain/copilot-guard.ts";
import { runOfflineCanary } from "../../lib/domain/guard-canary.ts";

process.env["DEVENV_ROOT"] ??= toolbox();

const REGENERATE = ["node", "tools/internal/devenv-generate-descriptor-outputs.ts", "--write"].join(" ");

function fail(message: string): never {
  console.error(`copilot-guard: ${message}`);
  process.exit(1);
}

const root = toolbox();
const file = hookFilePath(copilotHome(process.env, home()));
const flag = enableFlagPath(process.env, home());
const enabled = existsSync(flag);
const text = existsSync(file) ? readFileSync(file, "utf8") : null;
const owned = ownershipOf(text);

if (owned.state === "foreign") fail(`${file} exists and is not the guard's file (${owned.why}); left untouched`);

if (!enabled) {
  if (owned.state === "absent") {
    console.log("copilot-guard: inert (no enable flag), nothing to remove");
    process.exit(0);
  }
  rmSync(file);
  console.log(`copilot-guard: inert (no enable flag): removed ${file}`);
  process.exit(0);
}

const engine = join(root, "tools", "guard", "engine.ts");
if (!existsSync(engine)) fail(`refusing to install: ${engine} does not exist`);
const output = DESCRIPTOR_OUTPUTS.find((o) => o.id === "tier-snapshot");
if (output === undefined) fail("the tier-snapshot output is not registered");
let drift: unknown[];
try {
  drift = syncOutput(output, false).drift;
} catch (e) {
  if (e instanceof DescriptorReaderError) fail(e.message);
  throw e;
}
if (drift.length > 0) fail(`refusing to install over a missing or stale tier snapshot; run: ${REGENERATE}`);
const command = hookCommand(root);
const canary = runOfflineCanary(engine, "copilot", command);
if (!canary.ok) fail(`refusing to install: the guard script failed its canary in the Copilot dialect:\n  - ${canary.problems.join("\n  - ")}`);

if (isConverged(text, command)) {
  console.log("copilot-guard: installed, unchanged");
  process.exit(0);
}

// Write beside the file and rename; a hooks directory or file that is a link is written through.
const target = existsSync(file) ? realpathSync(file) : file;
mkdirSync(dirname(target), { recursive: true });
const part = `${target}.${process.pid}.part`;
writeFileSync(part, hookFileText(command));
renameSync(part, target);
console.log(`copilot-guard: installed the guard hook in ${file} (restart a running Copilot CLI to load it)`);
