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

/** Directories directly under the toolbox root that are locked, whole. */
export const ROOT_LOCKED_DIRS: readonly string[] = [".devcontainer", ".husky", ".host", ".github", ".vscode", "docs"];

/**
 * Paths, relative to the toolbox root and written with "/", that stay writable inside a locked tree because a tool
 * regenerates them: husky rewrites .husky/_ on every `pnpm install` (its `prepare` script) and resolves the hook
 * scripts relative to that directory's parent, so it cannot live anywhere else. `.devcontainer/devcontainer-lock.json` is
 * rewritten in place by the Dev Containers tooling on the host when it resolves features, outside any session, so a
 * read-only file there would fail a rebuild. The command guard does not honour these exceptions: it refuses a session's
 * shell write to both, because the host tooling and husky do not go through the guard.
 */
export const LOCKED_TREE_EXCEPTIONS: readonly string[] = [".husky/_", ".devcontainer/devcontainer-lock.json"];

/**
 * Directories directly under the toolbox root that must stay writable once the root itself is locked: runtime state,
 * caches, user data and the git directory. Setup creates them while the toolbox is unlocked (the lock tool creates
 * nothing); the guard allows agent writes under them. Every root-level directory the repository ignores must be here.
 */
export const ROOT_RUNTIME_DIRS: readonly string[] = [
  ".cache",
  ".debug",
  ".git",
  ".installs",
  ".local-artifacts",
  ".local-memory",
  ".pnpm-store",
  ".prompts",
  ".runtime",
  ".setup",
  "mnt",
  "node_modules",
  "playground",
  "repos",
  "temp",
  "tmp",
  "write_file",
];

/** What the lock plan needs from the file system: the set's needs plus the names of a directory's regular files. */
export interface LockPlanFs extends LockSetFs {
  /** Names of the regular files in a directory (a symbolic link is not one); empty when it does not exist. */
  listFiles(dir: string): string[];
}

/** What the lock covers: recursive trees, paths excepted inside them, and shallow entries that are never walked. */
export interface LockPlan {
  /** Absolute roots locked recursively, sorted: everything lockSet() returns plus the locked root directories that exist. */
  trees: string[];
  /** Absolute paths inside a tree that stay writable. */
  exceptions: string[];
  /** Absolute paths locked on their own, without their children: the toolbox root directory, then its regular files, sorted. */
  shallow: string[];
}

/**
 * The structured lock set. Locking the root directory itself removes the ability to add, rename or delete root
 * entries; the directories under it keep their own permission bits, so the writable ones stay writable.
 */
export function lockPlan(root: string, fs: LockPlanFs): LockPlan {
  const rootTrees = ROOT_LOCKED_DIRS.map((name) => join(root, name)).filter((path) => fs.exists(path));
  const trees = [...lockSet(root, fs), ...rootTrees].sort();
  const exceptions = LOCKED_TREE_EXCEPTIONS.map((rel) => join(root, ...rel.split("/")));
  const files = fs
    .listFiles(root)
    .map((name) => join(root, name))
    .sort();
  return { trees, exceptions, shallow: [root, ...files] };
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
  if (enclosingToolboxRoot(root, fs) !== null) {
    return { ok: false, reason: `${root} is a clone under repos/, not the toolbox instance; the lock never applies to a clone` };
  }
  return { ok: true, root };
}

/**
 * The toolbox instance that holds a clone, or null when the path is not a clone. A clone is a directory whose parent is named
 * repos and whose grandparent holds a .devcontainer directory; the grandparent is the enclosing toolbox. The path must already be
 * absolute with its links resolved.
 */
export function enclosingToolboxRoot(path: string, fs: Pick<LockRootFs, "exists">): string | null {
  const parent = dirname(path);
  const outer = dirname(parent);
  return basename(parent) === "repos" && fs.exists(join(outer, ".devcontainer")) ? outer : null;
}

/**
 * The root a lock operation uses: DEVENV_TOOLBOX_ROOT when set, otherwise the caller's usual toolbox root, then
 * resolveLockRoot. Callers use this so none reimplements the resolution.
 */
export function resolveToolboxLockRoot(env: Readonly<Record<string, string | undefined>>, fallback: string, fs: LockRootFs): LockRoot {
  const declared = env["DEVENV_TOOLBOX_ROOT"];
  return resolveLockRoot(declared !== undefined && declared !== "" ? declared : fallback, fs);
}
