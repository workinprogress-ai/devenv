#!/usr/bin/env node
// guard-open.ts — install step, first of the setup run: make the toolbox's locked set writable for the run.
//
// File modes live on the bind-mounted checkout, so they outlive a container: a rebuilt container's first
// bootstrap meets the set exactly as the previous container left it, read-only. Opening it here lets every step
// write as it does on a first create; the `guard-lock` step, last in the run, locks it again. It skips itself
// for a clone under repos/, the same as the lock. The root-level runtime directories are created here too, so they
// exist whatever closes the root next. Command stand-ins outlive a container too, while the programs behind them do not:
// one left for a missing program goes, or an installer that looks for the program would find it and do nothing.
import { toolbox } from "./lib.ts";
import { realSetFs, unlockTrees } from "../../lib/domain/guard-lock.ts";
import { resolveToolboxLockRoot } from "../../lib/domain/guard-lock-set.ts";
import { pruneStandIns } from "../../lib/domain/guard-stand-ins.ts";
import { ensureRuntimeDirs } from "../../lib/domain/runtime-layout.ts";

const resolved = resolveToolboxLockRoot(process.env, toolbox(), realSetFs);
if (!resolved.ok) {
  console.log(`guard-open: skipped — ${resolved.reason}`);
  process.exit(0);
}
const tally = unlockTrees(resolved.root);
if (tally.failed.length > 0) {
  console.error(`guard-open: could not open every path:\n${tally.failed.map((f) => `  ${f}`).join("\n")}`);
  process.exit(1);
}
const created = ensureRuntimeDirs(resolved.root);
if (created.length > 0) console.log(`guard-open: created ${created.join(", ")}`);
const pruned = pruneStandIns(resolved.root);
if (pruned.length > 0) console.log(`guard-open: removed the stand-ins of missing programs: ${pruned.join(", ")}`);
console.log("guard-open: toolbox trees writable for the setup run");
