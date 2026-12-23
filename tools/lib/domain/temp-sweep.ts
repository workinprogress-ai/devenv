// temp-sweep.ts — remove what programs left behind in the shared temp directories, and nothing that is still in use.
//
// /tmp is held in memory in the dev container and /var/tmp outlives a restart, so leftovers cost RAM in one and disk in
// the other. The sweep runs unattended next to VS Code, Docker, X11 and the agents, so every doubt keeps the entry:
// decide() is the whole policy, a pure function over the facts examine() and readUse() collect.
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, readlinkSync, type Stats } from "node:fs";
import { join, relative } from "node:path";
import { removeTree } from "../core/temp-dir.ts";

/** boot: remove what predates this container start. idle: remove what was not written or changed for IDLE_MS. Reading a
 * file does not reliably count: the file systems record it at most once a day, or not at all. */
export type SweepMode = "boot" | "idle";

export const SWEEP_DIRS: readonly string[] = ["/tmp", "/var/tmp"];
export const IDLE_MS = 6 * 60 * 60 * 1000;
/** How old a picture of the running processes may be when something is removed on its strength. */
const SNAPSHOT_MS = 3_000;
/** The kernel's boot time is rounded to seconds, so an entry this close to the start counts as newer. */
const BOOT_SLACK_MS = 5_000;

/** Entries that are never removed: sockets and locks other programs look up by name, and the logs of this container's own services. */
const ALWAYS_KEEP: readonly RegExp[] = [
  /^\.(X11|ICE|XIM|font|Test)-unix$/,
  /^\.X\d+-lock$/,
  /^dbus-/,
  /^systemd-private-/,
  /^vscode-/,
  /^vscd-/,
  /^dockerd\.log$/,
  /^session-reaper\.log$/,
  /^runc-heal\.(log|lock)$/,
];

/**
 * Programs that keep a directory for as long as they run without holding a file open in it (a resumed Claude session
 * keeps an old one). While one runs, the hourly sweep leaves its entries to the next container start.
 */
const HOLDERS: readonly { entry: RegExp; command: RegExp }[] = [
  { entry: /^(claude-|cc-|mcp-)/, command: /(^|\/)claude(\s|$)|claude-code/ },
  { entry: /^(devcontainers-|VSLiveshare|gitkraken)/, command: /vscode-server/ },
];

/** Claude Code keeps every session of a user in one claude-<uid> directory; each session is judged on its own. */
const CLAUDE_ROOT = /^claude-\d+$/;

/** What the file system says about one entry. */
export interface EntryFacts {
  /** Every directory in it, and the entry itself, belong to the current user. */
  owned: boolean;
  /** The latest moment anything in it was written, changed or (files only) read. */
  newestMs: number;
  /** It is, or holds, a socket or a named pipe. */
  hasSocket: boolean;
  /** Part of it could not be examined. */
  unreadable: boolean;
  bytes: number;
}

export interface SweepContext {
  mode: SweepMode;
  nowMs: number;
  bootMs: number;
  /** Whether the program that keeps entries of this name is running. */
  holderRunning(name: string): boolean;
  /** Whether a running process uses the path. */
  inUse(path: string): boolean;
}

export interface Verdict {
  remove: boolean;
  reason: string;
}

const keep = (reason: string): Verdict => ({ remove: false, reason });

/** Keep or remove one entry. `name` is the name directly under the swept directory, also for a session inside claude-<uid>. */
export function decide(name: string, path: string, facts: EntryFacts, ctx: SweepContext): Verdict {
  if (ALWAYS_KEEP.some((re) => re.test(name))) return keep("kept by name");
  if (facts.unreadable) return keep("cannot be examined");
  if (!facts.owned) return keep("belongs to another user");
  if (ctx.mode === "boot") {
    if (facts.newestMs >= ctx.bootMs - BOOT_SLACK_MS) return keep("newer than this container start");
  } else {
    if (ctx.nowMs - facts.newestMs < IDLE_MS) return keep("touched recently");
    if (facts.hasSocket) return keep("holds a socket or pipe");
    if (ctx.holderRunning(name)) return keep("its program is still running");
  }
  if (ctx.inUse(path)) return keep("in use by a running process");
  return { remove: true, reason: ctx.mode === "boot" ? "older than this container start" : "not written for 6 hours" };
}

