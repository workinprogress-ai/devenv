#!/usr/bin/env node
// guard-stand-ins.ts — provision step: put a stand-in in front of each installed program that has a
// prohibited form (see tools/lib/domain/guard-stand-ins.ts and tools/guard/stand-in.sh).
//
// Runs after guard-snapshot, whose table names the programs, in setup and at container start. Without
// stand-ins every program runs as usual and the command guard still reads the text of each command.
//
// It skips itself for a clone under repos/, which is not the environment whose PATH holds the folder.
// Idempotent: a folder that is already right is left as it is.
import { toolbox } from "./lib.ts";
import { realSetFs, writeToolboxSync } from "../../lib/domain/guard-lock.ts";
import { resolveToolboxLockRoot } from "../../lib/domain/guard-lock-set.ts";
import { syncStandIns } from "../../lib/domain/guard-stand-ins.ts";
import { ensureStateParent } from "../../lib/domain/runtime-layout.ts";

const resolved = resolveToolboxLockRoot(process.env, toolbox(), realSetFs);
if (!resolved.ok) {
  console.log(`guard-stand-ins: skipped — ${resolved.reason}`);
  process.exit(0);
}
try {
  const { changed, names } = syncStandIns(resolved.root, process.env["PATH"] ?? "", (change) => {
    ensureStateParent(resolved.root);
    writeToolboxSync(resolved, undefined, change);
  });
  console.log(`guard-stand-ins: ${changed ? "wrote" : "unchanged"} ${names.length} stand-ins`);
} catch (err) {
  console.error(`guard-stand-ins: no stand-ins, every program runs unchecked by them — ${(err as Error).message}`);
  process.exit(1);
}
