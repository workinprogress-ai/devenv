// path-compat.ts — path and file-system compatibility rules for a repository that is also checked out on Windows and
// Mac hosts. A path that is fine on Linux can be impossible to check out there: two names that differ only in case,
// a name with a character Windows forbids, a reserved device name, a trailing dot or space, or a path too long once
// it sits under a deep checkout folder. Pure functions; the hook and CI runner supply the paths.

/** Longest tracked path allowed. Windows allows 260 characters in total, and the checkout folder takes a share. */
export const MAX_PATH_LENGTH = 200;

const FORBIDDEN_CHARS = /[<>:"|?*\u0000-\u001f]/;
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export interface PathProblem {
  path: string;
  problem: string;
}

/** The problems of one path, on its own (no comparison with other paths). */
export function pathProblems(path: string): string[] {
  const problems: string[] = [];
  if (path.length > MAX_PATH_LENGTH) problems.push(`is ${path.length} characters long (limit ${MAX_PATH_LENGTH})`);
  for (const segment of path.split("/")) {
    const bad = segment.match(FORBIDDEN_CHARS);
    if (bad !== null) problems.push(`has a character Windows forbids (${JSON.stringify(bad[0])}) in '${segment}'`);
    if (/[. ]$/.test(segment)) problems.push(`has a name ending in a dot or space: '${segment}'`);
    if (RESERVED_NAMES.test(segment.split(".")[0] ?? "")) problems.push(`uses a reserved Windows device name: '${segment}'`);
  }
  return problems;
}

/** Paths that collide on a case-insensitive file system, as groups of two or more spellings. */
export function caseCollisions(paths: readonly string[]): string[][] {
  const groups = new Map<string, Set<string>>();
  for (const path of paths) {
    const key = path.toLowerCase();
    const group = groups.get(key) ?? new Set<string>();
    group.add(path);
    groups.set(key, group);
  }
  return [...groups.values()].filter((g) => g.size > 1).map((g) => [...g].sort());
}

export interface TrackedEntry {
  path: string;
  /** The git file mode, such as "100644" or "100755". */
  mode: string;
}

/** Shell scripts run by name must be executable: a Windows or Mac checkout loses the bit unless git records it. */
export function modeProblems(entries: readonly TrackedEntry[]): PathProblem[] {
  return entries.filter((e) => e.path.endsWith(".sh") && e.mode === "100644").map((e) => ({ path: e.path, problem: "is a shell script without the executable bit (git update-index --chmod=+x)" }));
}

/**
 * Every problem for the given paths. `checked` are the paths to judge; `all` are all tracked paths, which a case
 * collision is looked for in (a new path can collide with an old one).
 */
export function checkPaths(checked: readonly string[], all: readonly string[], entries: readonly TrackedEntry[] = []): PathProblem[] {
  const found: PathProblem[] = [];
  for (const path of checked) for (const problem of pathProblems(path)) found.push({ path, problem });
  const judged = new Set(checked);
  for (const group of caseCollisions(all)) {
    for (const path of group) if (judged.has(path)) found.push({ path, problem: `differs only in case from ${group.filter((p) => p !== path).map((p) => `'${p}'`).join(", ")}` });
  }
  found.push(...modeProblems(entries.filter((e) => judged.has(e.path))));
  return found;
}

/** Git settings that mean the checkout lives on a host with other file-system rules: advisory only. */
export function hostConfigWarnings(config: Readonly<Record<string, string | undefined>>): string[] {
  const warnings: string[] = [];
  if (config["core.ignorecase"] === "true") warnings.push("core.ignorecase is true: this checkout is on a case-insensitive file system, so paths that differ only in case collide.");
  if (config["core.filemode"] === "false") warnings.push("core.filemode is false: executable bits are not tracked on this file system, so scripts may lose them.");
  if (config["core.symlinks"] === "false") warnings.push("core.symlinks is false: symbolic links are checked out as plain files here.");
  if (config["core.autocrlf"] === "true") warnings.push("core.autocrlf is true: line endings are converted on checkout; the .gitattributes rules override it for text, but shell scripts must stay LF.");
  return warnings;
}
