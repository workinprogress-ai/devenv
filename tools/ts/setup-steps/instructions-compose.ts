#!/usr/bin/env node
// instructions-compose.ts — provision step: compose the always-loaded instructions from the
// invariants file and the rule layers (provided, fork, custom) into the gitignored
// copilot/.generated/copilot-instructions.md, the one file both hosts load.
//
// Written only when the bytes changed, through a temporary file and a rename; the last good
// composed file is never deleted. A composition error stops the step and names the overlay file
// and heading at fault; the hosts keep the previous composed text. A rule edit is live only after
// this step reruns: `setup instructions-compose`.
//
// Idempotent: a composed file that already matches is not rewritten.

import { toolbox } from "./lib.ts";
import { COMPOSED_FILE, writeComposedInstructions } from "../../lib/core/instruction-layers.ts";

try {
  const result = writeComposedInstructions(toolbox());
  console.log(`instructions-compose: ${result.written ? "wrote" : "unchanged"} ${COMPOSED_FILE}`);
} catch (err) {
  console.error(`instructions-compose: ${(err as Error).message}`);
  process.exit(1);
}
