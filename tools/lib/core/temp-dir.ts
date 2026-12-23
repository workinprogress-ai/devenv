// temp-dir.ts — temporary directories that never outlive the tool that made them.
//
// process.exit skips finally blocks, so a removal written after the work is not enough; scopedTempDir also removes its
// directory when the process exits. A signal kill runs nothing: what it leaves is on disk, for the stale temp sweep.
import { accessSync, chmodSync, constants, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Where large temporary data goes: TMPDIR when the caller set it, otherwise /var/tmp, which is on disk. /tmp is held in
 * memory in the dev container, so downloads, archives and generated trees do not belong there.
 */
export function diskTempBase(env: NodeJS.ProcessEnv = process.env): string {
  const declared = env["TMPDIR"] ?? "";
  if (declared !== "") return declared;
  try {
    accessSync("/var/tmp", constants.W_OK);
    return "/var/tmp";
  } catch {
    return tmpdir();
  }
}

/** Remove a tree, read-only directories included (a directory without its write bit refuses the removal of its entries). */
export function removeTree(path: string): void {
  openDirectories(path);
  rmSync(path, { recursive: true, force: true });
}

/** Give the owner full access to every directory of a tree; symbolic links are not followed. */
function openDirectories(path: string): void {
  try {
    const st = lstatSync(path);
    if (!st.isDirectory()) return;
    if ((st.mode & 0o700) !== 0o700) chmodSync(path, (st.mode & 0o7777) | 0o700);
    for (const entry of readdirSync(path, { withFileTypes: true })) if (entry.isDirectory()) openDirectories(join(path, entry.name));
  } catch {
    // Gone, or not ours: the removal that follows reports what matters.
  }
}

const live = new Set<string>();

function removeLive(): void {
  for (const dir of live) {
    live.delete(dir);
    try {
      removeTree(dir);
    } catch {
      // The process is ending; a leftover is picked up by the stale temp sweep.
    }
  }
}

// For directories holding a secret. A handler replaces the default kill and cannot run while the script is inside
// spawnSync, so ask for it only where the script ends by itself once the child it waits for is gone.
const SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGHUP"];

function onSignal(signal: NodeJS.Signals): void {
  removeLive();
  stopListening();
  // The default action still applies, unless the tool handles the signal itself.
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

function stopListening(): void {
  process.removeListener("exit", removeLive);
  for (const signal of SIGNALS) process.removeListener(signal, onSignal);
}

/** A new temporary directory, removed by cleanup() or, failing that, when the process exits (or, with signals, is interrupted). */
export function scopedTempDir(prefix: string, base: string = diskTempBase(), options: { signals?: boolean } = {}): { path: string; cleanup: () => void } {
  const path = mkdtempSync(join(base, prefix));
  if (live.size === 0) process.on("exit", removeLive);
  if (options.signals === true) for (const signal of SIGNALS) if (!process.listeners(signal).includes(onSignal)) process.on(signal, onSignal);
  live.add(path);
  return {
    path,
    cleanup: () => {
      if (!live.delete(path)) return;
      if (live.size === 0) stopListening();
      removeTree(path);
    },
  };
}
