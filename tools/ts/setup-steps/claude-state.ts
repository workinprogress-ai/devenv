#!/usr/bin/env node
// claude-state.ts — provision step: keep Claude Code's sessions and history under .runtime/claude, which lives on
// the workspace volume and so survives a container rebuild, and link ~/.claude/{projects,file-history,plans} to it.
//
// Idempotent: a converged link is left alone; session data already sitting in a real ~/.claude folder is merged
// into the persistent copy first and never overwrites what is there.

import { toolbox, home } from "./lib.ts";
import { persistClaudeState } from "../../lib/domain/claude-state.ts";

const result = persistClaudeState(toolbox(), home());
for (const sub of result.linked) console.log(`claude-state: linked ~/.claude/${sub}`);
if (result.migrated.length > 0) console.log(`claude-state: moved ${result.migrated.length} existing entries into .runtime/claude`);
for (const warning of result.warnings) console.error(`WARN: ${warning}`);

console.log("claude-state: ok");
