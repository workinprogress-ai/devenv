// harness/pty.ts — drive a tool's clack pickers and /dev/tty read prompts
// through a pseudo-terminal from vitest. An `Answer` waits until its clack prompt
// is on screen; use it wherever the tool works before or between prompts, because
// an Enter typed while no prompt is open is lost. Plain keys go by the clock
// alone: paced ~0.6s apart, and `W` waits 2.5s before a
// /dev/tty read (the terminal line discipline batches input that arrives
// before the read starts); the pty stays open up to 20s after the last key so
// the tool never sees EOF mid-run — but only while the tool is still running:
// a tool that has already exited is not waited on.

import { spawn } from "node:child_process";

export type Key =
  | "s"   // space (toggle a multiselect mark)
  | "d"   // down arrow
  | "r"   // Enter (CR — clack submit)
  | "e"   // Escape (clack cancel)
  | "y" | "n"  // clack confirm answer (single key, no Enter)
  | "Y" | "N"  // y/n + CR for the tool's [y/N] /dev/tty read after an export
  | "A" | "C"  // a/c + CR for the [n/a/c] /dev/tty read after an export
  | "W"   // 2.5s wait (before a /dev/tty read opens)
  | (string & {});  // any other key + CR

/** The keys that answer one clack prompt, sent once that prompt is on screen. */
export interface Answer {
  /** The start of the prompt's message. */
  prompt: string;
  /** Sent together; they must close the prompt. `W` has no meaning here. */
  keys: Key[];
  /** Runs while the tool waits at the prompt, before the keys are sent. */
  before?: () => void;
}

export interface DriveOptions {
  /** Keys and answers fed to the pty, in order. The drive fails when the tool
   * ends without asking the prompt of an answer. */
  keys: (Key | Answer)[];
  /** Per-key pacing in ms (default 600 — clack's listener needs the delay). */
  paceMs?: number;
  /** Initial delay before the first key (default 800). */
  initialDelayMs?: number;
  /** Upper bound on how long the pty stays open after the last key (default 20_000);
   * the hold ends early when the tool exits. */
  tailHoldMs?: number;
  /** Env overrides for the spawned command. */
  env?: Record<string, string>;
  /** Working directory for the spawned command. */
  cwd?: string;
  /** Hard kill after this many ms (default 120_000). */
  timeoutMs?: number;
}

export interface DriveResult {
  status: number;
  /** Combined stdout+stderr with ANSI escapes and box-drawing chrome stripped —
   * the same normalization `normalize` applies. */
  out: string;
}

const KEY_BYTES: Record<string, string> = {
  s: " ",
  d: "\x1b[B",
  r: "\r",
  e: "\x1b",
};

/** Normalize pty output: strip ANSI escapes, table chrome, and collapse runs
 * of spaces. */
function normalize(raw: string): string {
  return raw
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")
    .replace(/│ */g, "")
    .replace(/ {2,}/g, " ");
}

const CURSOR_SHOWN = "\x1b[?25h";

/** What is on screen without escapes, guide bars and whitespace: a pty without a
 * size makes clack wrap a message after every character. */
const compact = (s: string): string => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/[│\s]/g, "");

const keyBytes = (k: Key): string => KEY_BYTES[k] ?? `${k}\r`;

/** Run `command` under a pty, feeding the key sequence. */
export async function drivePty(command: string, args: string[], options: DriveOptions): Promise<DriveResult> {
  const paceMs = options.paceMs ?? 600;
  const initialDelayMs = options.initialDelayMs ?? 800;
  const tailHoldMs = options.tailHoldMs ?? 20_000;
  const timeoutMs = options.timeoutMs ?? 120_000;

  // node's stdio is not a tty; script(1) allocates the pty and keeps it open.
  const child = spawn("script", ["-qfec", [command, ...args].join(" "), "/dev/null"], {
    env: { ...process.env, ...(options.env ?? {}) },
    cwd: options.cwd,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let raw = "";
  let onOutput: () => void = () => undefined;
  for (const stream of [child.stdout!, child.stderr!]) {
    // Decoded as a stream, so that a character split over two chunks stays whole.
    stream.setEncoding("utf8");
    stream.on("data", (d: string) => { raw += d; onOutput(); });
  }

  // Sleeps end early once the child has exited, so pacing and the tail hold
  // never outlive the tool they exist for.
  let exited = false;
  let markExited: () => void = () => undefined;
  const exitedP = new Promise<void>((r) => { markExited = r; });
  // `close` comes after the last output, `exit` can come before it.
  child.once("close", () => { exited = true; markExited(); });
  const sleep = (ms: number): Promise<void> => new Promise((r) => {
    const t = setTimeout(r, ms);
    void exitedP.then(() => { clearTimeout(t); r(); });
  });
  // A write racing the child's exit fails with EPIPE; that is not a test failure.
  child.stdin!.on("error", () => undefined);
  const write = (s: string): Promise<void> =>
    new Promise((r) => { if (exited) r(); else child.stdin!.write(s, () => r()); });

  // Clack listens for keys before it draws a prompt, so an open prompt (`◆`) on
  // screen is ready. It shows the cursor again when the prompt closes.
  let from = 0;
  const until = async (seen: () => boolean, what: string): Promise<void> => {
    while (!seen()) {
      if (exited) throw new Error(`the tool ended ${what}:\n${normalize(raw)}`);
      await Promise.race([exitedP, new Promise<void>((r) => { onOutput = r; })]);
    }
  };
  const answer = async ({ prompt, keys, before }: Answer): Promise<void> => {
    await until(() => compact(raw.slice(from)).includes(compact(`◆${prompt}`)), `without asking "${prompt}"`);
    before?.();
    from = raw.length;
    await write(keys.map(keyBytes).join(""));
    // The same question can be asked again; the next answer is for a new prompt.
    await until(() => raw.includes(CURSOR_SHOWN, from), `while "${prompt}" was open`);
    from = raw.indexOf(CURSOR_SHOWN, from);
  };

  let failure: unknown;
  const run = (async (): Promise<void> => {
    if (typeof options.keys[0] !== "object") await sleep(initialDelayMs);
    for (const k of options.keys) {
      if (typeof k === "object") {
        await answer(k);
        continue;
      }
      if (exited) break;
      if (k === "W") {
        await sleep(2500);
        continue;
      }
      await write(keyBytes(k));
      await sleep(paceMs);
    }
    await sleep(tailHoldMs);
    if (!exited) child.stdin!.end();
  })().catch((err: unknown) => {
    failure = err;
    child.kill("SIGKILL");
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);

  const status: number = await new Promise((resolve) => {
    child.on("close", (code, signal) => {
      if (signal === "SIGKILL" && timedOut) resolve(124);
      else resolve(code ?? 1);
    });
  });
  clearTimeout(timer);
  await run;
  if (failure !== undefined) throw failure;

  return { status, out: normalize(raw) };
}
