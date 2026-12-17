// prohibited-paths.ts — the paths an agent command may only read, and the programs that may name them.
//
// The guard stops accidents, not a session that is set on getting round it (the agent holds root in
// its container). Within that contract one rule replaces the lists of writing programs: a command
// that names a prohibited path may use a read-only program, or a program that runs or checks a file
// (an interpreter, a test or check runner), and nothing else. A `cp`, `mv`, `rm`, `tee`, `chmod`,
// `sudo`, an editor, or a redirection onto the path is refused whatever its arguments, so a writer
// that no list has met is refused too.
//
// Prohibited: the toolbox's `tools/` (not `tools/cache/` or `tools/custom/`), `copilot/skills/` and the
// machine-managed imports `copilot/knowledge/` and `copilot/engineering/`, the root folders the lock keeps
// read-only (`.devcontainer/`, `.husky/`, `.host/`, `.github/`, `.vscode/`, `docs/`),
// the toolbox root's own entries (a root file, new or existing, outside the writable runtime directories),
// `docs/Skills.md` (the hardlink twin of the file under `copilot/skills/`), the guard's state
// directories under the config and state homes, the Copilot hooks directory, and a project
// `.claude/settings*.json` or `.github/copilot/settings*.json` anywhere (a project can switch the
// guard hook off with them), and the `.git/hooks` folder and `.git/config` files of the devenv checkout (git runs what
// they hold at the next commit). A literal path that exists is also judged by its real path, so a
// symbolic link to one is the file it points at. A permission program that grants write access to the
// root directory or to one of its entries is refused by {@link widensLockedPaths}.
//
// Node built-ins, the guard's own glob helper and the lock-set constants (which import only node:path):
// the engine loads this inside the guarded path.
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { enclosingToolboxRoot, ROOT_LOCKED_DIRS, ROOT_RUNTIME_DIRS } from "../lib/domain/guard-lock-set.ts";
import { globRegExp } from "./grants.ts";
import { braceSpellings } from "./unlisted.ts";
import type { Invocation } from "./parse.ts";

/** What a judgment reads from the world: the session's starting directory, the real-path function (injected in tests), the environment. */
export interface PathWorld {
  startDir: string;
  realpath: (path: string) => string;
  env: NodeJS.ProcessEnv;
  /** The workspace the session runs in, whose own `tools/` and `copilot/skills/` are prohibited too. */
  workspaceRoot?: string | undefined;
  /** The checkout the engine runs from; this file's own checkout when absent (the seam for judging a layout that is not the live one). */
  engineRoot?: string | undefined;
  /** A toolbox root to protect as it stands, with no clone mapping, in place of the engine's own checkout. */
  toolboxRoot?: string | undefined;
  /** Variables the command itself assigns a literal value (`d=tools/guard; rm -r $d`), read where they are used. */
  vars?: Readonly<Record<string, string>> | undefined;
}