/** Collect the facts about an entry without following symbolic links. Reads metadata only. */
export function examine(path: string, uid: number): EntryFacts {
  const facts: EntryFacts = { owned: true, newestMs: 0, hasSocket: false, unreadable: false, bytes: 0 };
  const visit = (p: string, top: boolean): void => {
    let st: Stats;
    try {
      st = lstatSync(p);
    } catch {
      facts.unreadable = true;
      return;
    }
    // An unpacked archive restores old modification times; the change time says when the file really arrived. Listing a
    // directory updates its access time, so only a file's counts.
    facts.newestMs = Math.max(facts.newestMs, st.mtimeMs, st.ctimeMs, st.isDirectory() ? 0 : st.atimeMs);
    facts.bytes += st.blocks * 512;
    if (st.isSocket() || st.isFIFO()) facts.hasSocket = true;
    // Someone else's file can be removed from a directory of ours; the content of someone else's directory cannot.
    if ((top || st.isDirectory()) && st.uid !== uid) {
      facts.owned = false;
      return;
    }
    if (!st.isDirectory()) return;
    let names: string[];
    try {
      names = readdirSync(p);
    } catch {
      facts.unreadable = true;
      return;
    }
    for (const name of names) visit(join(p, name), false);
  };
  visit(path, true);
  return facts;
}

/** What the running processes say: which paths they use, and which of the programs in HOLDERS run. */
export interface ProcessUse {
  bootMs: number;
  inUse(path: string): boolean;
  holderRunning(name: string): boolean;
}

interface Mount {
  device: string;
  root: string;
  point: string;
}

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
const readLink = (path: string): string | null => {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
};
const namesIn = (path: string): string[] => {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
};
const within = (path: string, dir: string): boolean => path === dir || path.startsWith(dir === "/" ? "/" : `${dir}/`);

/** mountinfo escapes space, tab, newline and backslash as octal. */
const unescapeMount = (s: string): string => s.replace(/\\([0-7]{3})/g, (_m, o: string) => String.fromCharCode(Number.parseInt(o, 8)));

function parseMounts(text: string): Mount[] {
  return text
    .split("\n")
    .map((line) => line.split(" "))
    .filter((f) => f.length > 5)
    .map((f) => ({ device: f[2] ?? "", root: unescapeMount(f[3] ?? ""), point: unescapeMount(f[4] ?? "") }));
}

/** A process's start in clock ticks after boot: field 22 of its stat line, counted after the parenthesised command name. */
export function startTicks(stat: string): number | null {
  const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
  return Number.isFinite(ticks) ? ticks : null;
}

/**
 * The open files, working directories, programs and mapped files of every process, root's included, one
 * "link<TAB>target" per line. Empty where sudo is missing or would ask for a password; null when the list was cut short.
 */
export function sudoLinks(run: typeof spawnSync = spawnSync): string | null {
  const which = ["(", "-path", "/proc/[0-9]*/fd/*", "-o", "-path", "/proc/[0-9]*/map_files/*", "-o", "-path", "/proc/[0-9]*/cwd", "-o", "-path", "/proc/[0-9]*/exe", ")"];
  const r = run("sudo", ["-n", "find", "/proc", "-maxdepth", "3", "-type", "l", ...which, "-printf", "%p\\t%l\\n"], { cwd: "/", encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30_000 });
  // find also fails for processes that end while it reads; what it printed still counts.
  const failure = (r.error as NodeJS.ErrnoException | undefined)?.code;
  if ((failure !== undefined && failure !== "ENOENT") || r.signal !== null) return null;
  return String(r.stdout ?? "");
}

/**
 * Read the running processes, or null when they cannot be read at all; the sweep then removes nothing.
 *
 * A user reads the open files of their own processes only, so those of root's and other processes are listed through
 * sudo. Without password-less sudo they stay unread, as do processes that hide from it: mounts (readable for every
 * process), command lines, sockets and age are what still protect their entries.
 */
