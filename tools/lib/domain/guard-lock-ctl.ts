// guard-lock-ctl.ts — the logic of `devenv-guard-lock`: the user locks and unlocks the toolbox read-only set, and
// the updaters run a command with the set open. The tool body is a thin entry; the terminal, the clock, the child
// process and the root are inputs, so every refusal path is tested without a real terminal or toolbox.
//
//   - `unlock` is written only with a real terminal and the typed word, and every refusal changes nothing;
//   - `lock` only restores the safe state, `status` only reads, so neither needs a terminal;
//   - `exec-unlocked` is an unlock for any command, so its only protection is the guard hook, which refuses
//     the tool to agents.
import { EXIT_RELOCK_INCOMPLETE, LockBusyError, LockUnavailableError, forceLock, lockStatus, targetsToolbox, userLock, userUnlock, withUnlocked, type LockIo, type Tally } from "./guard-lock.ts";
import type { LockRoot } from "./guard-lock-set.ts";

export { realTerminal } from "./guard-grant.ts";

export const EXIT_OK = 0;
export const EXIT_REFUSED = 1;
export const EXIT_USAGE = 2;

export const USAGE = `Usage: devenv-guard-lock lock [--force]
       devenv-guard-lock unlock
       devenv-guard-lock status
       devenv-guard-lock exec-unlocked [--repo <path>] -- <command> [args...]

Lock or unlock the toolbox's read-only trees (the code under tools/, copilot/skills and the two copilot imports).
This is your own tool: run it yourself, from a terminal. An agent must never run it.

  lock           remove every write bit again; --force first clears a stuck writer lock and your unlock marker
  unlock         open the trees for your own edits (asks you to type 'unlock'); a container start locks them again
  status         show each tree (locked, unlocked or mixed), your unlock marker and any writer lock
  exec-unlocked  run a command with the trees open and relock afterwards; used by the updaters

The lock applies to the toolbox instance only, never to a clone under repos/. It is a speed bump against
accidents, not a barrier.

Exit codes: 0 done; 1 refused or failed; 2 usage; 70 the command succeeded but the relock was incomplete.`;

/** Everything the tool touches outside itself. */
export interface LockCtlIo {
  hasTerminal(): boolean;
  ask(prompt: string): string | null;
  out(text: string): void;
  err(text: string): void;
  /** The toolbox root, or why none may be used. */
  root: LockRoot;
  lockIo: LockIo;
  /** Run a command with inherited stdio, forwarding SIGINT, SIGTERM, SIGHUP and SIGQUIT to it; resolves to its exit status. */
  run(command: string, args: readonly string[]): Promise<number>;
}

function report(io: LockCtlIo, verb: string, t: Tally): number {
  if (t.foreign.length > 0) io.err(`devenv-guard-lock: ${t.foreign.length} entries are owned by another user and were left as they are (first: ${t.foreign[0]})\n`);
  if (t.failed.length > 0) {
    io.err(`devenv-guard-lock: ${verb} was incomplete:\n${t.failed.map((f) => `  ${f}\n`).join("")}`);
    return EXIT_RELOCK_INCOMPLETE;
  }
  return EXIT_OK;
}

function when(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString();
}

function status(root: string, io: LockCtlIo): number {
  const s = lockStatus(root, io.lockIo);
  io.out(`toolbox: ${root}\n`);
  if (s.trees.length === 0) io.out("no locked trees found\n");
  for (const t of s.trees) io.out(`${t.state.padEnd(9)} ${t.tree}\n`);
  io.out(s.marker === null ? "user unlock: none\n" : `user unlock: since ${when(s.marker)} (a container start locks again)\n`);
  if (s.lock.present) {
    const h = s.lock.holder;
    io.out(h === null ? "writer lock: present, no holder recorded\n" : `writer lock: held by pid ${h.pid} since ${when(h.started)} (${s.lock.alive ? "running" : "not running: lock --force clears it"})\n`);
  } else {
    io.out("writer lock: none\n");
  }
  return EXIT_OK;
}

