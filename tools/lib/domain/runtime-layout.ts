// runtime-layout.ts — the writable side of the toolbox root, prepared while the toolbox is open: the root-level
// runtime directories, and the one-time move of the machine-local files that used to live under .devcontainer/.
// Setup runs this before the lock is taken; the lock tool itself creates and moves nothing.
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT_RUNTIME_DIRS } from "./guard-lock-set.ts";
import { userCustomDir } from "../core/user-custom.ts";

/** A file or directory that moved from a locked tree into .runtime/, as paths relative to the toolbox root. */
export interface LegacyMove {
  from: string;
  to: string;
}

/** The machine-local files that used to live under .devcontainer/ and now live under .runtime/. */
export function legacyMoves(root: string): LegacyMove[] {
  const custom = userCustomDir(root);
  const rel = (path: string): string => path.slice(root.length + 1);
  const hooks = ["user-custom-startup.sh", "user-custom-bootstrap.sh", "user-custom-scripts"];
  return [
    { from: join(".devcontainer", "install-extras", "config", "dns-mapping.cfg"), to: join(".runtime", "config", "dns-mapping.cfg") },
    ...hooks.map((name) => ({ from: join(".devcontainer", name), to: rel(join(custom, name)) })),
  ];
}

/** The root-level runtime directories that do not exist (never .git). */
export function missingRuntimeDirs(root: string): string[] {
  return ROOT_RUNTIME_DIRS.filter((name) => name !== ".git" && !existsSync(join(root, name)));
}

/** Create the root-level runtime directories that are missing (never .git); returns the ones it created. */
export function ensureRuntimeDirs(root: string): string[] {
  const missing = missingRuntimeDirs(root);
  for (const name of missing) mkdirSync(join(root, name), { recursive: true });
  return missing;
}

/**
 * Create .runtime/ when it is missing, even under a locked root. The writer lock keeps its state there, so no writer can
 * open the root to create it: the root directory alone is made writable for the one mkdir and gets its mode back.
 */
export function ensureStateParent(root: string): void {
  const dir = join(root, ".runtime");
  if (existsSync(dir)) return;
  const mode = statSync(root).mode & 0o7777;
  chmodSync(root, mode | 0o200);
  try {
    mkdirSync(dir, { recursive: true });
  } finally {
    chmodSync(root, mode);
  }
}

const present = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** What the migration did: the entries it moved and the reasons it left any in place. */
export interface MigrationResult {
  moved: LegacyMove[];
  warnings: string[];
}

/**
 * Move each legacy file to its new home when the old one exists and the new one does not. A destination that already
 * exists wins and the old file is left alone; a move that fails is reported, never thrown, so setup carries on.
 */
export function migrateLegacyFiles(root: string): MigrationResult {
  const result: MigrationResult = { moved: [], warnings: [] };
  for (const move of legacyMoves(root)) {
    const from = join(root, move.from);
    const to = join(root, move.to);
    if (!present(from)) continue;
    if (present(to)) {
      result.warnings.push(`${move.from} left in place: ${move.to} already exists and is the one in use`);
      continue;
    }
    try {
      mkdirSync(dirname(to), { recursive: true });
      try {
        renameSync(from, to);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
        cpSync(from, to, { recursive: true });
        rmSync(from, { recursive: true });
      }
      result.moved.push(move);
    } catch (e) {
      result.warnings.push(`${move.from} could not be moved to ${move.to}: ${(e as Error).message}`);
    }
  }
  return result;
}
