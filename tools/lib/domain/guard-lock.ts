// guard-lock.ts — the toolbox read-only lock: remove the write bits from the locked trees, give them back
// around a legitimate writer, and make writers take turns. The set itself is defined in guard-lock-set.ts;
// the lock tool, the setup step and every updater wrapper go through this module.
//
// This is a speed bump against accidents, not a barrier: the agent has root in the container.
//
// State lives in <root>/.runtime/guard-lock/, outside every locked tree:
//   writer.lock.d/   the writer lock, taken with an atomic mkdir; holder = "<pid> <started>"
//   user-unlocked    the time of the user's own unlock (epoch seconds); while it exists, writers leave the set open
import { constants as osConstants } from "node:os";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IMPORT_DIRS, lockPlan, lockSet, type LockPlanFs, type LockRoot, type LockRootFs } from "./guard-lock-set.ts";

/** Environment variable carrying the nesting token of the writer that holds the lock. */
export const HELD_ENV = "DEVENV_GUARD_LOCK_HELD";
/** Exit status for "the command succeeded but the relock was incomplete". */
export const EXIT_RELOCK_INCOMPLETE = 70;

export const POLL_MS = 200;
export const WRITER_WAIT_MS = 130_000;
export const STARTUP_WAIT_MS = 60_000;
/** A wait this long is announced; ordinary contention ends sooner and stays silent. */
export const NOTICE_AFTER_MS = 2_000;
/** How long a lock directory may stand with no holder file before it is treated as abandoned. */
const ABANDONED_LOCK_MS = 5_000;

/** The real file system the set and the root resolution read. */
export const realSetFs: LockPlanFs & LockRootFs = {
  listDirs(dir) {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      return [];
    }
  },
  listFiles(dir) {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => e.name);
    } catch {
      return [];
    }
  },
  exists: (path) => existsSync(path),
  realpath(path) {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  },
};

export function stateDir(root: string): string {
  return join(root, ".runtime", "guard-lock");
}
const lockDir = (root: string): string => join(stateDir(root), "writer.lock.d");
const holderFile = (root: string): string => join(lockDir(root), "holder");
const markerFile = (root: string): string => join(stateDir(root), "user-unlocked");

/** What was done to a set: how many entries changed, entries owned by someone else, and chmod failures. */
export interface Tally {
  changed: number;
  /** Entries the caller does not own (made through sudo): reported, left as they are. */
  foreign: string[];
  /** Entries that could not be changed for any other reason. */
  failed: string[];
}

type ModeFn = (mode: number) => number;
const lockMode: ModeFn = (m) => m & 0o7777 & ~0o222;
const unlockMode: ModeFn = (m) => (m & 0o7777) | 0o200;

function ownsEntry(uid: number | null, entryUid: number): boolean {
  return uid === null || uid === 0 || uid === entryUid;
}

/**
 * Visit every entry the lock plan covers: each file and directory in every locked tree (minus the excepted paths,
 * which are neither visited nor entered), then the shallow entries (the root directory and its files) one by one.
 * `group` names the tree an entry belongs to; the shallow entries share the root as their group. Symbolic links
 * are never followed or changed.
 */
