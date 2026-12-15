// guard-lock-set.ts — the one definition of what the toolbox lock covers. The lock tool, the writers that
// unlock around their work, the drift check and the guard's prohibited paths all read this list, so a
// tree is added or left out in one place.
//
// The lock applies to the running toolbox instance only. A clone under repos/ is where changes are made;
// resolveLockRoot refuses one, and every caller is expected to resolve its root through it.
import { basename, dirname, join, resolve } from "node:path";

/** The two machine-managed imports. Each is its own git checkout with its own HEAD. */
export const IMPORT_DIRS: readonly string[] = ["knowledge", "engineering"];

/** Trees under copilot/ that are locked: the skills, and the two imports. */
export const COPILOT_LOCKED_DIRS: readonly string[] = ["skills", ...IMPORT_DIRS];

/** Subdirectories of tools/ that stay writable: the machine-managed cache, the user's own tools and installed packages. */
export const TOOLS_UNLOCKED_DIRS: readonly string[] = ["cache", "custom", "node_modules"];

/** What the set needs from the file system, so the set is resolved without a real tree in tests. */
export interface LockSetFs {
  /** Names of the real subdirectories of a directory (a symbolic link to a directory is not one); empty when it does not exist. */
  listDirs(dir: string): string[];
  /** True when the path exists. */
  exists(path: string): boolean;
}

/** Absolute roots of every locked tree that exists under a toolbox root, sorted: the code subdirectories of tools/ and the locked copilot trees. */
export function lockSet(root: string, fs: LockSetFs): string[] {
  const tools = fs
    .listDirs(join(root, "tools"))
    .filter((name) => !name.startsWith(".") && !TOOLS_UNLOCKED_DIRS.includes(name))
    .map((name) => join(root, "tools", name));
  const copilot = COPILOT_LOCKED_DIRS.map((name) => join(root, "copilot", name)).filter((path) => fs.exists(path));
  return [...tools, ...copilot].sort();
}

/** What resolving a root needs from the file system. */
export interface LockRootFs {
  /** True when the path exists. */
  exists(path: string): boolean;
  /** The real path (symbolic links resolved); the input when it cannot be resolved. */
  realpath(path: string): string;
}

/** The root a lock operation may act on, or why it may not. */
export type LockRoot = { ok: true; root: string } | { ok: false; reason: string };

/**
 * Accept a candidate toolbox root, or refuse a clone. A clone is a directory whose parent is named repos and whose
 * grandparent holds a .devcontainer directory, so a toolbox that happens to live under some other directory named
 * repos is accepted. The candidate is made absolute and its links resolved first.
 */
export function resolveLockRoot(candidate: string, fs: LockRootFs): LockRoot {
  if (candidate === "") return { ok: false, reason: "no toolbox root was given" };
  const root = fs.realpath(resolve(candidate));
  const parent = dirname(root);
  if (basename(parent) === "repos" && fs.exists(join(dirname(parent), ".devcontainer"))) {
    return { ok: false, reason: `${root} is a clone under repos/, not the toolbox instance; the lock never applies to a clone` };
  }
  return { ok: true, root };
}

/**
 * The root a lock operation uses: DEVENV_TOOLBOX_ROOT when set, otherwise the caller's usual toolbox root, then
 * resolveLockRoot. Callers use this so none reimplements the resolution.
 */
export function resolveToolboxLockRoot(env: Readonly<Record<string, string | undefined>>, fallback: string, fs: LockRootFs): LockRoot {
  const declared = env["DEVENV_TOOLBOX_ROOT"];
  return resolveLockRoot(declared !== undefined && declared !== "" ? declared : fallback, fs);
}
