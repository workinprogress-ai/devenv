// prohibited-paths.ts — the paths an agent command may not write, and what a command writes.
//
// The guard stops accidents, not a session that is set on getting round it (the agent holds root in
// its container), and it lets a command through when it is unsure. So a command is refused only for a
// file it plainly writes: the target of a redirection, or a word that a program known to write takes
// as the file it writes, moves or removes. A program no list has met, a word that cannot be resolved,
// and a path inside a longer text are not judged.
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
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { enclosingToolboxRoot, ROOT_LOCKED_DIRS, ROOT_RUNTIME_DIRS } from "../lib/domain/guard-lock-set.ts";
import { globRegExp } from "./grants.ts";
import { braceSpellings } from "./unlisted.ts";
import { expandVars, type Invocation, type Vars } from "./parse.ts";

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
  /** The variables in force where the judged command runs (`d=tools/guard; rm -r $d`); each invocation carries its own. */
  vars?: Vars | undefined;
}

const NO_VARS: Vars = new Map();

export const liveWorld = (startDir?: string): PathWorld => ({ startDir: startDir ?? process.cwd(), realpath: (p) => realpathSync(p), env: process.env });

/** The checkout this engine runs from. */
const TOOLBOX = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Programs that write, move or remove every file they are given.
const WRITERS: ReadonlySet<string> = new Set([
  "rm", "rmdir", "unlink", "shred", "mv", "tee", "truncate", "touch", "mkdir", "chmod", "chown", "chgrp", "chattr", "setfacl", "patch",
  "sponge", "rename", "gzip", "bzip2", "xz", "gunzip", "ed", "ex", "vi", "vim", "nvim", "nano", "emacs",
]);
/** Programs that write only their destination; their sources are read. */
export const COPIERS: ReadonlySet<string> = new Set(["cp", "scp", "rsync", "install", "ln"]);
// Programs that edit the files they are given only when one of these arguments says so.
const IN_PLACE: Record<string, RegExp> = { perl: /^-[pnlaw0-7]*i/, ruby: /^-[pnlaw0-7]*i/, awk: /^(-i)?inplace$/, gawk: /^(-i)?inplace$/, yq: /^(-i|--inplace)$/ };
// The options, short letters and long names, whose value is a file or folder the program writes.
const OUTPUT_OPTIONS: Record<string, { short: string; long: string[] }> = {
  curl: { short: "o", long: ["output", "output-dir"] },
  wget: { short: "OP", long: ["output-document", "directory-prefix"] },
  sort: { short: "o", long: ["output"] },
  shuf: { short: "o", long: ["output"] },
  iconv: { short: "o", long: ["output"] },
  tree: { short: "o", long: ["output"] },
  eslint: { short: "o", long: ["output-file"] },
  git: { short: "", long: ["output"] },
  unzip: { short: "d", long: [] },
};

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
function isRootEntry(segs: string[], roots: ReadonlySet<string>, explicit: boolean): boolean {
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

/** The absolute paths a word may name, one for each value its variables may hold; none when it holds one the guard cannot
 *  resolve, and null when its variables have too many values to try. */
function absolutes(word: string, cwd: string | null | undefined, world: PathWorld): string[] | null {
  return expandVars(word, world.vars ?? NO_VARS)?.map((w) => absolute(w, cwd, world)).filter((p) => p !== null) ?? null;
}

/** A word as an absolute path, or null when it holds a variable or substitution the guard cannot resolve. */
function absolute(word: string, cwd: string | null | undefined, world: PathWorld): string | null {
  const env = world.env;
  let w = word;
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

/** True when a word names a prohibited path, read the way the shell reads it from `cwd`. A word with too many spellings or values to
 *  try is not judged, beyond the folder written before its braces. `redirected` marks the target of a redirection. */
export function namesProhibitedPath(word: string, cwd: string | null | undefined, world: PathWorld = liveWorld(), redirected = false): boolean {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(word)) return false;
  // `of=path`, `--output=path`, and a short flag with its value attached (`-ttools/guard`).
  const value = /^-{0,2}[A-Za-z][A-Za-z-]*=(.+)$/s.exec(word)?.[1] ?? word;
  const attached = /^-[A-Za-z](.+)$/s.exec(value)?.[1];
  if (attached !== undefined && !value.startsWith("--") && namesProhibitedPath(attached, cwd, world, redirected)) return true;
  const spellings = braceSpellings(value) ?? [value.slice(0, value.indexOf("{"))].filter((lead) => lead !== "");
  const { dirs, files } = zones(world);
  const roots = toolboxRoots(world);
  const judge = (segs: string[]): boolean => dirs.some((z) => inZone(segs, z, false)) || files.some((z) => inZone(segs, z, true)) || isSettingsFile(segs) || isRootEntry(segs, roots, redirected || value.includes("/"));
  for (const spelling of spellings) {
    for (const path of absolutes(spelling, cwd, world) ?? []) {
      if (judge(path.split("/").filter((s) => s !== ""))) return true;
      if (GLOB.test(path)) continue;
      const real = resolved(path, world);
      if (real !== null && real !== path && judge(real.split("/").filter((s) => s !== ""))) return true;
    }
  }
  return false;
}

/** Collects the files a sed script writes with `w` or `W` (also as a flag of `s`) into `writes`, up to the first part that cannot
 *  be read with certainty. A path the script only searches for or inserts is not among them. */
function readSedScript(script: string, writes: string[]): void {
  // An expansion the guard cannot resolve could hold any command.
  if (/\$[A-Za-z_{(]|`/.test(script)) return;
  let i = 0;
  const skip = (re: RegExp): void => {
    while (i < script.length && re.test(script[i] as string)) i++;
  };
  const toLineEnd = (): string => {
    const from = i;
    while (i < script.length && script[i] !== "\n") i++;
    return script.slice(from, i);
  };
  // One part of `/re/`, `s/re/text/` or `y/abc/xyz/`, up to its delimiter. Inside a bracket expression the delimiter is plain
  // text to some seds and the end to others, so a bracket that holds one is not read.
  const part = (delimiter: string, regex: boolean): boolean => {
    while (i < script.length && script[i] !== delimiter) {
      if (script[i] === "\n") return false;
      if (script[i] === "\\") i++;
      else if (regex && script[i] === "[") {
        const bracket = /^\[\^?\]?(?:\[[:.=][^\]]*\]|[^\]])*\]/.exec(script.slice(i))?.[0];
        if (bracket === undefined || bracket.includes(delimiter) || bracket.includes("\n")) return false;
        i += bracket.length - 1;
      }
      i++;
    }
    return i++ < script.length;
  };
  const delimiterAt = (): string | null => {
    const d = script[i++];
    return d === undefined || d === "\n" || d === "\\" ? null : d;
  };
  const address = (): boolean => {
    if (script[i] === "/" || script[i] === "\\") {
      if (script[i] === "\\") i++;
      const d = delimiterAt();
      if (d === null || !part(d, true)) return false;
      skip(/[IM]/);
    } else if (script[i] === "$") i++;
    else skip(/[0-9~+]/);
    skip(/[ \t]/);
    return true;
  };
  const write = (): boolean => {
    skip(/[ \t]/);
    const file = toLineEnd();
    writes.push(file);
    return file !== "";
  };
  for (;;) {
    skip(/[\s;]/);
    if (i >= script.length) return;
    if (!address()) return;
    if (script[i] === ",") {
      i++;
      skip(/[ \t]/);
      if (!address()) return;
    }
    skip(/[ \t!]/);
    const command = script[i++];
    if (command === undefined) return;
    if (command === "{") continue;
    if (command === "#" || command === "r" || command === "R") {
      toLineEnd();
      continue;
    }
    if (command === "a" || command === "i" || command === "c") {
      // The text runs to a line break that no backslash continues.
      for (; i < script.length && script[i] !== "\n"; i++) if (script[i] === "\\") i++;
      continue;
    }
    if (command === "w" || command === "W") {
      if (!write()) return;
      continue;
    }
    if (command === "s" || command === "y") {
      const d = delimiterAt();
      if (d === null || !part(d, command === "s") || !part(d, false)) return;
      if (command === "s") {
        skip(/[gpiIMm0-9]/);
        if (script[i] === "w") {
          i++;
          if (!write()) return;
          continue;
        }
      }
    } else if (/[:btT]/.test(command)) {
      skip(/[ \t]/);
      skip(/[^\s;]/);
    } else if (/[lLqQ]/.test(command)) skip(/[ \t0-9]/);
    else if (!/[=dDgGhHnNpPxzF}]/.test(command)) return;
    skip(/[ \t]/);
    if (i < script.length && !/[;\n}#]/.test(script[i] as string)) return;
  }
}

/** The files a sed command line writes: those it edits in place, and those its script writes. */
function sedWrites(args: readonly string[], vars: Vars): string[] {
  let inPlace = false;
  let scripted = false;
  const scripts: string[] = [];
  const files: string[] = [];
  const writes: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--") {
      files.push(...args.slice(i + 1));
      break;
    }
    if (!a.startsWith("-") || a === "-") {
      files.push(a);
      continue;
    }
    // `-i` and `-e` may end a cluster of short flags; what follows `-i` is a suffix, and one with a `/` names the backup's folder.
    const suffix = /^(?:-[nrEsuz]*i|--in-place=?)(.*)$/s.exec(a)?.[1];
    const script = /^(?:-[nrEsuz]*e|--expression(?:=|$))(.*)$/s.exec(a)?.[1];
    if (suffix !== undefined) {
      inPlace = true;
      if (suffix.includes("/")) writes.push(suffix);
    } else if (script !== undefined) scripts.push(script !== "" ? script : (args[++i] ?? ""));
    else if (/^(-[nrEsuz]*f|--file)$/.test(a)) i++;
    if (/^(-[nrEsuz]*f|--file)/.test(a)) scripted = true;
  }
  if (scripts.length === 0 && !scripted) scripts.push(files.shift() ?? "");
  for (const reading of expandVars(scripts.join("\n"), vars) ?? []) readSedScript(reading, writes);
  return inPlace ? [...writes, ...files] : writes;
}

/** The words a copy, link or install writes: the argument of `-t`/`--target-directory`, else the last word that is not a flag. */
function destinations(program: string, args: readonly string[]): string[] {
  // `-t` is the target directory for cp, install and ln; for rsync it preserves times.
  const named = optionValues(args, program === "rsync" ? "" : "t", ["target-directory"]);
  return named.length > 0 ? named : args.filter((a) => !a.startsWith("-")).slice(-1);
}

/** The values given to options: a short letter's attached to it or as the next word (`-o f`, `-of`, `-so f`), a long one's after `=` or as the next word. */
function optionValues(args: readonly string[], short: string, long: readonly string[]): string[] {
  const shortForm = short === "" ? null : new RegExp(`^-[A-Za-z]*?[${short}](.*)$`, "s");
  const out: string[] = [];
  args.forEach((a, i) => {
    const [name, ...rest] = a.slice(2).split("=");
    const value = !a.startsWith("--") ? shortForm?.exec(a)?.[1] : long.includes(name as string) ? rest.join("=") : undefined;
    if (value !== undefined) out.push(value !== "" ? value : (args[i + 1] ?? ""));
  });
  return out.filter((v) => v !== "");
}

/** What a tar command line writes: the folder it extracts into, or the archive it makes. */
function tarWrites(args: readonly string[]): string[] {
  // The first word may be a cluster of flags without a dash (`tar xf a`).
  const flags = args.map((a, i) => (i === 0 && /^[A-Za-z]+$/.test(a) ? `-${a}` : a));
  if (flags.some((a) => /^(-[A-Za-z]*x|--(extract|get)$)/.test(a))) return optionValues(flags, "C", ["directory"]);
  if (flags.some((a) => /^(-[A-Za-z]*[cru]|--(create|append|update)$)/.test(a))) return optionValues(flags, "f", ["file"]);
  return [];
}

/** The arguments that name a file the program is known to write, move or remove; none for a program that is not known to. */
function writtenArgs(inv: Invocation): string[] {
  const { program, args } = inv;
  if (program === null) return [];
  if (program === "sed") return sedWrites(args, inv.vars);
  if (program === "mv") return [...args, ...destinations(program, args)];
  if (COPIERS.has(program)) return destinations(program, args);
  if (program === "zip") return args.filter((a) => !a.startsWith("-")).slice(0, 1);
  if (program === "dd") return args.filter((a) => a.startsWith("of=")).map((a) => a.slice("of=".length));
  if (program === "tar") return tarWrites(args);
  if (program === "find") {
    const roots = args.slice(0, args.findIndex((a) => a.startsWith("-") || a === "(" || a === "!"));
    return [...(args.includes("-delete") ? roots : []), ...args.filter((_, i) => /^-(fprint0?|fprintf|fls)$/.test(args[i - 1] ?? ""))];
  }
  // A compressor that writes to standard output leaves its file alone.
  if (/^(gzip|gunzip|bzip2|xz)$/.test(program) && args.some((a) => /^(-[A-Za-z0-9]*[clt]|--(stdout|to-stdout|list|test))/.test(a))) return [];
  if (WRITERS.has(program) || (IN_PLACE[program] !== undefined && args.some((a) => IN_PLACE[program]?.test(a)))) return [...args];
  const output = OUTPUT_OPTIONS[program];
  return output === undefined ? [] : optionValues(args, output.short, output.long);
}

/** The targets of the redirections that write. */
const redirectTargets = (inv: Invocation): string[] => inv.redirects.filter((r) => !INPUT_REDIRECT.test(r) && !FD_REDIRECT.test(r)).map((r) => r.replace(REDIRECT_OPERATOR, ""));

/** Every word that plainly names a file the command writes, moves or removes. */
export const writtenWords = (inv: Invocation): string[] => [...redirectTargets(inv), ...writtenArgs(inv)];

/** The directory a relative word is read from: the session's own when no `cd` came first, the `cd` target when it is known (a relative
 *  target of an earlier unresolvable start is read from the session's directory), and `undefined` when it holds a variable or is `-`. */
function invocationCwd(inv: Invocation, world: PathWorld): string | null | undefined {
  if (inv.cwd === null) return null;
  // A `cd` to a relative path is read from the directory the session started in.
  if (inv.cwd.path !== undefined) return posix.isAbsolute(inv.cwd.path) ? inv.cwd.path : posix.normalize(`${world.startDir}/${inv.cwd.path}`);
  const text = inv.cwd.text;
  if (text === undefined || text === "-") return undefined;
  return absolute(text, null, world) ?? undefined;
}

const PERMISSION_TOOLS = new Set(["chmod", "chattr", "setfacl"]);
// Programs that run the command after their own options, which may take values (`sudo -u root`, `timeout 5`, `chrt 10`).
const WIDEN_WRAPPERS = /^(sudo|doas|su|runuser|setpriv|env|nice|nohup|timeout|stdbuf|command|exec|time|ionice|setsid|busybox|chrt|flock|taskset|unshare|nsenter|parallel|strace|ltrace|watch|script)$/;

/** Whether a permission program's arguments add write access: a `chmod` mode with a write bit or a copied class, an unlock of `chattr`
 *  (`-i`, `-a`), a `setfacl` entry with `w`. A mode that only removes bits, and a flag alone, grant nothing. */
function grantsWrite(program: string, args: readonly string[]): boolean {
  if (program === "chmod") {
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
 *  refused already by {@link prohibitedPathWord}; only a run-time-built path escapes this, which the docs state. */
export function widensLockedPaths(inv: Invocation, outer: PathWorld = liveWorld()): boolean {
  const world: PathWorld = { ...outer, vars: inv.vars };
  let program = inv.program;
  let args = inv.args;
  // The parser tags a wrapper's value option as the program (`timeout --signal KILL 5 chmod` reads as program `5`), so a tagged wrapper counts too.
  const wrapped = program !== null && !PERMISSION_TOOLS.has(program) && program !== "find" && inv.wrappers.length > 0;
  if (program !== null && (WIDEN_WRAPPERS.test(program) || wrapped)) {
    // Whatever options the wrapper takes first, the permission tool (or find) is the first word that names one.
    const at = args.findIndex((a) => PERMISSION_TOOLS.has(posix.basename(a)) || posix.basename(a) === "find");
    if (at === -1) return false;
    const inner = posix.basename(args[at] as string);
    program = inner;
    args = args.slice(at + 1);
  }
  if (program === null) return false;
  const cwd = invocationCwd(inv, world);
  const { dirs, files } = zones(world);
  const reaches = (segs: string[]): boolean =>
    [...dirs, ...files].some((z) => inZone(segs, z, false) || (segs.length < z.segments.length && segs.every((s, i) => segmentMatches(s, z.segments[i] as string))));
  // Each path a word may name, as spelled and with its links resolved; none when it has too many values to try.
  const settled = (word: string): string[] =>
    (braceSpellings(word) ?? [word])
      .flatMap((spelling) => absolutes(spelling, cwd, world) ?? [])
      .flatMap((path) => [path, GLOB.test(path) ? null : resolved(path, world)])
      .filter((p) => p !== null);
  const over = (words: readonly string[]): boolean =>
    words.some((word) =>
      settled(word).some((p) => reaches(p.split("/").filter((s) => s !== ""))),
    );
  // The toolbox root directory itself, or one of its direct entries outside the writable runtime directories: granting write there
  // reopens the locked root, with or without a recursive flag. A glob in the entry's name counts when it matches such an entry.
  const toolRoots = toolboxRoots(world);
  const onRoot = (words: readonly string[]): boolean =>
    words.some((word) =>
      settled(word).some((p) => {
        const segs = p.split("/").filter((s) => s !== "");
        return [...toolRoots].some((root) => {
          const base = root.split("/").filter((s) => s !== "");
          if (segs.length < base.length || segs.length > base.length + 1 || !base.every((s, i) => s === segs[i])) return false;
          if (segs.length === base.length) return true;
          const name = segs[segs.length - 1] as string;
          return (GLOB.test(name) ? readdirSync(root).filter((entry) => segmentMatches(name, entry)) : [name]).some((entry) => !ROOT_RUNTIME_DIRS.includes(entry));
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
      const cmd = posix.basename(w);
      return PERMISSION_TOOLS.has(cmd) && grantsWrite(cmd, words.slice(j + 1));
    });
  });
  return runs && over(roots.length === 0 ? ["."] : roots);
}

/** The word that names a prohibited path the command, run from the invocation's directory, plainly writes, with the program that
 *  writes it; null when there is none. */
export function prohibitedPathWord(inv: Invocation, outer: PathWorld = liveWorld()): { word: string; program: string | null } | null {
  // With no argument and no redirection it names nothing; a long command holds thousands of these.
  if (inv.args.length === 0 && inv.redirects.length === 0) return null;
  const world: PathWorld = { ...outer, vars: inv.vars };
  const cwd = invocationCwd(inv, world);
  const word = redirectTargets(inv).find((w) => namesProhibitedPath(w, cwd, world, true)) ?? writtenArgs(inv).find((w) => namesProhibitedPath(w, cwd, world));
  return word === undefined ? null : { word, program: inv.program };
}
