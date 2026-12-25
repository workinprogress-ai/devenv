// guard-stand-ins.ts — the folder of command stand-ins, tools/stand-ins/.
//
// The folder comes first on PATH. It holds one link to tools/guard/stand-in.sh for each installed program
// that has a prohibited form, and `.paths`, one `name=/full/path` line per program, for a stand-in whose
// PATH does not lead to the real one. The folder is generated: it belongs to one container and is never committed.
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { CANARY } from "../../guard/stand-in-check.ts";
import { loadSnapshot, type SnapshotEntry } from "../../guard/tiers.ts";

const PATHS_FILE = ".paths";
const LINK_TARGET = "../guard/stand-in.sh";

export const standInsDir = (root: string): string => join(root, "tools", "stand-ins");

// The user runs these to open, close and repair the guard, so they must not depend on it.
const isGuardControl = (name: string): boolean => name.startsWith("devenv-guard-");
const hasProhibitedForm = (e: SnapshotEntry): boolean => e.tier === "prohibited" || (e.forms ?? []).some((f) => f.tier === "prohibited");

function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile() && basename(realpathSync(path)) !== basename(LINK_TARGET);
  } catch {
    return false;
  }
}

/** The first of the folders that holds the program; a stand-in is never the answer. */
function findProgram(name: string, dirs: readonly string[]): string | undefined {
  return dirs.map((dir) => join(dir, name)).find(isProgram);
}

/** Where a program is looked for. Setup and the container start run without the devenv folders on PATH that a
 *  shell has, so a devenv tool and a repository's own tool are looked up where they live. */
function searchDirs(root: string, entry: SnapshotEntry, path: readonly string[]): string[] {
  if (entry.layer === "builtin") return [join(root, "tools"), ...path];
  if (entry.layer === "manifest" && entry.source !== undefined) {
    const repo = join(root, "repos", entry.source);
    return [join(repo, ".devenv", "bin"), join(repo, "scripts"), ...path];
  }
  return [...path];
}

/** The programs that get a stand-in, by name, with their real paths. */
export function standInPrograms(root: string, path: string): Map<string, string> {
  const dirs = path.split(":").filter((d) => isAbsolute(d) && basename(d) !== "stand-ins");
  const programs = new Map<string, string>();
  for (const [name, entry] of Object.entries(loadSnapshot(join(root, "tools", "guard", "tiers.json")).commands)) {
    if (!hasProhibitedForm(entry) || isGuardControl(name)) continue;
    const found = findProgram(name, searchDirs(root, entry, dirs));
    if (found !== undefined) programs.set(name, found);
  }
  // Where the canary is not refused it runs this, which does nothing.
  const harmless = findProgram("true", dirs);
  if (harmless !== undefined) programs.set(CANARY, harmless);
  return new Map([...programs].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const linkTarget = (path: string): string | null => {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
};

function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function recordedPaths(dir: string): Map<string, string> {
  try {
    const lines = readFileSync(join(dir, PATHS_FILE), "utf8").split("\n").filter((l) => l.includes("="));
    return new Map(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  } catch {
    return new Map();
  }
}

/** What the folder should hold: the text of `.paths` and the names of the links. */
function plan(root: string, path: string): { paths: string; names: string[] } {
  accessSync(join(root, "tools", "guard", basename(LINK_TARGET)), constants.X_OK);
  const programs = standInPrograms(root, path);
  const lines = [...programs, ["node", process.execPath]].map(([name, file]) => `${name}=${file}\n`);
  return { paths: lines.join(""), names: [...programs.keys()] };
}

function isCurrent(dir: string, want: { paths: string; names: string[] }): boolean {
  try {
    return (
      entries(dir).length === want.names.length + 1 &&
      readFileSync(join(dir, PATHS_FILE), "utf8") === want.paths &&
      want.names.every((name) => linkTarget(join(dir, name)) === LINK_TARGET)
    );
  } catch {
    return false;
  }
}

/** Empty the folder: the shell then finds every real program. */
function empty(dir: string): void {
  for (const name of entries(dir)) rmSync(join(dir, name), { recursive: true, force: true });
}

/**
 * Bring the folder in line with the tier table and the installed programs. `write` runs the change with the
 * folder writable, and is not called when nothing has to change. A failure leaves the folder empty and throws.
 */
export function syncStandIns(root: string, path: string, write: (change: () => void) => void): { changed: boolean; names: string[] } {
  const dir = standInsDir(root);
  let want: { paths: string; names: string[] };
  try {
    want = plan(root, path);
    if (isCurrent(dir, want)) return { changed: false, names: want.names };
  } catch (e) {
    if (entries(dir).length > 0) write(() => empty(dir));
    throw e;
  }
  write(() => {
    try {
      mkdirSync(dir, { recursive: true });
      for (const name of entries(dir)) {
        if (name !== PATHS_FILE && !(want.names.includes(name) && linkTarget(join(dir, name)) === LINK_TARGET)) rmSync(join(dir, name), { recursive: true, force: true });
      }
      writeFileSync(join(dir, `${PATHS_FILE}.new`), want.paths);
      renameSync(join(dir, `${PATHS_FILE}.new`), join(dir, PATHS_FILE));
      for (const name of want.names) if (linkTarget(join(dir, name)) === null) symlinkSync(LINK_TARGET, join(dir, name));
    } catch (e) {
      empty(dir);
      throw e;
    }
  });
  return { changed: true, names: want.names };
}

/** What a failed syncStandIns means for the user's commands. It empties the folder when it can, but not when another writer holds the lock. */
export function syncFailure(root: string, err: Error): string {
  const left = entries(standInsDir(root)).length > 0;
  return `${left ? "not updated, the previous stand-ins stay in place" : "no stand-ins, every program runs unchecked by them"} — ${err.message}`;
}

/** Whether a program is what the folder says it is: a link to the script, with a program behind it. */
const isSound = (dir: string, name: string, recorded: ReadonlyMap<string, string>): boolean => linkTarget(join(dir, name)) === LINK_TARGET && isProgram(recorded.get(name) ?? "");

/** What is wrong with the folder for someone whose PATH this is: links that are missing, broken, or not what the shell finds first. */
export function standInProblems(root: string, path: string): string[] {
  const dir = standInsDir(root);
  const recorded = recordedPaths(dir);
  const present = entries(dir).filter((name) => name !== PATHS_FILE);
  if (present.length === 0) return ["there are no stand-ins"];
  const sound = present.filter((name) => isSound(dir, name, recorded));
  const list = (what: string, names: string[]): string[] => (names.length > 0 ? [`${what}: ${names.join(", ")}`] : []);
  const dirs = path.split(":");
  const firstOnPath = (name: string): string | undefined => dirs.find((d) => existsSync(join(d, name)));
  return [
    ...list("missing", [...standInPrograms(root, path).keys()].filter((name) => !present.includes(name))),
    ...list("broken or left over", present.filter((name) => !sound.includes(name))),
    ...list("not found first on PATH", sound.filter((name) => firstOnPath(name) !== dir)),
  ];
}

/**
 * Remove what stands in for a program that is not there. The folder outlives a container and the installed
 * programs do not, so in a rebuilt one a leftover link would tell an installer that its program is present.
 * The folder must be writable. Returns the names removed.
 */
export function pruneStandIns(root: string): string[] {
  const dir = standInsDir(root);
  const recorded = recordedPaths(dir);
  const gone = entries(dir).filter((name) => name !== PATHS_FILE && !isSound(dir, name, recorded));
  for (const name of gone) rmSync(join(dir, name), { recursive: true, force: true });
  return gone;
}
