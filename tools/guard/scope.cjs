// scope.cjs — which repository does a git command act on, and is it the workspace's?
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
// table of paths and the engine passes the real one. CommonJS with no dependencies.
"use strict";

const path = require("node:path");

const posix = path.posix;

// git global options that take a separate value (the value is not the subcommand).
const GLOBAL_WITH_VALUE = new Set(["-c", "--namespace", "--super-prefix", "--config-env", "--attr-source"]);
// `git clone` and `git init` options that take a separate value.
const CLONE_WITH_VALUE = new Set([
  "-b", "--branch", "--depth", "-o", "--origin", "--reference", "--reference-if-able", "--template", "--separate-git-dir",
  "-c", "--config", "-j", "--jobs", "--filter", "-u", "--upload-pack", "--server-option", "--shallow-since",
  "--shallow-exclude", "--bundle-uri", "--ref-format",
]);
const INIT_WITH_VALUE = new Set(["--template", "-b", "--initial-branch", "--separate-git-dir", "--shared", "--object-format", "--ref-format"]);

const UNRESOLVABLE = Symbol("unresolvable");

/** True when a word's value cannot be known from the text. */
function isDynamicPath(value) {
  return /[$`*?[]/.test(value) || value.startsWith("~") || value === "-";
}

/** Resolve a path word against a base directory: an absolute path, or UNRESOLVABLE. */
function resolvePath(value, base) {
  if (typeof value !== "string" || value === "" || isDynamicPath(value)) return UNRESOLVABLE;
  if (posix.isAbsolute(value)) return posix.normalize(value);
  if (base === UNRESOLVABLE || base === null) return UNRESOLVABLE;
  return posix.normalize(posix.join(base, value));
}

/** The directory an invocation runs in: the starting directory moved by the parser's cd tracking. */
function runDirectory(inv, startDir) {
  const start = typeof startDir === "string" && posix.isAbsolute(startDir) ? posix.normalize(startDir) : null;
  const cwd = inv.cwd;
  if (cwd === null || cwd === undefined) return start === null ? UNRESOLVABLE : start;
  if (cwd.unresolvable) return UNRESOLVABLE;
  return resolvePath(cwd.path, start === null ? UNRESOLVABLE : start);
}

/** Split git's own options from the subcommand: { options, sub, rest }. */
function splitGit(args) {
  const options = { dirs: [], gitDirs: [], workTrees: [] };
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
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

/** The positional words of an argument list, skipping the values of the given options. */
function positionals(words, withValue) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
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
function gitTargets(inv, startDir) {
  const paths = [];
  let unresolvable = false;
  const add = (p) => {
    if (p === UNRESOLVABLE) unresolvable = true;
    else paths.push(p);
  };

  const { options, sub, rest } = splitGit(inv.args);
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
function realPathOf(p, realpath) {
  let current = p;
  const tail = [];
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

const under = (p, root) => p === root || p.startsWith(root === "/" ? "/" : `${root}/`);

/** Is this absolute path inside the workspace? `root` is the lexical root, `realRoot` its real path. */
function isInside(p, root, realRoot, insideSubpaths, realpath) {
  for (const sub of insideSubpaths) {
    if (under(p, posix.join(root, sub))) return true;
  }
  return under(realPathOf(p, realpath), realRoot);
}

/**
 * The workspace root, from the folder this guard lives in (<root>/tools/guard), or null when
 * that layout is not what it finds or the root cannot be resolved. Returns { root, realRoot }.
 */
function deriveWorkspaceRoot(guardDir, realpath) {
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
function classify(inv, ctx) {
  const policy = ctx.policy;
  if (ctx.workspace === null || ctx.workspace === undefined) return { inside: true, why: "the workspace root could not be determined" };
  const { paths, unresolvable } = gitTargets(inv, ctx.startDir);
  const hit = paths.find((p) => isInside(p, ctx.workspace.root, ctx.workspace.realRoot, policy.insideSubpaths, ctx.realpath));
  if (hit !== undefined) return { inside: true, why: `acts on ${hit}, inside the workspace` };
  if (unresolvable) {
    const inside = policy.unresolvableTarget === "inside";
    return { inside, why: "a directory it acts on cannot be worked out from the command" };
  }
  return { inside: false, why: `acts only on ${paths.join(", ")}, outside the workspace` };
}

module.exports = { classify, gitTargets, isInside, realPathOf, deriveWorkspaceRoot, resolvePath, UNRESOLVABLE };
