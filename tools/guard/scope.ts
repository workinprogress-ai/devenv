// scope.ts — which repository does a git command act on, and is it the workspace's?
//
// The command guard keeps agents from changing the workspace's repositories by hand.
// A git command that acts on a repository outside the workspace (a scratch clone under
// /tmp, someone else's checkout) is not that concern, so the tier rule asks this module
// where a prohibited git command lands before it denies it.
//
// The answer is a decision about a path, so it is made on the real path:
//   - Every directory the command can act on is collected: the directory it runs in (the
//     session's starting directory, moved by `cd` and by `-C`), `--git-dir`, `--work-tree`,
//     GIT_DIR and GIT_WORK_TREE. A command is inside when ANY of them is inside, because
//     `--git-dir=/outside` with a workspace work tree still changes workspace files.
//   - A clone and an init act on the directory they create (the destination argument, or the
//     directory they run in); `git worktree add` acts on the repository it runs in, wherever
//     the new worktree is put.
//   - A path is inside when its real path (symbolic links resolved, through the nearest
//     directory that exists for a path not yet created) is under the workspace root's real
//     path, so a link from outside into the workspace is inside. A path under one of the
//     policy's insideSubpaths (tmp) is inside by name even when that directory is a link to
//     somewhere else.
//   - Anything that cannot be known from the text — a variable, a glob, `cd -`, `~`, a
//     relative path with no starting directory — is unresolvable, and the policy says what
//     that counts as (inside: the command is judged as if it acted on the workspace).
//   - The workspace root is derived from where this file lives, never configured. When it
//     cannot be determined, nothing is outside: failing closed.
//
// The functions are pure: the file system comes in as a `realpath` argument, so tests use a
// table of paths and the engine passes the real one.

import { posix } from "node:path";
import type { Cwd, Invocation } from "./parse.ts";

/** The workspace root as the guard derives it: lexical and with symbolic links resolved. */
export interface Workspace {
  root: string;
  realRoot: string;
}

export interface ScopePolicy {
  insideSubpaths: readonly string[];
  unresolvableTarget: string;
}

/** What decides where a git command lands: its arguments, its environment and the directory it runs in. */
export type GitCommand = Pick<Invocation, "args" | "env" | "cwd">;

export type RealPath = (path: string) => string;

export interface ScopeContext {
  workspace: Workspace | null | undefined;
  startDir?: string | undefined;
  policy: ScopePolicy;
  realpath: RealPath;
  /** A toolbox root to protect as it stands, with no clone mapping; the seam for judging a layout other than the live one. */
  toolboxRoot?: string | undefined;
}

// git global options that take a separate value (the value is not the subcommand).
const GLOBAL_WITH_VALUE = new Set(["-c", "--namespace", "--super-prefix", "--config-env", "--attr-source"]);
// `git clone` and `git init` options that take a separate value.
const CLONE_WITH_VALUE = new Set([
  "-b", "--branch", "--depth", "-o", "--origin", "--reference", "--reference-if-able", "--template", "--separate-git-dir",
  "-c", "--config", "-j", "--jobs", "--filter", "-u", "--upload-pack", "--server-option", "--shallow-since",
  "--shallow-exclude", "--bundle-uri", "--ref-format",
]);
const INIT_WITH_VALUE = new Set(["--template", "-b", "--initial-branch", "--separate-git-dir", "--shared", "--object-format", "--ref-format"]);

export const UNRESOLVABLE: unique symbol = Symbol("unresolvable");
type Resolved = string | typeof UNRESOLVABLE;