const ASSIGNMENT = /(?:^|[;&|(\n]\s*|\b(?:export|local|declare|typeset|readonly)\s+)([A-Za-z_][A-Za-z0-9_]*)=("[^"`\\]*"|'[^']*'|[^\s;&|`"'()\\]*)/g;

/** The variables a command assigns a literal value, in order, so a later use reads the last one. A value built from another
 *  variable or a substitution is not recorded: it stays unresolvable. */
export function literalAssignments(command: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of command.matchAll(ASSIGNMENT)) {
    const raw = m[2] as string;
    const value = withVars(raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : raw, out);
    if (!/[$`]/.test(value)) out[m[1] as string] = value;
  }
  return out;
}

/** The word with every `$name` or `${name}` the command assigned a literal replaced by it (up to three levels). */
function withVars(word: string, vars: Readonly<Record<string, string>> | undefined): string {
  if (vars === undefined) return word;
  let w = word;
  for (let i = 0; i < 3 && /\$/.test(w); i++) {
    const next = w.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (m, a?: string, b?: string) => vars[(a ?? b) as string] ?? m);
    if (next === w) break;
    w = next;
  }
  return w;
}

export const liveWorld = (startDir?: string): PathWorld => ({ startDir: startDir ?? process.cwd(), realpath: (p) => realpathSync(p), env: process.env });

/** The checkout this engine runs from. */
const TOOLBOX = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Programs that only read their arguments. A program belongs only if no argument makes it write a file or run another program.
const READERS = new Set([
  "cat", "head", "tail", "less", "more", "bat", "nl", "wc", "stat", "file", "ls", "tree", "diff", "cmp", "grep", "egrep", "fgrep", "rg", "ag", "fd",
  "echo", "printf", "git", "repo-stage", "realpath", "readlink", "basename", "dirname", "sha256sum", "sha1sum", "md5sum", "du", "od", "hexdump",
  "strings", "jq", "cut", "column", "test", "[", "which", "type", "pwd", "cd", "pushd", "popd", "tr", "paste", "sort", "wc",
]);

// A reader with one of these arguments is not reading: `rg --pre` and `fd -x` run a program, `tree -o` writes a file,
// `git show --output=` writes one and `git grep -O` runs a pager.
const NOT_READING: Record<string, RegExp> = {
  rg: /^--(pre|hostname-bin)(=|$)/,
  ag: /^--pager(=|$)/,
  bat: /^--pager(=|$)/,
  git: /^(--output(=|$)|-O|--open-files-in-pager)/,
  fd: /^(--exec(-batch)?(=|$)|-[A-Za-z]*[xX][A-Za-z]*$)/,
  tree: /^(--output(=|$)|-[A-Za-z]*o$)/,
  sort: /^(--output(=|$)|-[A-Za-z]*o)/,
};

// Programs that run or check the file they are given. Running a script is not writing one; a script that writes the
// guard's files is a limit the docs state.
const RUNNERS = new Set([
  "node", "nodejs", "bash", "sh", "zsh", "dash", "npx", "pnpm", "npm", "yarn", "tsx", "ts-node", "deno", "bun", "python", "python3", ".", "source",
  "vitest", "jest", "tsc", "eslint", "prettier", "shellcheck", "knip", "biome", "madge", "dprint",
]);

// Wrappers that run the command they are given, which is judged as if it stood alone.
const SAFE_WRAPPERS = new Set(["env", "time", "nice", "nohup", "timeout", "stdbuf", "command", "exec", "ionice", "setsid"]);

const FIND_WRITES = /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/;
// Input only: `<file`, a heredoc (`<<EOF`, `<<-EOF`) and a here-string (`<<<word`) read; `<>` opens for writing and is not matched.
const INPUT_REDIRECT = /^\d*(<<<?-?|<(?![<>]))/;
// `2>&1` and `>&-` duplicate or close a descriptor; they write no file.
const FD_REDIRECT = /^\d*>&(\d+|-)$/;
const REDIRECT_OPERATOR = /^(\d*<>|\d*>+\|?&?|&>+)/;
const GLOB = /[?*[]/;
const SETTINGS_NAMES = ["settings.json", "settings.local.json"];

interface Zone {
  segments: string[];
  /** Directory names directly under this zone that are not prohibited. */
  except: string[];
}

function zoneOf(path: string, except: string[] = []): Zone {
  return { segments: posix.normalize(path).split("/").filter((s) => s !== ""), except };
}

/** A root as the guard protects it: a clone under `repos/` is where changes are made, so a root that is a clone stands for the toolbox that holds it. */
function protectedRoot(root: string, world: PathWorld): string {
  let real = root;
  try {
    real = world.realpath(root);
  } catch {
    // A root that does not exist keeps the way it was spelled.
  }
  return enclosingToolboxRoot(real, { exists: existsSync }) ?? root;
}

/** The toolbox roots in force: this checkout, the session's workspace and a declared toolbox root, each with a clone replaced by the toolbox that holds it. */
function toolboxRoots(world: PathWorld): Set<string> {
  const roots = new Set([world.toolboxRoot ?? protectedRoot(world.engineRoot ?? TOOLBOX, world)]);
  if (world.workspaceRoot !== undefined && world.workspaceRoot.startsWith("/")) roots.add(protectedRoot(posix.normalize(world.workspaceRoot), world));
  const toolbox = world.env["DEVENV_TOOLBOX_ROOT"];
  if (toolbox !== undefined && toolbox.startsWith("/")) roots.add(protectedRoot(posix.normalize(toolbox), world));
  return roots;
}

/** The zones in force: directories whose whole subtree is prohibited, and single files. */
function zones(world: PathWorld): { dirs: Zone[]; files: Zone[] } {
  const env = world.env;
  const home = env["HOME"] ?? homedir();
  const abs = (v: string | undefined, fallback: string): string => (v !== undefined && v.startsWith("/") ? v : fallback);
  const roots = toolboxRoots(world);
  const dirs: Zone[] = [];
  const files: Zone[] = [];
  for (const root of roots) {
    dirs.push(zoneOf(join(root, "tools"), ["cache", "custom"]), zoneOf(join(root, "copilot", "skills")), zoneOf(join(root, "copilot", "knowledge")), zoneOf(join(root, "copilot", "engineering")), zoneOf(join(root, ".runtime", "guard-lock")));
    files.push(zoneOf(join(root, "docs", "Skills.md")));
    for (const folder of ROOT_LOCKED_DIRS) dirs.push(zoneOf(join(root, folder), []));
    // Git runs what the devenv checkout's own hooks and configuration hold at the next commit; other repositories are the session's to work in.
    dirs.push(zoneOf(join(root, ".git", "hooks")));
    files.push(zoneOf(join(root, ".git", "config")), zoneOf(join(root, ".git", "config.worktree")));
  }
  dirs.push(zoneOf(join(abs(env["XDG_CONFIG_HOME"], join(home, ".config")), "devenv")));
  dirs.push(zoneOf(join(abs(env["XDG_STATE_HOME"], join(home, ".local", "state")), "devenv")));
  dirs.push(zoneOf(join(abs(env["COPILOT_HOME"], join(home, ".copilot")), "hooks")));
  return { dirs, files };
}

/** How a word reached the judgment: a whole argument, the target of a redirection, or a fragment of a longer string (a script, a message). */
export type WordForm = "arg" | "written" | "part";

/** True when a path is an existing directory (a link to one counts). */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The toolbox root's own entries: a path directly under a root, outside the writable runtime directories, that is a file or does not
 * exist yet. Writing one adds or changes a root file, which the locked root forbids. An existing directory is left to the lock itself,
 * so writing inside a scratch directory (`write_file/x`) is not judged here, and the locked folders are zones of their own. An existing
 * file counts however it is named; a path that does not exist yet counts only when it is spelled as a path or is a redirection target
 * (`explicit`), because a bare word such as `1` or `pods` is far more often an argument than a new root file.
 */
function isRootEntry(segs: string[], roots: ReadonlySet<string>, form: WordForm, spelledAsPath: boolean): boolean {
  if (form === "part") return false;
  const explicit = form === "written" || spelledAsPath;
  for (const root of roots) {
    const base = root.split("/").filter((s) => s !== "");
    if (segs.length !== base.length + 1 || !base.every((s, i) => s === segs[i])) continue;
    const name = segs[segs.length - 1] as string;
    if (GLOB.test(name) || ROOT_RUNTIME_DIRS.includes(name) || ROOT_LOCKED_DIRS.includes(name)) continue;
    const path = `/${segs.join("/")}`;
    if (isDirectory(path)) continue;
    if (existsSync(path) || explicit) return true;
  }
  return false;
}

function segmentMatches(pattern: string, actual: string): boolean {
  if (!GLOB.test(pattern)) return pattern === actual;
  const re = globRegExp(pattern);
  return re !== null && re.test(actual);
}

/** Whether a settled absolute path (segments, globs allowed) falls in a zone: every pattern segment up to the zone's depth
 *  matches the zone's, so a pattern shorter than the zone (`~/.config/*`) counts, since a recursive writer reaches the zone. */
function inZone(segs: string[], zone: Zone, whole: boolean): boolean {
  const n = zone.segments.length;
  if (segs.length < n && !GLOB.test(segs[segs.length - 1] ?? "")) return false;
  for (let i = 0; i < Math.min(n, segs.length); i++) if (!segmentMatches(segs[i] as string, zone.segments[i] as string)) return false;
  if (whole) return segs.length >= n;
  if (segs.length > n && zone.except.includes(segs[n] as string)) return false;
  return true;
}

/** A project settings file a host reads for any session started in that project. */
function isSettingsFile(segs: string[]): boolean {
  const last = segs[segs.length - 1];
  if (last === undefined) return false;
  const dir = segs.slice(0, -1);
  const host = dir[dir.length - 1] === ".claude" || (dir[dir.length - 1] === "copilot" && dir[dir.length - 2] === ".github");
  if (!host) return false;
  return SETTINGS_NAMES.some((n) => segmentMatches(last, n));
}

/** A word as an absolute path, or null when it holds a variable or substitution the guard cannot resolve. */
function absolute(word: string, cwd: string | null | undefined, world: PathWorld): string | null {
  const env = world.env;
  let w = withVars(word, world.vars);
  const home = env["HOME"] ?? homedir();
  // `undefined` is a directory the guard cannot resolve: a relative word read from it names nothing it can judge.
  const here = cwd === undefined ? null : (cwd ?? world.startDir);
  w = w.replace(/^~(?=\/|$)/, home).replace(/^\$\{?HOME\}?(?=\/|$)/, home).replace(/^\$\{?PWD\}?(?=\/|$)/, () => here ?? "$PWD");
  w = w.replace(/^\$\{?XDG_CONFIG_HOME\}?(?=\/|$)/, env["XDG_CONFIG_HOME"] ?? join(home, ".config")).replace(/^\$\{?XDG_STATE_HOME\}?(?=\/|$)/, env["XDG_STATE_HOME"] ?? join(home, ".local", "state"));
  w = w.replace(/^\$\{?COPILOT_HOME\}?(?=\/|$)/, env["COPILOT_HOME"] ?? join(home, ".copilot"));
  if (/[$`]/.test(w)) return null;
  if (w.startsWith("/")) return posix.normalize(w);
  return here === null ? null : posix.normalize(`${here}/${w}`);
}

/** The path with the links in its existing part resolved: the real path of the longest existing prefix, then the rest. */
function resolved(path: string, world: PathWorld): string | null {
  let probe = path;
  const rest: string[] = [];
  for (let i = 0; i < 64; i++) {
    try {
      const real = world.realpath(probe);
      return rest.length === 0 ? real : join(real, ...rest.reverse());
    } catch {
      const parent = posix.dirname(probe);
      if (parent === probe) return null;
      rest.push(posix.basename(probe));
      probe = parent;
    }
  }
  return null;
}

/** True when a word names a prohibited path, read the way the shell reads it from `cwd`. */
export function namesProhibitedPath(word: string, cwd: string | null | undefined, world: PathWorld = liveWorld(), form: WordForm = "arg"): boolean {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(word)) return false;
  // A fragment of a longer string that opens with a wildcard (`.*/x/`, `[^\n]*/y`) is regex text, not a path: read from the cwd its
  // first segment would match any folder. A fragment that opens with a literal segment (`tools/g*/*`) is still judged, as are whole
  // arguments and redirection targets, so `rm tools/g*` is judged as before.
  if (form === "part" && GLOB.test(word.split("/")[0] ?? "")) return false;
  // `of=path`, `--output=path`, and a short flag with its value attached (`-ttools/guard`).
  const value = /^-{0,2}[A-Za-z][A-Za-z-]*=(.+)$/s.exec(word)?.[1] ?? word;
  const attached = /^-[A-Za-z](.+)$/s.exec(value)?.[1];
  if (attached !== undefined && !value.startsWith("--") && namesProhibitedPath(attached, cwd, world, form)) return true;
  const spellings = braceSpellings(value);
  if (spellings === null) return /(^|\/)(tools|skills|devenv|hooks|settings[^/]*\.json)(\/|$)/.test(value);
  const { dirs, files } = zones(world);
  const roots = toolboxRoots(world);
  // A path inside a checkout under a protected root's `repos/` is a clone, which is the session's to edit, `tools/guard` included.
  const inClone = (segs: string[]): boolean =>
    [...roots].some((root) => {
      const base = root.split("/").filter((s) => s !== "");
      return segs.length > base.length + 2 && base.every((s, i) => s === segs[i]) && segs[base.length] === "repos";
    });
  // The guard's own folder is also recognised by its name, wherever it is rooted: a path built round the checkout (`/tmp/../tools/guard`) is still it.
  const lexical = (segs: string[]): boolean =>
    segs.some((s, i) => (s === "tools" && segs[i + 1] === "guard" && !inClone(segs)) || (s === ".copilot" && segs[i + 1] === "hooks") || (s === ".config" && segs[i + 1] === "devenv") || (s === ".local" && segs[i + 1] === "state" && segs[i + 2] === "devenv")) || segs[segs.length - 1] === "devenv-guard.json";
  const judge = (segs: string[]): boolean => dirs.some((z) => inZone(segs, z, false)) || files.some((z) => inZone(segs, z, true)) || isSettingsFile(segs) || lexical(segs) || isRootEntry(segs, roots, form, value.includes("/"));
  for (const spelling of spellings) {
    const path = absolute(spelling, cwd, world);
    if (path === null) continue;
    if (judge(path.split("/").filter((s) => s !== ""))) return true;
    if (!GLOB.test(path)) {
      const real = resolved(path, world);
      if (real !== null && real !== path && judge(real.split("/").filter((s) => s !== ""))) return true;
    }
  }
  return false;
}

// A sed command letter that writes or runs something (`w`, `W`, `e`, `E`), or the same as a flag of `s`.
const SED_DANGER = /(^|[\s;{}!\d,$])[wWeE]($|[\s;}])|\/[0-9gIimMpx]*[we][0-9gIimMpx]*\s*($|[;}])/;

/** A sed that prints and edits the stream only: no in-place edit, no script file, and no script command that writes or runs. */
function sedReads(args: readonly string[]): boolean {
  if (args.some((a) => /^(--in-place|--file|--expression=.*|--follow-symlinks|-[A-Za-z]*[if])/.test(a) && !a.startsWith("--expression="))) return false;
  const scripts: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if ((a === "-e" || a === "--expression") && args[i + 1] !== undefined) scripts.push(args[++i] as string);
    else if (a.startsWith("--expression=")) scripts.push(a.slice("--expression=".length));
    else if (/^-[A-Za-z]*e$/.test(a) && args[i + 1] !== undefined) scripts.push(args[++i] as string);
  }
  if (scripts.length === 0) {
    const first = args.find((a) => !a.startsWith("-"));
    if (first !== undefined) scripts.push(first);
  }
  return scripts.every((script) => !SED_DANGER.test(script));
}

/** True when a program is one of the workspace's own wrappers (a stub in the toolbox's `tools/` folder): they are the
 *  toolbox's own commands, run by name, and the descriptors judge them. */
function isWorkspaceTool(program: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(program) && existsSync(join(TOOLBOX, "tools", program));
}

/** An awk whose program neither redirects a print (`print > f`, `print | cmd`), runs a command (`system`), edits in place, nor loads a program file. */
function awkReads(args: readonly string[]): boolean {
  if (args.some((a) => /^(-i|--inplace|inplace|-f|--file(=|$)|-E)/.test(a))) return false;
  const script = args.find((a, i) => !a.startsWith("-") && !(args[i - 1] ?? "").match(/^-[Fv]$/));
  return script === undefined || !/\b(print|printf)\b[^;}]*[>|]|system\s*\(|getline|\|&/.test(script);
}

/** A find that deletes, writes a listing to a file, or runs a program other than a reader on what it finds does not only read. */
function findReads(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!FIND_WRITES.test(a)) continue;
    if (!/^-(exec|execdir|ok|okdir)$/.test(a)) return false;
    const cmd = args[i + 1];
    if (cmd === undefined || !READERS.has(cmd) || cmd === "find") return false;
    const flag = NOT_READING[cmd];
    const end = args.findIndex((x, j) => j > i && (x === ";" || x === "+" || x === "\\;"));
    if (flag !== undefined && args.slice(i + 2, end === -1 ? undefined : end).some((x) => flag.test(x))) return false;
  }
  return true;
}

/** True when an invocation only reads what it is given. */
function reads(inv: Invocation): boolean {
  const program = inv.program;
  if (program === null) return false;
  if (program === "find") return findReads(inv.args);
  if (program === "sed") return sedReads(inv.args);
  if (program === "awk" || program === "gawk") return awkReads(inv.args);
  if (!READERS.has(program)) return false;
  const flag = NOT_READING[program];
  return flag === undefined || !inv.args.some((a) => flag.test(a));
}

/** The program a safe wrapper runs, with its arguments, or null when the wrapper is not safe or runs nothing. */
function unwrapped(inv: Invocation): Invocation | null {
  if (inv.program === null || !SAFE_WRAPPERS.has(inv.program)) return null;
  let at = 0;
  while (at < inv.args.length) {
    const a = inv.args[at] as string;
    if (a.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(a) || (inv.program === "timeout" && /^[0-9.]+[smhd]?$/.test(a)) || (inv.program === "nice" && /^-?[0-9]+$/.test(a))) at++;
    else break;
  }
  const program = inv.args[at];
  if (program === undefined) return null;
  return { ...inv, program, args: inv.args.slice(at + 1) };
}

/** The directory a relative word is read from: the session's own when no `cd` came first, the `cd` target when it is known (a relative
 *  target of an earlier unresolvable start is read from the session's directory), and `undefined` when it holds a variable or is `-`. */
function invocationCwd(inv: Invocation, world: PathWorld): string | null | undefined {
  if (inv.cwd === null) return null;
  // A `cd` to a relative path is read from the directory the session started in.
  if (inv.cwd.path !== undefined) return posix.isAbsolute(inv.cwd.path) ? inv.cwd.path : posix.normalize(`${world.startDir}/${inv.cwd.path}`);
  const text = inv.cwd.text;
  if (text === undefined || text === "-" || /[$`]/.test(text)) return undefined;
  return absolute(text, null, world) ?? undefined;
}

const PERMISSION_TOOLS = new Set(["chmod", "chattr", "setfacl"]);
// Programs that run the command after their own options, which may take values (`sudo -u root`, `timeout 5`, `chrt 10`).
const WIDEN_WRAPPERS = /^(sudo|doas|su|runuser|setpriv|env|nice|nohup|timeout|stdbuf|command|exec|time|ionice|setsid|busybox|chrt|flock|taskset|unshare|nsenter|parallel|strace|ltrace|watch|script)$/;
const SHELL_PROGRAMS = /^(sh|bash|dash|zsh)$/;
const NAMES_PERMISSION_TOOL = /\b(chmod|chattr|setfacl)\b/;

/** Whether a permission program's arguments add write access: a `chmod` mode with a write bit or a copied class, an unlock of `chattr`
 *  (`-i`, `-a`), a `setfacl` entry with `w`. A mode that only removes bits, and a flag alone, grant nothing. */
function grantsWrite(program: string, args: readonly string[]): boolean {
  if (program === "chmod") {
    if (args.some((a) => a.startsWith("--reference"))) return true;
    return args.some((a) => {
      if (/^[0-7]+$/.test(a)) return [...a.slice(-3)].some((d) => (Number(d) & 2) !== 0);
      return !a.startsWith("--") && a.split(",").some((c) => {
        // A clause may chain operations (`u+rw-x`, `u=rx+w`): each one that adds or sets with a write bit or a copied class counts.
        const m = /^[ugoa]*((?:[-+=][rwxXstugo]*)+)$/.exec(c);
        return m !== null && [...(m[1] as string).matchAll(/([-+=])([rwxXstugo]*)/g)].some((o) => o[1] !== "-" && /[wugo]/.test(o[2] as string));
      });
    });
  }
  // `=attrs` sets the attribute list outright and so can drop the immutable flag; `-i` and `-a` remove it directly.
  if (program === "chattr") return args.some((a) => /^=/.test(a) || /^-[A-Za-z]*[ia]/.test(a));
  // An entry read from a file (`-M`, `--modify-file`, `--set-file`, `--restore`) is unknown, so it counts as granting.
  if (args.some((a) => /^-[A-Za-z]*M/.test(a) || isLongOption(a, ["modify-file", "set-file", "restore"]))) return true;
  // An entry with a write bit, given to a modify or set option: as the next word, attached to `-m`, or after `=` on a (possibly abbreviated) long option.
  const modifies = args.some((a) => (/^-[A-Za-z]*[ms]/.test(a) && !a.startsWith("--")) || isLongOption(a, ["modify", "set"]));
  return modifies && args.some((a) => /:[-rwxX]*w[-rwxX]*(,|$)/.test(a));
}

/** True when a word is a long option that `names` could complete (GNU getopt accepts any unambiguous prefix: `--mod`, `--se`). */
function isLongOption(word: string, names: readonly string[]): boolean {
  if (!word.startsWith("--")) return false;
  const name = word.slice(2).split("=")[0] as string;
  return name.length >= 2 && names.some((n) => n.startsWith(name));
}

/** True for a recursive flag, including the long option's unambiguous abbreviations (`--rec`, `--recur`). */
function isRecursiveFlag(a: string): boolean {
  return /^-[A-Za-z]*R/.test(a) || (a.startsWith("--rec") && "--recursive".startsWith(a));
}

/** The words of a permission program that name what it changes: not its flags, its mode or its entry. */
function permissionPaths(program: string, args: readonly string[]): string[] {
  const words = args.filter((a) => !a.startsWith("-") || a === "-");
  if (program === "chmod") return args.some((a) => a.startsWith("--reference")) ? words : words.slice(1);
  if (program === "chattr") return words.filter((a) => !/^[+=]/.test(a));
  return words.filter((a) => !a.includes(":"));
}

/** True when the invocation changes permissions on a tree that holds a read-only toolbox path, without naming that path: a recursive
 *  `chmod`, `chattr` or `setfacl` over a directory above it, or a `find` that runs one over such a directory. A path inside the tree is
 *  refused already by {@link touchesProhibitedPath}; only a run-time-built path escapes this, which the docs state. */
export function widensLockedPaths(inv: Invocation, world: PathWorld = liveWorld()): boolean {
  const target = unwrapped(inv) ?? inv;
  if (target !== inv && widensLockedPaths(target, world)) return true;
  let program = target.program;
  let args = target.args;
  // Behind xargs the paths come from standard input, which the guard cannot read: a write-granting permission change is refused whole,
  // also when a shell is given the command as text.
  if (program !== null && target.wrappers.includes("xargs")) {
    if (PERMISSION_TOOLS.has(program)) return grantsWrite(program, args);
    if (SHELL_PROGRAMS.test(program) && args.some((x) => NAMES_PERMISSION_TOOL.test(x))) return true;
  }
  // The parser tags a wrapper's value option as the program (`timeout --signal KILL 5 chmod` reads as program `5`), so a tagged wrapper counts too.
  const wrapped = program !== null && !PERMISSION_TOOLS.has(program) && program !== "find" && target.wrappers.length > 0;
  if (program !== null && (WIDEN_WRAPPERS.test(program) || wrapped)) {
    // A command given to the wrapper as one text word (`su -c 'chmod ...'`, `parallel 'chmod ...'`) is a shell command that names the tool.
    if (args.some((a, i) => /\s/.test(a) && NAMES_PERMISSION_TOOL.test(a) && (/^-[A-Za-z]*c$/.test(args[i - 1] ?? "") || program === "parallel" || program === "watch"))) return true;
    // Whatever options the wrapper takes first, the permission tool (or find) is the first word that names one.
    const at = args.findIndex((a) => PERMISSION_TOOLS.has(posix.basename(a)) || posix.basename(a) === "find");
    if (at === -1) return false;
    const inner = posix.basename(args[at] as string);
    const fromInput = program === "parallel";
    program = inner;
    args = args.slice(at + 1);
    if (fromInput && PERMISSION_TOOLS.has(program)) return grantsWrite(program, args);
  }
  if (program === null) return false;
  const cwd = invocationCwd(inv, world);
  const { dirs, files } = zones(world);
  const reaches = (segs: string[]): boolean =>
    [...dirs, ...files].some((z) => inZone(segs, z, false) || (segs.length < z.segments.length && segs.every((s, i) => segmentMatches(s, z.segments[i] as string))));
  const over = (words: readonly string[]): boolean =>
    words.some((word) =>
      (braceSpellings(word) ?? [word]).some((spelling) => {
        const path = absolute(spelling, cwd, world);
        if (path === null) return false;
        const real = GLOB.test(path) ? null : resolved(path, world);
        return [path, real].some((p) => p !== null && reaches(p.split("/").filter((s) => s !== "")));
      }),
    );
  // The toolbox root directory itself, or one of its direct entries outside the writable runtime directories: granting write there
  // reopens the locked root, with or without a recursive flag. A glob in the entry's name may match any entry, so it counts.
  const toolRoots = toolboxRoots(world);
  const onRoot = (words: readonly string[]): boolean =>
    words.some((word) =>
      (braceSpellings(word) ?? [word]).some((spelling) => {
        const path = absolute(spelling, cwd, world);
        if (path === null) return false;
        const real = GLOB.test(path) ? null : resolved(path, world);
        return [path, real].some((p) => {
          if (p === null) return false;
          const segs = p.split("/").filter((s) => s !== "");
          return [...toolRoots].some((root) => {
            const base = root.split("/").filter((s) => s !== "");
            if (segs.length < base.length || segs.length > base.length + 1 || !base.every((s, i) => s === segs[i])) return false;
            return segs.length === base.length || !ROOT_RUNTIME_DIRS.includes(segs[segs.length - 1] as string);
          });
        });
      }),
    );
  if (PERMISSION_TOOLS.has(program)) {
    if (!grantsWrite(program, args)) return false;
    const words = permissionPaths(program, args);
    if (onRoot(words)) return true;
    return args.some(isRecursiveFlag) && over(words);
  }
  if (program !== "find") return false;
  // The roots follow find's leading options (`-H`, `-L`, `-P`, `-O<n>`, `-D <opts>`) and precede its first expression.
  let first = 0;
  while (first < args.length) {
    const a = args[first] as string;
    if (/^-(H|L|P|O\d*)$/.test(a)) first++;
    else if (a === "-D") first += 2;
    else break;
  }
  const roots: string[] = [];
  for (const a of args.slice(first)) {
    if (a.startsWith("-") || a === "!" || a === "(") break;
    roots.push(a);
  }
  // Every -exec command is scanned whole, up to its `;` or `+`: the permission tool may sit behind any wrapper and any wrapper
  // option (`sudo -u root`, `timeout 5`, `env -u X`), so the first word that names one is taken as the command.
  const runs = args.some((a, i) => {
    if (!/^-(exec|execdir|ok|okdir)$/.test(a)) return false;
    const rest = args.slice(i + 1);
    const end = rest.findIndex((x) => x === ";" || x === "\\;" || x === "+");
    const words = end === -1 ? rest : rest.slice(0, end);
    return words.some((w, j) => {
      if (/\s/.test(w) && NAMES_PERMISSION_TOOL.test(w) && /^-[A-Za-z]*c$/.test(words[j - 1] ?? "")) return true;
      const cmd = posix.basename(w);
      if (PERMISSION_TOOLS.has(cmd)) return grantsWrite(cmd, words.slice(j + 1));
      return SHELL_PROGRAMS.test(cmd) && words.slice(j + 1).some((x) => NAMES_PERMISSION_TOOL.test(x));
    });
  });
  return runs && over(roots.length === 0 ? ["."] : roots);
}

/** True when the command, run from the invocation's directory, names a prohibited path in a way only a reader or a runner may.
 *  A redirection that writes onto one is refused for every program. */
export function touchesProhibitedPath(inv: Invocation, world: PathWorld = liveWorld()): boolean {
  const cwd = invocationCwd(inv, world);
  const named = (word: string): boolean => namesProhibitedPath(word, cwd, world);
  if (inv.redirects.some((r) => !INPUT_REDIRECT.test(r) && !FD_REDIRECT.test(r) && namesProhibitedPath(r.replace(REDIRECT_OPERATOR, ""), cwd, world, "written"))) return true;
  const target = unwrapped(inv) ?? inv;
  if (target !== inv && touchesProhibitedPath(target, world)) return true;
  if (target.program !== null && (RUNNERS.has(target.program) || isWorkspaceTool(target.program))) return false;
  if (reads(target)) return false;
  // A word the guard cannot resolve, given to a program that is not a reader, inside a prohibited directory: it could name anything there.
  if (named(".") && target.args.some((a) => /[$`]/.test(withVars(a, world.vars)))) return true;
  return target.args.some((a) => named(a) || (/[\s"'(){};<>|:]/.test(a) && !/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(a) && a.split(/[\s"'(){};<>|,:]+/).some((w) => w !== "" && namesProhibitedPath(w, cwd, world, "part"))));
}
