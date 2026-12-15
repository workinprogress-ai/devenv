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
// machine-managed imports `copilot/knowledge/` and `copilot/engineering/`,
// `docs/Skills.md` (the hardlink twin of the file under `copilot/skills/`), the guard's state
// directories under the config and state homes, the Copilot hooks directory, and a project
// `.claude/settings*.json` or `.github/copilot/settings*.json` anywhere (a project can switch the
// guard hook off with them). A literal path that exists is also judged by its real path, so a
// symbolic link to one is the file it points at.
//
// Node built-ins and the guard's own glob helper only: the engine loads this inside the guarded path.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
const INPUT_REDIRECT = /^\d*<(?![<>])/;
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

/** The zones in force: directories whose whole subtree is prohibited, and single files. */
function zones(world: PathWorld): { dirs: Zone[]; files: Zone[] } {
  const env = world.env;
  const home = env["HOME"] ?? homedir();
  const abs = (v: string | undefined, fallback: string): string => (v !== undefined && v.startsWith("/") ? v : fallback);
  const roots = new Set([TOOLBOX]);
  if (world.workspaceRoot !== undefined && world.workspaceRoot.startsWith("/")) roots.add(posix.normalize(world.workspaceRoot));
  const toolbox = env["DEVENV_TOOLBOX_ROOT"];
  if (toolbox !== undefined && toolbox.startsWith("/")) roots.add(posix.normalize(toolbox));
  const dirs: Zone[] = [];
  const files: Zone[] = [];
  for (const root of roots) {
    dirs.push(zoneOf(join(root, "tools"), ["cache", "custom"]), zoneOf(join(root, "copilot", "skills")), zoneOf(join(root, "copilot", "knowledge")), zoneOf(join(root, "copilot", "engineering")));
    files.push(zoneOf(join(root, "docs", "Skills.md")));
  }
  dirs.push(zoneOf(join(abs(env["XDG_CONFIG_HOME"], join(home, ".config")), "devenv")));
  dirs.push(zoneOf(join(abs(env["XDG_STATE_HOME"], join(home, ".local", "state")), "devenv")));
  dirs.push(zoneOf(join(abs(env["COPILOT_HOME"], join(home, ".copilot")), "hooks")));
  return { dirs, files };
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
export function namesProhibitedPath(word: string, cwd: string | null | undefined, world: PathWorld = liveWorld()): boolean {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(word)) return false;
  // `of=path`, `--output=path`, and a short flag with its value attached (`-ttools/guard`).
  const value = /^-{0,2}[A-Za-z][A-Za-z-]*=(.+)$/s.exec(word)?.[1] ?? word;
  const attached = /^-[A-Za-z](.+)$/s.exec(value)?.[1];
  if (attached !== undefined && !value.startsWith("--") && namesProhibitedPath(attached, cwd, world)) return true;
  const spellings = braceSpellings(value);
  if (spellings === null) return /(^|\/)(tools|skills|devenv|hooks|settings[^/]*\.json)(\/|$)/.test(value);
  const { dirs, files } = zones(world);
  // The guard's own folder is also recognised by its name, wherever it is rooted: a path built round the checkout (`/tmp/../tools/guard`) is still it.
  const lexical = (segs: string[]): boolean =>
    segs.some((s, i) => (s === "tools" && segs[i + 1] === "guard") || (s === ".copilot" && segs[i + 1] === "hooks") || (s === ".config" && segs[i + 1] === "devenv") || (s === ".local" && segs[i + 1] === "state" && segs[i + 2] === "devenv")) || segs[segs.length - 1] === "devenv-guard.json";
  const judge = (segs: string[]): boolean => dirs.some((z) => inZone(segs, z, false)) || files.some((z) => inZone(segs, z, true)) || isSettingsFile(segs) || lexical(segs);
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
  if (inv.cwd.path !== undefined) return inv.cwd.path;
  const text = inv.cwd.text;
  if (text === undefined || text === "-" || /[$`]/.test(text)) return undefined;
  return absolute(text, null, world) ?? undefined;
}

const PERMISSION_TOOLS = new Set(["chmod", "chattr", "setfacl"]);

/** Whether a permission program's arguments add write access: a `chmod` mode with a write bit or a copied class, an unlock of `chattr`
 *  (`-i`, `-a`), a `setfacl` entry with `w`. A mode that only removes bits, and a flag alone, grant nothing. */
function grantsWrite(program: string, args: readonly string[]): boolean {
  if (program === "chmod") {
    if (args.some((a) => a.startsWith("--reference"))) return true;
    return args.some((a) => {
      if (/^[0-7]{1,4}$/.test(a)) return [...a.slice(-3)].some((d) => (Number(d) & 2) !== 0);
      return !a.startsWith("--") && a.split(",").some((c) => {
        const m = /^[ugoa]*([-+=])([rwxXstugo]*)$/.exec(c);
        return m !== null && m[1] !== "-" && /[wugo]/.test(m[2] as string);
      });
    });
  }
  if (program === "chattr") return args.some((a) => /^[-=][A-Za-z]*[ia]/.test(a));
  return args.some((a) => /:[-rwxX]*w[-rwxX]*(,|$)/.test(a)) && args.some((a) => /^(-[A-Za-z]*[mMs]|--(modify|modify-file|set|set-file))$/.test(a));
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
  if (program === "sudo" || program === "doas") {
    const at = args.findIndex((a) => PERMISSION_TOOLS.has(a) || a === "find");
    if (at === -1) return false;
    program = args[at] as string;
    args = args.slice(at + 1);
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
  if (PERMISSION_TOOLS.has(program)) {
    if (!args.some((a) => /^-[A-Za-z]*R/.test(a) || a === "--recursive") || !grantsWrite(program, args)) return false;
    return over(permissionPaths(program, args));
  }
  if (program !== "find") return false;
  const roots: string[] = [];
  for (const a of args) {
    if (a.startsWith("-") || a === "!" || a === "(") break;
    roots.push(a);
  }
  const runs = args.some((a, i) => /^-(exec|execdir|ok|okdir)$/.test(a) && PERMISSION_TOOLS.has(args[i + 1] ?? "") && grantsWrite(args[i + 1] as string, args.slice(i + 2)));
  return runs && over(roots.length === 0 ? ["."] : roots);
}

/** True when the command, run from the invocation's directory, names a prohibited path in a way only a reader or a runner may.
 *  A redirection that writes onto one is refused for every program. */
export function touchesProhibitedPath(inv: Invocation, world: PathWorld = liveWorld()): boolean {
  const cwd = invocationCwd(inv, world);
  const named = (word: string): boolean => namesProhibitedPath(word, cwd, world);
  if (inv.redirects.some((r) => !INPUT_REDIRECT.test(r) && !FD_REDIRECT.test(r) && named(r.replace(REDIRECT_OPERATOR, "")))) return true;
  const target = unwrapped(inv) ?? inv;
  if (target !== inv && touchesProhibitedPath(target, world)) return true;
  if (target.program !== null && (RUNNERS.has(target.program) || isWorkspaceTool(target.program))) return false;
  if (reads(target)) return false;
  // A word the guard cannot resolve, given to a program that is not a reader, inside a prohibited directory: it could name anything there.
  if (named(".") && target.args.some((a) => /[$`]/.test(withVars(a, world.vars)))) return true;
  return target.args.some((a) => named(a) || (/[\s"'(){};<>|:]/.test(a) && !/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(a) && a.split(/[\s"'(){};<>|,:]+/).some((w) => w !== "" && named(w))));
}