function walkPlan(root: string, visit: (path: string, mode: number, uid: number, group: string) => void, failed: string[]): void {
  const plan = lockPlan(root, realSetFs);
  const skipped = new Set(plan.exceptions);
  const importRoots = IMPORT_DIRS.map((name) => join(root, "copilot", name));
  const walk = (path: string, isImportRoot: boolean, group: string): void => {
    if (skipped.has(path)) return;
    let st;
    try {
      st = lstatSync(path);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    visit(path, st.mode, st.uid, group);
    if (!st.isDirectory()) return;
    let names: string[];
    try {
      names = readdirSync(path);
    } catch (e) {
      failed.push(`${path}: ${(e as Error).message}`);
      return;
    }
    for (const name of names) {
      // An import is its own git checkout and writes its own metadata, so its .git stays out of the set.
      if (isImportRoot && name === ".git") continue;
      walk(join(path, name), false, group);
    }
  };
  for (const tree of plan.trees) walk(tree, importRoots.includes(tree), tree);
  for (const path of plan.shallow) {
    let st;
    try {
      st = lstatSync(path);
    } catch {
      continue;
    }
    if (!st.isSymbolicLink()) visit(path, st.mode, st.uid, root);
  }
}

function apply(root: string, mode: ModeFn): Tally {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const tally: Tally = { changed: 0, foreign: [], failed: [] };
  walkPlan(
    root,
    (path, current, entryUid) => {
      if (!ownsEntry(uid, entryUid)) {
        tally.foreign.push(path);
        return;
      }
      const next = mode(current);
      if (next === (current & 0o7777)) return;
      try {
        chmodSync(path, next);
        tally.changed++;
      } catch (e) {
        tally.failed.push(`${path}: ${(e as Error).message}`);
      }
    },
    tally.failed,
  );
  return tally;
}

/** Remove every write bit from the set. Idempotent. */
export function lockTrees(root: string): Tally {
  return apply(root, lockMode);
}

/** Give the owner write bit back across the set. Idempotent. */
export function unlockTrees(root: string): Tally {
  return apply(root, unlockMode);
}

/** Every entry the caller owns in the locked trees that has a write bit (a lock that is open or was reopened). */
export function writablePaths(root: string): string[] {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const found: string[] = [];
  walkPlan(
    root,
    (path, mode, entryUid) => {
      if (ownsEntry(uid, entryUid) && (mode & 0o222) !== 0) found.push(path);
    },
    [],
  );
  return found;
}

/** Entries in the locked trees that the caller does not own (made through sudo): the lock leaves them as they are. */
export function foreignPaths(root: string): string[] {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const found: string[] = [];
  walkPlan(
    root,
    (path, _mode, entryUid) => {
      if (!ownsEntry(uid, entryUid)) found.push(path);
    },
    [],
  );
  return found;
}

export type TreeState = "locked" | "unlocked" | "mixed";

/**
 * Per-tree state: locked when no entry has a write bit, unlocked when every owned entry has the owner write bit.
 * The root directory and its own files are reported as one more group, named by the root path, after the trees.
 */
export function treeStatus(root: string): { tree: string; state: TreeState }[] {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const plan = lockPlan(root, realSetFs);
  const counts = new Map<string, { writable: number; total: number }>();
  for (const group of [...plan.trees, root]) counts.set(group, { writable: 0, total: 0 });
  walkPlan(
    root,
    (_path, mode, entryUid, group) => {
      if (!ownsEntry(uid, entryUid)) return;
      const c = counts.get(group);
      if (c === undefined) return;
      c.total++;
      // Any write bit counts, so a group- or other-writable entry is not reported as locked.
      if ((mode & 0o222) !== 0) c.writable++;
    },
    [],
  );
  return [...counts].map(([tree, c]) => ({ tree, state: c.writable === 0 ? "locked" : c.writable === c.total ? "unlocked" : "mixed" }));
}

/** What the lock operations need from the process and the clock; replaced in tests. */
export interface LockIo {
  pid: number;
  env: Record<string, string | undefined>;
  /** Epoch seconds. */
  now(): number;
  sleep(ms: number): Promise<void>;
  alive(pid: number): boolean;
  /** Tells the user a wait is under way. */
  notice?(message: string): void;
}

export function realLockIo(): LockIo {
  return {
    pid: process.pid,
    env: process.env,
    notice: (message) => console.error(message),
    now: () => Math.floor(Date.now() / 1000),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    alive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "EPERM";
      }
    },
  };
}

export interface Holder {
  pid: number;
  started: number;
}

function readHolder(root: string): Holder | null {
  try {
    const m = /^(\d+) (\d+)\s*$/.exec(readFileSync(holderFile(root), "utf8"));
    return m ? { pid: Number(m[1]), started: Number(m[2]) } : null;
  } catch {
    return null;
  }
}

const tokenOf = (h: Holder): string => `${h.pid}:${h.started}`;

/** busy: another writer holds the lock past the bound; unavailable: the state directory cannot be used at all. */
export type Take = { kind: "took"; token: string } | { kind: "joined" } | { kind: "busy"; message: string; unavailable?: true };