/** Run the tool. Returns the exit code; never throws for a refusal. */
export async function runGuardLock(sub: string | undefined, positionals: readonly string[], opts: { force: boolean; repo: string | undefined }, io: LockCtlIo): Promise<number> {
  const subs = ["lock", "unlock", "status", "exec-unlocked"];
  if (sub === undefined || !subs.includes(sub)) {
    io.err(`devenv-guard-lock: expected one of ${subs.join(", ")}\nUse --help for usage information\n`);
    return EXIT_USAGE;
  }
  if (sub !== "exec-unlocked" && positionals.length > 0) {
    io.err(`devenv-guard-lock: ${sub} takes no arguments\nUse --help for usage information\n`);
    return EXIT_USAGE;
  }
  if ((opts.force && sub !== "lock") || (opts.repo !== undefined && sub !== "exec-unlocked")) {
    io.err(`devenv-guard-lock: ${opts.force ? "--force applies only to lock" : "--repo applies only to exec-unlocked"}\nUse --help for usage information\n`);
    return EXIT_USAGE;
  }
  if (sub === "exec-unlocked" && positionals.length === 0) {
    io.err("devenv-guard-lock: exec-unlocked needs a command after --\nUse --help for usage information\n");
    return EXIT_USAGE;
  }
  if (!io.root.ok) {
    // A writer wrapper for a clone has nothing to lock: it still runs its command.
    if (sub === "exec-unlocked") return io.run(positionals[0] as string, positionals.slice(1));
    io.err(`devenv-guard-lock: ${io.root.reason}\n`);
    return EXIT_REFUSED;
  }
  const root = io.root.root;

  try {
    if (sub === "status") return status(root, io);
    if (sub === "lock") {
      const t = opts.force ? await forceLock(root, io.lockIo) : await userLock(root, io.lockIo);
      const code = report(io, "the lock", t);
      if (code === EXIT_OK) io.out("toolbox trees: locked\n");
      return code;
    }
    if (sub === "unlock") {
      // The terminal comes before anything is shown: without one, nothing is offered.
      if (!io.hasTerminal()) {
        io.err("devenv-guard-lock: refused: unlock needs a terminal where you can confirm the change. Run it yourself, from a terminal.\n");
        return EXIT_REFUSED;
      }
      const typed = io.ask(`Unlock the toolbox's read-only trees (${root})?\nAnything can then edit them until you run devenv-guard-lock lock or the container starts again.\nType 'unlock' to confirm: `);
      if (typed === null || typed.trim() !== "unlock") {
        io.err("devenv-guard-lock: refused: not confirmed, nothing was changed.\n");
        return EXIT_REFUSED;
      }
      const code = report(io, "the unlock", userUnlock(root, io.lockIo));
      if (code === EXIT_OK) io.out("toolbox trees: unlocked until you run lock or the container starts again\n");
      return code;
    }

    // exec-unlocked: act only on the toolbox; for any other repository the command just runs.
    const command = positionals[0] as string;
    const args = positionals.slice(1);
    if (opts.repo !== undefined && !targetsToolbox(root, opts.repo)) return await io.run(command, args);
    let run;
    try {
      run = await withUnlocked(root, () => io.run(command, args), { io: io.lockIo, signals: false });
    } catch (e) {
      if (!(e instanceof LockUnavailableError)) throw e;
      // The lock's state directory cannot be used: say so and run the command without the lock.
      io.err(`devenv-guard-lock: ${e.message}; running the command without the lock\n`);
      return await io.run(command, args);
    }
    if (run.foreign.length > 0) io.err(`devenv-guard-lock: ${run.foreign.length} entries are owned by another user and were left as they are (first: ${run.foreign[0]})\n`);
    if (run.warnings.length > 0) {
      io.err(`devenv-guard-lock: the command finished, but the relock was incomplete:\n${run.warnings.map((w) => `  ${w}\n`).join("")}`);
      return run.value === 0 ? EXIT_RELOCK_INCOMPLETE : run.value;
    }
    return run.value;
  } catch (e) {
    io.err(`devenv-guard-lock: ${e instanceof LockBusyError ? e.message : (e as Error).message}\n`);
    return EXIT_REFUSED;
  }
}