export function readUse(proc = "/proc", selfPid = process.pid, elevated: () => string | null = proc === "/proc" ? () => sudoLinks() : () => ""): ProcessUse | null {
  const btime = Number(/^btime (\d+)$/m.exec(read(join(proc, "stat")))?.[1]);
  const pids = namesIn(proc).filter((n) => /^\d+$/.test(n));
  const initTicks = startTicks(read(join(proc, "1", "stat")));
  if (!Number.isFinite(btime) || initTicks === null || pids.length === 0) return null;
  // Linux reports process times in hundredths of a second on every architecture.
  const toMs = (ticks: number): number => btime * 1000 + ticks * 10;

  const paths = new Set<string>();
  const texts: string[] = [];
  const mounts = new Map<string, Mount>();
  const running = HOLDERS.map(() => false);
  for (const pid of pids) {
    const dir = join(proc, pid);
    for (const m of parseMounts(read(join(dir, "mountinfo")))) mounts.set(`${m.device} ${m.root}`, m);
    if (Number(pid) === selfPid) continue;
    for (const link of ["cwd", "exe", "root", ...namesIn(join(dir, "fd")).map((fd) => join("fd", fd))]) {
      const target = readLink(join(dir, link));
      if (target !== null && target.startsWith("/")) paths.add(target.replace(/ \(deleted\)$/, ""));
    }
    for (const line of read(join(dir, "maps")).split("\n")) {
      const at = line.indexOf("/");
      if (at !== -1) paths.add(line.slice(at).replace(/ \(deleted\)$/, ""));
    }
    const command = read(join(dir, "cmdline")).replaceAll("\0", " ");
    // A path a process was given, as an argument or in its environment, may be opened again at any time.
    texts.push(`${command}\n${read(join(dir, "environ")).replaceAll("\0", "\n")}`);
    HOLDERS.forEach((h, i) => {
      if (h.command.test(command)) running[i] = true;
    });
  }
  const others = elevated();
  // Half a list would read as "nothing else is in use".
  if (others === null) return null;
  for (const line of others.split("\n")) {
    const [link = "", target = ""] = line.split("\t");
    if (target.startsWith("/") && !link.startsWith(`${join(proc, String(selfPid))}/`)) paths.add(target.replace(/ \(deleted\)$/, ""));
  }

  const own = parseMounts(read(join(proc, String(selfPid), "mountinfo")));
  for (const m of own) paths.add(m.point);
  const used = [...paths];
  const all = [...mounts.values()];

  return {
    bootMs: toMs(initTicks),
    holderRunning: (name) => HOLDERS.some((h, i) => running[i] === true && h.entry.test(name)),
    inUse(path) {
      if (used.some((p) => within(p, path))) return true;
      if (texts.some((t) => mentions(t, path))) return true;
      // The same place as another mount names it: its path from the root of the file system it lives on.
      const home = own.filter((m) => within(path, m.point)).sort((a, b) => b.point.length - a.point.length)[0];
      if (home === undefined) return false;
      const source = join(home.root, relative(home.point, path));
      return all.some((m) => m.device === home.device && within(m.root, source));
    },
  };
}

/** Whether the text names the path itself or something inside it, not merely a longer name that starts the same. */
function mentions(text: string, path: string): boolean {
  for (let at = text.indexOf(path); at !== -1; at = text.indexOf(path, at + 1)) {
    if (!/[\w.-]/.test(text[at + path.length] ?? "")) return true;
  }
  return false;
}

export interface SweptEntry extends Verdict {
  path: string;
  bytes: number;
  /** Set when a removal was tried and failed. */
  error?: string;
}

const isDirectory = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** The entries of a directory that are judged one by one: its own, and the sessions inside claude-<uid>. */
function units(dir: string): { name: string; path: string }[] {
  return namesIn(dir).flatMap((name) => {
    const path = join(dir, name);
    // Only a real directory is looked into: a link would lead out of the swept directory.
    if (!CLAUDE_ROOT.test(name) || !isDirectory(path)) return [{ name, path }];
    return namesIn(path).flatMap((group) => {
      const inner = join(path, group);
      if (!isDirectory(inner)) return [];
      return namesIn(inner).map((session) => ({ name, path: join(inner, session) }));
    });
  });
}

/**
 * Sweep one directory. With dryRun nothing is removed; the verdicts are the same. Programs keep starting while a sweep
 * runs, so with refresh each removal is decided again on a picture of the processes at most SNAPSHOT_MS old.
 */
export function sweepDir(dir: string, uid: number, ctx: SweepContext, dryRun: boolean, refresh?: () => ProcessUse | null): SweptEntry[] {
  let latest: SweepContext | null = ctx;
  let takenAt = -Infinity;
  return units(dir).map(({ name, path }) => {
    const facts = examine(path, uid);
    const verdict = decide(name, path, facts, ctx);
    const entry: SweptEntry = { path, bytes: facts.bytes, ...verdict };
    if (!verdict.remove || dryRun) return entry;
    if (refresh !== undefined) {
      if (Date.now() - takenAt > SNAPSHOT_MS) {
        const use = refresh();
        latest = use === null ? null : { ...ctx, ...use };
        takenAt = Date.now();
      }
      if (latest === null) return { ...entry, ...keep("the running processes cannot be read") };
      const again = decide(name, path, examine(path, uid), latest);
      if (!again.remove) return { ...entry, ...again };
    }
    try {
      removeTree(path);
    } catch (err) {
      entry.error = (err as Error).message;
    }
    return entry;
  });
}