/**
 * Take the writer lock, or join the writer that holds it (the nesting token matches the live holder), or give up
 * after boundMs. There is no takeover of a stale lock: the container start (clearDead) and `lock --force` clear it.
 */
export async function takeWriterLock(root: string, io: LockIo, boundMs: number, clearDead = false): Promise<Take> {
  let waited = 0;
  for (;;) {
    const attempt = attemptTake(root, io);
    if (attempt.kind !== "held") return attempt;
    if (clearDead && clearDeadLock(root, io)) continue;
    if (waited >= boundMs) return { kind: "busy", message: heldMessage(root, io, boundMs) };
    announceWait(root, io, waited, boundMs);
    await io.sleep(POLL_MS);
    waited += POLL_MS;
  }
}

/** takeWriterLock for a synchronous writer: the poll blocks the thread. */
export function takeWriterLockSync(root: string, io: LockIo, boundMs: number): Take {
  let waited = 0;
  for (;;) {
    const attempt = attemptTake(root, io);
    if (attempt.kind !== "held") return attempt;
    if (waited >= boundMs) return { kind: "busy", message: heldMessage(root, io, boundMs) };
    announceWait(root, io, waited, boundMs);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POLL_MS);
    waited += POLL_MS;
  }
}

/** One try: join the holder that the nesting token names, take the lock, or report that it is held. */
function attemptTake(root: string, io: LockIo): Take | { kind: "held" } {
  const token = io.env[HELD_ENV];
  if (token !== undefined && token !== "") {
    const held = readHolder(root);
    if (held !== null && tokenOf(held) === token && io.alive(held.pid)) return { kind: "joined" };
  }
  try {
    mkdirSync(stateDir(root), { recursive: true, mode: 0o755 });
    mkdirSync(lockDir(root));
    const started = io.now();
    try {
      writeFileSync(holderFile(root), `${io.pid} ${started}\n`);
    } catch (e) {
      // A directory without a holder file would block every later writer with "no holder is recorded": take it back.
      rmSync(lockDir(root), { recursive: true, force: true });
      throw e;
    }
    return { kind: "took", token: `${io.pid}:${started}` };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") return { kind: "busy", unavailable: true, message: `cannot use ${stateDir(root)}: ${(e as Error).message}` };
    removeAbandonedLockDir(root);
    return { kind: "held" };
  }
}

/** A writer killed between creating the lock directory and writing its holder file leaves a directory no release can match.
 *  One that has had no holder for longer than a take takes is abandoned; a fresh one belongs to a writer mid-take. */
function removeAbandonedLockDir(root: string): void {
  try {
    if (readHolder(root) === null && Date.now() - statSync(lockDir(root)).mtimeMs > ABANDONED_LOCK_MS) rmSync(lockDir(root), { recursive: true, force: true });
  } catch {
    // Gone already, or not ours to inspect: the next attempt decides.
  }
}

function holderOf(root: string, io: LockIo): { who: string; hint: string } {
  const held = readHolder(root);
  const gone = held !== null && !io.alive(held.pid);
  return {
    who: held === null ? "no holder is recorded" : `held by pid ${held.pid}${gone ? " (not running)" : ""}`,
    hint: gone ? "; its holder is gone: run devenv-guard-lock lock --force yourself" : "",
  };
}

function heldMessage(root: string, io: LockIo, boundMs: number): string {
  const { who, hint } = holderOf(root, io);
  return `another writer holds the toolbox lock (${who}) after ${Math.round(boundMs / 1000)} s${hint}`;
}

/** Said once per wait, so a long one is not mistaken for a hang. */
function announceWait(root: string, io: LockIo, waited: number, boundMs: number): void {
  if (waited !== NOTICE_AFTER_MS) return;
  const { who, hint } = holderOf(root, io);
  io.notice?.(`waiting for the toolbox lock (${who}), up to ${Math.round(boundMs / 1000)} s${hint}`);
}

/** Remove the writer lock. With a token, only when that token still holds it: a writer whose lock was cleared and retaken by
 *  another must not delete the new holder's lock. Without one (container start, the user's `lock --force`) it is unconditional. */