/** True when a word's value cannot be known from the text. */
function isDynamicPath(value: string): boolean {
  return /[$`*?[]/.test(value) || value.startsWith("~") || value === "-";
}

/** Resolve a path word against a base directory: an absolute path, or UNRESOLVABLE. */
export function resolvePath(value: string | undefined, base: Resolved | null): Resolved {
  if (typeof value !== "string" || value === "" || isDynamicPath(value)) return UNRESOLVABLE;
  if (posix.isAbsolute(value)) return posix.normalize(value);
  if (base === UNRESOLVABLE || base === null) return UNRESOLVABLE;
  return posix.normalize(posix.join(base, value));
}

/** The directory an invocation runs in: the starting directory moved by the parser's cd tracking. */
function runDirectory(inv: GitCommand, startDir: unknown): Resolved {
  const start = typeof startDir === "string" && posix.isAbsolute(startDir) ? posix.normalize(startDir) : null;
  const cwd: Cwd | null | undefined = inv.cwd;
  if (cwd === null || cwd === undefined) return start === null ? UNRESOLVABLE : start;
  if (cwd.unresolvable) return UNRESOLVABLE;
  return resolvePath(cwd.path, start === null ? UNRESOLVABLE : start);
}

// `-c` settings that move where git works or what it runs (`core.worktree`, `core.hooksPath`, `core.gitdir`, included config files).
const REDIRECTING_CONFIG = /^(core\.(worktree|hookspath|gitdir|fsmonitor|sshcommand|editor|pager)|include\.path|includeif\.)/i;
// Environment variables that point git at another index, object store, common directory or configuration.
const REDIRECTING_ENV = /^(GIT_INDEX_FILE|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_COMMON_DIR|GIT_CONFIG(_.*)?|GIT_NAMESPACE|GIT_PREFIX)$/;

/** Split git's own options from the subcommand: { options, sub, rest }. */
function splitGit(args: readonly string[]): { options: { dirs: (string | undefined)[]; gitDirs: (string | undefined)[]; workTrees: (string | undefined)[] }; sub: string | undefined; rest: string[] } {
  const options: { dirs: (string | undefined)[]; gitDirs: (string | undefined)[]; workTrees: (string | undefined)[] } = { dirs: [], gitDirs: [], workTrees: [] };
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "-C") options.dirs.push(args[++i]);
    else if (a === "--git-dir") options.gitDirs.push(args[++i]);
    else if (a.startsWith("--git-dir=")) options.gitDirs.push(a.slice("--git-dir=".length));
    else if (a === "--work-tree") options.workTrees.push(args[++i]);
    else if (a.startsWith("--work-tree=")) options.workTrees.push(a.slice("--work-tree=".length));
    else if (GLOBAL_WITH_VALUE.has(a)) i++;
    else if (a.startsWith("-") && a !== "-") continue;
    else break;
  }
  return { options, sub: args[i], rest: args.slice(i + 1) };
}

/** The git subcommand of an argument list, or null when there is none or it is not a plain word. */
export function gitSubcommand(args: readonly string[]): string | null {
  const { sub } = splitGit(args);
  return sub !== undefined && /^[a-z][a-z-]{0,30}$/.test(sub) ? sub : null;
}

/** The positional words of an argument list, skipping the values of the given options. */
function positionals(words: readonly string[], withValue: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i] as string;
    if (w === "--") {
      out.push(...words.slice(i + 1));
      break;
    }
    if (w.startsWith("-") && w !== "-") {
      if (withValue.has(w)) i++;
      continue;
    }
    out.push(w);
  }
  return out;
}

/**
 * The directories a git invocation can act on, as absolute paths.
 * Returns { paths, unresolvable }: unresolvable is true when any directory the command
 * can act on could not be worked out from the text.
 */
export function gitTargets(inv: GitCommand, startDir: unknown): { paths: string[]; unresolvable: boolean } {
  const paths: string[] = [];
  let unresolvable = false;
  const add = (p: Resolved): void => {
    if (p === UNRESOLVABLE) unresolvable = true;
    else paths.push(p);
  };

  const { options, sub, rest } = splitGit(inv.args);
  // Configuration given on the command line or in the environment can point git at another work tree, hooks directory or
  // object store, so the directory the text names is no longer the one git acts on.
  const before = inv.args.slice(0, inv.args.length - rest.length - (sub === undefined ? 0 : 1));
  for (let i = 0; i < before.length; i++) {
    const a = before[i] as string;
    if (a === "--config-env" || a.startsWith("--config-env=")) unresolvable = true;
    else if (a === "-c" && REDIRECTING_CONFIG.test(before[i + 1] ?? "")) unresolvable = true;
  }
  if (Object.keys(inv.env || {}).some((k) => REDIRECTING_ENV.test(k))) unresolvable = true;
  let dir = runDirectory(inv, startDir);
  for (const c of options.dirs) dir = resolvePath(c, dir);

  const env = inv.env || {};
  const gitDirs = options.gitDirs.concat(typeof env.GIT_DIR === "string" ? [env.GIT_DIR] : []);
  const workTrees = options.workTrees.concat(typeof env.GIT_WORK_TREE === "string" ? [env.GIT_WORK_TREE] : []);

  if (sub === "clone") {
    const words = positionals(rest, CLONE_WITH_VALUE);
    add(words.length >= 2 ? resolvePath(words[1], dir) : dir);
  } else if (sub === "init") {
    const words = positionals(rest, INIT_WITH_VALUE);
    add(words.length >= 1 ? resolvePath(words[0], dir) : dir);
  } else {
    add(dir);
  }
  // Relative --git-dir and --work-tree are read against the directory git ends up in.
  for (const g of gitDirs) add(resolvePath(g, dir));
  for (const w of workTrees) add(resolvePath(w, dir));
  return { paths, unresolvable };
}

/** The real path of a path that may not exist yet: the nearest existing ancestor, resolved, plus the rest. */
export function realPathOf(p: string, realpath: RealPath): string {
  let current = p;
  const tail: string[] = [];
  for (let guard = 0; guard < 4096; guard++) {
    try {
      const real = realpath(current);
      return tail.length === 0 ? real : posix.join(real, ...tail.reverse());
    } catch {
      const parent = posix.dirname(current);
      if (parent === current) return p;
      tail.push(posix.basename(current));
      current = parent;
    }
  }
  return p;
}

const under = (p: string, root: string): boolean => p === root || p.startsWith(root === "/" ? "/" : `${root}/`);

/** Is this absolute path inside the workspace? `root` is the lexical root, `realRoot` its real path. */
export function isInside(p: string, root: string, realRoot: string, insideSubpaths: readonly string[], realpath: RealPath): boolean {
  for (const sub of insideSubpaths) {
    if (under(p, posix.join(root, sub))) return true;
  }
  return under(realPathOf(p, realpath), realRoot);
}

/**
 * The workspace root, from the folder this guard lives in (<root>/tools/guard), or null when
 * that layout is not what it finds or the root cannot be resolved. Returns { root, realRoot }.
 */
export function deriveWorkspaceRoot(guardDir: string, realpath: RealPath): Workspace | null {
  try {
    const dir = posix.normalize(guardDir);
    if (posix.basename(dir) !== "guard" || posix.basename(posix.dirname(dir)) !== "tools") return null;
    const root = posix.dirname(posix.dirname(dir));
    const realRoot = realpath(root);
    return typeof realRoot === "string" && posix.isAbsolute(realRoot) ? { root, realRoot } : null;
  } catch {
    return null;
  }
}

/**
 * Where does this git invocation land? Returns { inside, why }.
 *   workspace   { root, realRoot } as from deriveWorkspaceRoot, or null when it could not be derived
 *   startDir    the session's starting directory (the hook payload's cwd), or undefined
 *   policy      the policy's scope section
 *   realpath    (path) => real path; throws when the path does not exist
 */
export function classify(inv: GitCommand, ctx: ScopeContext): { inside: boolean; why: string } {
  const policy = ctx.policy;
  const workspace = ctx.workspace;
  if (workspace === null || workspace === undefined) return { inside: true, why: "the workspace root could not be determined" };
  const { paths, unresolvable } = gitTargets(inv, ctx.startDir);
  const hit = paths.find((p) => isInside(p, workspace.root, workspace.realRoot, policy.insideSubpaths, ctx.realpath));
  if (hit !== undefined) return { inside: true, why: `acts on ${hit}, inside the workspace` };
  if (unresolvable) {
    const inside = policy.unresolvableTarget === "inside";
    return { inside, why: "a directory it acts on cannot be worked out from the command" };
  }
  return { inside: false, why: `acts only on ${paths.join(", ")}, outside the workspace` };
}
