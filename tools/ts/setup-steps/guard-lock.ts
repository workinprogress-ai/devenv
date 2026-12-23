#!/usr/bin/env node
// guard-lock.ts — provision step: make the toolbox's code and rule trees read-only (see guard-lock-set.ts for
// the set). It is ordered last in `setup --all`, so no other step meets a locked tree.
//
// Three modes, one module:
//   (no argument)  converge to locked, unless the user opened the set with `devenv-guard-lock unlock`
//   clear          container start, before any writer: remove a writer lock left by the previous run
//   final          container start, last: drop the user's unlock marker and lock the set
//   report         container start, after final: one warning line when the set drifted; never fails
//
// The lock applies to the toolbox instance only; the step skips itself, successfully, when the root is a
// clone under repos/. Idempotent: a locked set is left as it is.
import { toolbox } from "./lib.ts";
import { EXIT_MISUSE } from "../../lib/core/exit-codes.ts";
import { STARTUP_WAIT_MS, clearStaleLock, finalLock, lockUnlessUserUnlocked, realLockIo, realSetFs, LockBusyError, withUnlockedSync, writeToolboxSync } from "../../lib/domain/guard-lock.ts";
import { resolveToolboxLockRoot } from "../../lib/domain/guard-lock-set.ts";
import { checkDrift, driftSummary } from "../../lib/domain/guard-drift.ts";
import { ensureRuntimeDirs, ensureStateParent, missingRuntimeDirs } from "../../lib/domain/runtime-layout.ts";

const mode = process.argv[2] ?? "converge";
if (!["converge", "clear", "final", "report"].includes(mode)) {
  console.error(`guard-lock: unknown mode '${mode}' (expected clear, final or report, or no argument)`);
  process.exit(EXIT_MISUSE);
}

const resolved = resolveToolboxLockRoot(process.env, toolbox(), realSetFs);
if (!resolved.ok) {
  console.log(`guard-lock: skipped — ${resolved.reason}`);
  process.exit(0);
}
const root = resolved.root;

try {
  if (mode === "clear") {
    clearStaleLock(root);
    process.exit(0);
  }
  if (mode === "report") {
    // One line at container start, and only when there is something to say; never a failure.
    const line = driftSummary(checkDrift(root));
    if (line !== "") console.error(`guard-lock: ${line}`);
    process.exit(0);
  }
  // A locked root refuses new entries, so a runtime directory that is missing now could not be created later.
  if (missingRuntimeDirs(root).length > 0) {
    try {
      ensureStateParent(root);
      // At container start a running writer is waited for no longer than the final lock below waits.
      if (mode === "final") withUnlockedSync(root, () => ensureRuntimeDirs(root), { boundMs: STARTUP_WAIT_MS });
      else writeToolboxSync(resolved, undefined, () => ensureRuntimeDirs(root));
    } catch (err) {
      console.error(`guard-lock: could not create the missing runtime directories: ${(err as Error).message}`);
    }
  }
  const result = mode === "final" ? await finalLock(root, realLockIo(), STARTUP_WAIT_MS) : await lockUnlessUserUnlocked(root, realLockIo());
  const { locked, tally } = result;
  const message = "message" in result ? result.message : undefined;
  if (tally.foreign.length > 0) console.error(`guard-lock: ${tally.foreign.length} entries are owned by another user and were left as they are (first: ${tally.foreign[0]})`);
  if (tally.failed.length > 0) {
    console.error(`guard-lock: the lock is incomplete:\n${tally.failed.map((f) => `  ${f}`).join("\n")}`);
    process.exit(1);
  }
  console.log(locked ? "guard-lock: toolbox trees locked" : `guard-lock: ${message ?? "left open: the user unlocked the set"}`);
} catch (err) {
  console.error(`guard-lock: ${err instanceof LockBusyError ? err.message : (err as Error).message}`);
  process.exit(1);
}