export function releaseWriterLock(root: string, token?: string): void {
  if (token !== undefined) {
    const held = readHolder(root);
    if (held === null || tokenOf(held) !== token) return;
  }
  rmSync(lockDir(root), { recursive: true, force: true });
}

export function userUnlockTime(root: string): number | null {
  try {
    const n = Number(readFileSync(markerFile(root), "utf8").trim());
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** Record the user's own unlock and open the set. Does not take the writer lock, so it never waits behind a pull. */
export function userUnlock(root: string, io: LockIo): Tally {
  mkdirSync(stateDir(root), { recursive: true, mode: 0o755 });
  writeFileSync(markerFile(root), `${io.now()}\n`);
  return unlockTrees(root);
}

/** Container start: a restart ends every writer of the previous run, so a lock directory left behind is stale. The user's own
 *  unlock ends here too, or the setup run of a rebuilt container would leave the set open. */
export function clearStaleLock(root: string): void {
  releaseWriterLock(root);
  rmSync(markerFile(root), { force: true });
}

/** Container start only: remove the writer lock of a holder that is no longer running. Returns whether it removed one. */
export function clearDeadLock(root: string, io: LockIo): boolean {
  const held = readHolder(root);
  if (held === null || io.alive(held.pid)) return false;
  releaseWriterLock(root, tokenOf(held));
  return true;
}

/** Wait up to boundMs while a live writer holds the lock. Returns the pid of one still running after that, or null. */
export async function waitForWriter(root: string, io: LockIo, boundMs: number): Promise<number | null> {
  for (let waited = 0; ; waited += POLL_MS) {
    const held = readHolder(root);
    if (held === null || !io.alive(held.pid)) return null;
    if (waited >= boundMs) return held.pid;
    await io.sleep(POLL_MS);
  }
}

export class LockBusyError extends Error {}
/** The lock's state directory cannot be used (not writable): a writer reports it and carries on without the lock. */
export class LockUnavailableError extends LockBusyError {}

function busyError(took: { message: string; unavailable?: true }): LockBusyError {
  return took.unavailable === true ? new LockUnavailableError(took.message) : new LockBusyError(took.message);
}

export interface UnlockedRun<T> {
  value: T;
  /** Relock trouble the caller reports (TS writers log it; exec-unlocked turns it into exit 70). */
  warnings: string[];
  /** Entries the caller does not own: a doctor note, never a failure. */
  foreign: string[];
  /** True when the writer ran inside another writer's lock, so it neither unlocked nor relocked. */
  joined: boolean;
}

export interface WithUnlockedOptions {
  io?: LockIo;
  boundMs?: number;
  /** Relock and release on SIGTERM, SIGINT, SIGHUP and SIGQUIT before exiting. Default true; a caller that forwards signals itself passes false. */
  signals?: boolean;
}

/**
 * Run fn with the toolbox set writable and everything else waiting its turn. The set is relocked and the lock
 * released afterwards, also when fn throws, unless the user unlocked it themselves meanwhile.
 */
export async function withUnlocked<T>(root: string, fn: () => T | Promise<T>, options: WithUnlockedOptions = {}): Promise<UnlockedRun<T>> {
  const io = options.io ?? realLockIo();
  const took = await takeWriterLock(root, io, options.boundMs ?? WRITER_WAIT_MS);
  if (took.kind === "busy") throw busyError(took);
  if (took.kind === "joined") return { value: await fn(), warnings: [], foreign: [], joined: true };

  const section = beginUnlocked(root, io, took.token);
  const handle = options.signals !== false;
  const onSignal = (signal: NodeJS.Signals): void => {
    section.finish();
    process.exit(128 + osConstants.signals[signal]);
  };
  if (handle) for (const signal of RELOCK_SIGNALS) process.on(signal, onSignal);
  // A process.exit inside fn would otherwise leave the set open.
  const onExit = exitRelock(section);
  process.once("exit", onExit);
  try {
    const value = await fn();
    const tally = section.finish();
    return { value, warnings: tally.failed, foreign: tally.foreign, joined: false };
  } finally {
    section.finish();
    process.removeListener("exit", onExit);
    if (handle) for (const signal of RELOCK_SIGNALS) process.removeListener(signal, onSignal);
  }
}

/**
 * A closed terminal (SIGHUP) would otherwise leave the set open and the lock held. The listeners stay installed while
 * the relock runs, so that a second signal cannot fall back to the default kill half way through it.
 */
const RELOCK_SIGNALS: readonly NodeJS.Signals[] = ["SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT"];

/** The exit listener of a writer's section: relock when the process ends early, and say so when the relock is incomplete. */
function exitRelock(section: { finish(): Tally }): () => void {
  return () => {
    for (const failure of section.finish().failed) console.error(`guard-lock: ${failure}`);
  };
}

/** withUnlocked for a synchronous writer (git-update, lint-skills): the lock wait blocks the thread. */
export function withUnlockedSync<T>(root: string, fn: () => T, options: WithUnlockedOptions = {}): UnlockedRun<T> {
  const io = options.io ?? realLockIo();
  const took = takeWriterLockSync(root, io, options.boundMs ?? WRITER_WAIT_MS);
  if (took.kind === "busy") throw busyError(took);
  if (took.kind === "joined") return { value: fn(), warnings: [], foreign: [], joined: true };

  const section = beginUnlocked(root, io, took.token);
  // Signal handlers cannot run while a synchronous writer blocks the event loop, and registering one would swallow the
  // default kill, so the sync variant registers none unless a caller asks. The exit listener relocks when the process ends
  // through process.exit or an uncaught error; a signal kill skips it and leaves the set open and the writer lock held,
  // which the doctor reports and the user's `lock --force` repairs (only the container start takes over from a dead holder).
  const handle = options.signals === true;
  const onSignal = (signal: NodeJS.Signals): void => {
    section.finish();
    process.exit(128 + osConstants.signals[signal]);
  };
  if (handle) for (const signal of RELOCK_SIGNALS) process.on(signal, onSignal);
  const onExit = exitRelock(section);
  process.once("exit", onExit);
  try {
    const value = fn();
    const tally = section.finish();
    return { value, warnings: tally.failed, foreign: tally.foreign, joined: false };
  } finally {
    section.finish();
    process.removeListener("exit", onExit);
    if (handle) for (const signal of RELOCK_SIGNALS) process.removeListener(signal, onSignal);
  }
}

/** Open the set, publish the nesting token, and hand back the closer: relock unless the user opened the set, release the lock. */
function beginUnlocked(root: string, io: LockIo, token: string): { finish(): Tally } {
  unlockTrees(root);
  const previous = io.env[HELD_ENV];
  io.env[HELD_ENV] = token;
  let tally: Tally = { changed: 0, foreign: [], failed: [] };
  let done = false;
  return {
    finish() {
      if (done) return tally;
      done = true;
      if (previous === undefined) delete io.env[HELD_ENV];
      else io.env[HELD_ENV] = previous;
      // When the lock was cleared and another writer holds a fresh one, that writer owns the open set and the relock.
      const held = readHolder(root);
      const stolen = held !== null && tokenOf(held) !== token;
      if (!stolen && userUnlockTime(root) === null) tally = lockTrees(root);
      releaseWriterLock(root, token);
      return tally;
    },
  };
}

/**
 * The final lock of a container start: the user's unlock marker goes first (a forgotten unlock must not persist),
 * then the set is locked under the writer lock. When a writer is still running after waitMs it is named and left to
 * relock, which it does because the marker is gone. A writer that is no longer running cannot, so its lock is cleared.
 */
export async function finalLock(root: string, io: LockIo, waitMs: number = STARTUP_WAIT_MS): Promise<{ locked: boolean; tally: Tally; message?: string }> {
  rmSync(markerFile(root), { force: true });
  const took = await takeWriterLock(root, io, waitMs, true);
  if (took.kind !== "took") {
    const held = readHolder(root);
    return { locked: false, tally: { changed: 0, foreign: [], failed: [] }, message: held === null ? "a writer is still running; it will relock the set when it finishes" : `a writer (pid ${held.pid}) is still running; it will relock the set when it finishes` };
  }
  try {
    return { locked: true, tally: lockTrees(root) };
  } finally {
    releaseWriterLock(root, took.token);
  }
}

/**
 * The setup step: converge to locked under the writer lock, unless the user opened the set themselves (their
 * marker means "leave it open"; the container start removes the marker and locks).
 */
export async function lockUnlessUserUnlocked(root: string, io: LockIo): Promise<{ locked: boolean; tally: Tally }> {
  if (userUnlockTime(root) !== null) return { locked: false, tally: { changed: 0, foreign: [], failed: [] } };
  return { locked: true, tally: await withUnlockedLock(root, io) };
}

/** The user's `lock --force`: clear a stuck lock directory and the marker, then lock under the writer lock. */
export async function forceLock(root: string, io: LockIo): Promise<Tally> {
  releaseWriterLock(root);
  rmSync(markerFile(root), { force: true });
  return withUnlockedLock(root, io);
}

async function withUnlockedLock(root: string, io: LockIo): Promise<Tally> {
  const took = await takeWriterLock(root, io, WRITER_WAIT_MS);
  if (took.kind === "busy") throw busyError(took);
  // A joined caller runs inside another writer's open section; that writer relocks, so locking here would close it mid-write.
  if (took.kind === "joined") return { changed: 0, foreign: [], failed: [] };
  try {
    return lockTrees(root);
  } finally {
    releaseWriterLock(root, took.token);
  }
}

/** The user's plain `lock`: take the writer lock like any writer, remove the marker, lock. */
export async function userLock(root: string, io: LockIo): Promise<Tally> {
  rmSync(markerFile(root), { force: true });
  return withUnlockedLock(root, io);
}

export interface LockStatus {
  trees: { tree: string; state: TreeState }[];
  marker: number | null;
  lock: { present: boolean; holder: Holder | null; alive: boolean };
}

export function lockStatus(root: string, io: LockIo): LockStatus {
  const holder = readHolder(root);
  return {
    trees: treeStatus(root),
    marker: userUnlockTime(root),
    lock: { present: existsSync(lockDir(root)), holder, alive: holder !== null && io.alive(holder.pid) },
  };
}

/**
 * For a TS writer: run fn with the toolbox set open when the root is acceptable and, if a repository is named, that
 * repository is the toolbox; otherwise just run fn. Relock trouble is reported through warn and never fails the writer.
 */
export async function writeToolbox<T>(
  root: LockRoot,
  repo: string | undefined,
  fn: () => T | Promise<T>,
  warn: (message: string) => void = (m) => console.error(m),
): Promise<T> {
  if (!actsOn(root, repo)) return fn();
  let run: UnlockedRun<T>;
  try {
    run = await withUnlocked(root.root, fn);
  } catch (e) {
    if (!(e instanceof LockUnavailableError)) throw e;
    // The lock's state directory cannot be used: say so and write without it (a locked tree then refuses the write).
    warn(`guard-lock: ${e.message}; continuing without the lock`);
    return fn();
  }
  for (const w of run.warnings) warn(`guard-lock: relock incomplete: ${w}`);
  return run.value;
}

/** A writer acts only on an accepted toolbox root that has trees to open, and, when it names a repository, only when that is the toolbox. */
function actsOn(root: LockRoot, repo: string | undefined): root is { ok: true; root: string } {
  return root.ok && (repo === undefined || targetsToolbox(root.root, repo)) && lockSet(root.root, realSetFs).length > 0;
}

/** writeToolbox for a synchronous writer. */
export function writeToolboxSync<T>(root: LockRoot, repo: string | undefined, fn: () => T, warn: (message: string) => void = (m) => console.error(m)): T {
  if (!actsOn(root, repo)) return fn();
  let run: UnlockedRun<T>;
  try {
    run = withUnlockedSync(root.root, fn);
  } catch (e) {
    if (!(e instanceof LockUnavailableError)) throw e;
    warn(`guard-lock: ${e.message}; continuing without the lock`);
    return fn();
  }
  for (const w of run.warnings) warn(`guard-lock: relock incomplete: ${w}`);
  return run.value;
}

/** True when repo (a repository's top level) is the toolbox root, so a writer acts only on the toolbox itself. */
export function targetsToolbox(root: string, repo: string): boolean {
  return realSetFs.realpath(repo) === root;
}
