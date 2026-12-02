#!/usr/bin/env node
// guard-snapshot.ts — provision step: write the command guard's tier snapshot
// (tools/guard/tiers.json) from the descriptor layers.
//
// The snapshot is a local output: gitignored, never committed, and built on each
// machine so it always matches the descriptor files that machine has. It is written only
// when it is missing or stale, so a re-run leaves a current file untouched. A descriptor
// layer that cannot be read stops the step with its own message; without a snapshot the
// guard refuses every command and tells the user to run this generator.
//
// Idempotent: a snapshot that already matches is not rewritten.

import { toolbox } from "./lib.ts";
import { DescriptorReaderError } from "../../lib/domain/command-descriptors.ts";
import { DESCRIPTOR_OUTPUTS, syncOutput } from "../../lib/domain/descriptor-outputs.ts";

// The manifest layer reads the cloned repos under the workspace root; a bootstrap shell may not
// have exported it yet, and the toolbox is that same root.
process.env["DEVENV_ROOT"] ??= toolbox();

const output = DESCRIPTOR_OUTPUTS.find((o) => o.id === "tier-snapshot");
if (output === undefined) {
  console.error("guard-snapshot: the tier-snapshot output is not registered");
  process.exit(1);
}

try {
  const result = syncOutput(output, true);
  console.log(`guard-snapshot: ${result.written ? "wrote" : "unchanged"} ${output.relPath}`);
} catch (err) {
  const reason = err instanceof DescriptorReaderError ? "a descriptor layer cannot be read" : "could not write the snapshot";
  console.error(`guard-snapshot: ${reason} — ${(err as Error).message}`);
  process.exit(1);
}
