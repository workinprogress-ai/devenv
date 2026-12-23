#!/usr/bin/env node
// temp-sweep.ts — remove stale entries from /tmp and /var/tmp. Not a setup step: container-start.sh runs it.
//
//   temp-sweep.ts boot [--dry-run]   container start: what is older than this start
//   temp-sweep.ts idle [--dry-run]   hourly: what was not written or changed for 6 hours
//
// --dry-run lists every entry with its verdict and removes nothing. What is kept, and why, is decided in
// tools/lib/domain/temp-sweep.ts. DEVENV_TEMP_SWEEP_DIRS (colon-separated) replaces the two directories in tests.
import { EXIT_MISUSE } from "../../lib/core/exit-codes.ts";
import { SWEEP_DIRS, readUse, sweepDir } from "../../lib/domain/temp-sweep.ts";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const [mode, ...rest] = args.filter((a) => a !== "--dry-run");
if ((mode !== "boot" && mode !== "idle") || rest.length > 0) {
  console.error("temp-sweep: expected 'boot' or 'idle', and optionally --dry-run");
  process.exit(EXIT_MISUSE);
}

const uid = process.getuid?.();
const use = readUse();
if (uid === undefined || use === null) {
  console.error("temp-sweep: the running processes cannot be read, so nothing was removed");
  process.exit(0);
}

const size = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const dirs = (process.env["DEVENV_TEMP_SWEEP_DIRS"] ?? "").split(":").filter((d) => d !== "");
for (const dir of dirs.length > 0 ? dirs : SWEEP_DIRS) {
  const entries = sweepDir(dir, uid, { mode, nowMs: Date.now(), ...use }, dryRun, () => readUse());
  if (dryRun) for (const e of entries) console.log(`${e.remove ? "remove" : "keep  "}  ${size(e.bytes).padStart(10)}  ${e.path}  (${e.reason})`);
  for (const e of entries) if (e.error !== undefined) console.error(`temp-sweep: could not remove ${e.path}: ${e.error}`);
  const gone = entries.filter((e) => e.remove && e.error === undefined);
  if (gone.length > 0 || dryRun) {
    console.log(`temp-sweep: ${dryRun ? "would remove" : "removed"} ${gone.length} of ${entries.length} entries from ${dir} (${size(gone.reduce((n, e) => n + e.bytes, 0))})`);
  }
}
