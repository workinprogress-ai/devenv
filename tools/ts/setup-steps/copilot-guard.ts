#!/usr/bin/env node
// copilot-guard.ts — provision step: install the command guard as a Copilot CLI preToolUse hook
// (its own file, ${COPILOT_HOME:-~/.copilot}/hooks/devenv-guard.json), or take it out again,
// depending on the same machine-local opt-out file the Claude lane follows.
//
// On by default. The step converges to the opt-out file
// (${XDG_CONFIG_HOME:-~/.config}/devenv/guard-disabled); the legacy guard-enabled file is ignored:
//   no opt-out    install — after the script passes its offline canary in the Copilot dialect and
//                 the tier snapshot is fresh, write the guard's file; a rebuilt container or lost
//                 home lands here, so the guard comes back by itself
//   opt-out       remove the guard's file
// Order when installing: verify, canary, then write; a failure stops the step before anything is
// written. A file at the guard's path that the guard did not write is never overwritten or removed.
// The Copilot CLI reads its hooks only at start, so a running session needs a restart to see a change.
//
// Idempotent: a converged file is not rewritten.

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { guardRoot, toolbox, home } from "./lib.ts";
import { DescriptorReaderError } from "../../lib/domain/command-descriptors.ts";
import { DESCRIPTOR_OUTPUTS, syncOutput } from "../../lib/domain/descriptor-outputs.ts";
import { hookCommand, optOutPath } from "../../lib/domain/claude-guard.ts";
import { copilotHome, hookFilePath, hookFileText, isConverged, ownershipOf } from "../../lib/domain/copilot-guard.ts";
import { runOfflineCanary } from "../../lib/domain/guard-canary.ts";

process.env["DEVENV_ROOT"] ??= toolbox();

const REGENERATE = ["node", "tools/internal/devenv-generate-descriptor-outputs.ts", "--write"].join(" ");

function fail(message: string): never {
  console.error(`copilot-guard: ${message}`);
  process.exit(1);
}

/** A failed install gate: say loudly that the guard is not being installed, what state that leaves, and the repair. */
function gateFail(message: string): never {
  const left = owned.state === "ours" ? "The hook file already installed was left in place." : "Agents run with NO command guard until it is installed.";
  console.error(`copilot-guard: WARNING: the command guard is NOT being installed: ${message}\ncopilot-guard: ${left} Fix the cause above, then run: setup copilot-guard (devenv-guard-doctor reports the state).`);
  process.exit(1);
}

const root = guardRoot();
const file = hookFilePath(copilotHome(process.env, home()));
const optOut = optOutPath(process.env, home());
const enabled = !existsSync(optOut);
const text = existsSync(file) ? readFileSync(file, "utf8") : null;
const owned = ownershipOf(text);

if (!enabled) {
  if (owned.state === "absent" || owned.state === "foreign") {
    console.log(`copilot-guard: off (opt-out file ${optOut} present), nothing of the guard's to remove`);
    process.exit(0);
  }
  rmSync(file);
  console.log(`copilot-guard: off (opt-out file ${optOut} present): removed ${file}`);
  process.exit(0);
}

if (owned.state === "foreign") fail(`${file} exists and is not the guard's file (${owned.why}); left untouched`);

const engine = join(root, "tools", "guard", "engine.ts");
if (!existsSync(engine)) gateFail(`${engine} does not exist`);
const output = DESCRIPTOR_OUTPUTS.find((o) => o.id === "tier-snapshot");
if (output === undefined) gateFail("the tier-snapshot output is not registered");
let drift: unknown[];
try {
  drift = syncOutput(output, false).drift;
} catch (e) {
  if (e instanceof DescriptorReaderError) fail(e.message);
  throw e;
}
if (drift.length > 0) gateFail(`refusing to install over a missing or stale tier snapshot; run: ${REGENERATE}`);
const command = hookCommand(root);
const canary = runOfflineCanary(engine, "copilot", command);
if (!canary.ok) gateFail(`the guard script failed its canary in the Copilot dialect:\n  - ${canary.problems.join("\n  - ")}`);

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
