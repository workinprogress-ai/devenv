// guard-ctl.ts — the logic of `devenv-guard-ctl`: the user turns the command guard on or off for this
// machine. The tool body is a thin entry; everything here takes its terminal, files and setup steps as
// inputs, so the refusal paths are tested without a real terminal or a real home.
//
// What makes the change the user's and no one else's:
//   - `--disable` is written only with a real terminal and the typed word, and every refusal writes nothing;
//   - the guard refuses every agent call to the tool and every agent write to the opt-out file;
//   - `--enable` only restores the safe default, so it needs no confirmation;
//   - `--status` only reads, so it needs no terminal.
import { guardCommands, parseSettings } from "./claude-guard.ts";
import { ownershipOf } from "./copilot-guard.ts";

export { realTerminal } from "./guard-grant.ts";

/** Everything the tool touches outside itself. */
export interface CtlIo {
  /** True when a person can answer at a terminal. */
  hasTerminal(): boolean;
  /** Show the prompt on the terminal and return the line typed, or null when none could be read. */
  ask(prompt: string): string | null;
  out(text: string): void;
  err(text: string): void;
  /** The opt-out file: present means the guard is off. */
  optOutFile: string;
  /** The legacy enable file the guard used to need: shown, never acted on. */
  legacyFile: string;
  /** True when a file exists. */
  exists(path: string): boolean;
  /** Create the (empty) file and its directory. */
  create(path: string): void;
  /** Remove a file; a missing file is fine. */
  remove(path: string): void;
  /** Text of a file, or null when absent. */
  read(path: string): string | null;
  /** Claude Code's user settings file and Copilot's owned hook file. */
  claudeSettings: string;
  copilotHook: string;
  /** Claude Code's managed settings file, which holds the second copy of the hook. */
  managedSettings: string;
  /** Run both setup steps (claude-guard, copilot-guard); returns the failed step names. */
  runSteps(): string[];
}

export const EXIT_OK = 0;
/** Refused, a setup step failed, or the lanes do not match the opt-out file. */
export const EXIT_REFUSED = 1;
export const EXIT_USAGE = 2;

export const USAGE = `Usage: devenv-guard-ctl --enable | --disable | --status

Turn the command guard on or off for this machine, and show whether it is on.
Run it yourself, from a terminal. An agent must never run it: the guard refuses every agent call to it.

  --enable    remove the opt-out file and install the guard's hooks for Claude Code and Copilot
  --disable   create the opt-out file and remove the guard's hooks (asks you to type 'disable')
  --status    show the opt-out file and the hook state of both lanes; needs no terminal

The guard is on by default. The opt-out file lives outside every repository, beside the guard's other
machine-local files, and the setup steps claude-guard and copilot-guard converge to it.

Exit codes: 0 done; 1 refused, a step failed, or --status found the hooks out of step with the opt-out file; 2 usage.`;

interface Lanes {
  claude: "installed" | "absent" | "unreadable";
  copilot: "installed" | "absent" | "foreign" | "unreadable";
  managed: Lanes["claude"];
}

function claudeHook(io: CtlIo, path: string): Lanes["claude"] {
  try {
    return guardCommands(parseSettings(io.read(path))).length > 0 ? "installed" : "absent";
  } catch {
    // Invalid JSON and a read error alike: the state cannot be told, which is reported, not thrown.
    return "unreadable";
  }
}

function lanes(io: CtlIo): Lanes {
  let copilot: Lanes["copilot"];
  try {
    const o = ownershipOf(io.read(io.copilotHook));
    copilot = o.state === "ours" ? "installed" : o.state;
  } catch {
    copilot = "unreadable";
  }
  return { claude: claudeHook(io, io.claudeSettings), copilot, managed: claudeHook(io, io.managedSettings) };
}

function status(io: CtlIo): number {
  const off = io.exists(io.optOutFile);
  const l = lanes(io);
  io.out(`guard: ${off ? "OFF (opt-out file present)" : "ON (default)"}\nopt-out file: ${io.optOutFile}\n`);
  if (io.exists(io.legacyFile)) io.out(`legacy file ${io.legacyFile} is present and ignored\n`);
  io.out(`claude lane: hook ${l.claude}\nclaude managed lane: hook ${l.managed}\ncopilot lane: hook ${l.copilot}\n`);
  // On wants both user-level hooks (a missing managed copy is the doctor's to report); off wants none at all. An unreadable or foreign file is not ours to judge as drift.
  const drift = off ? [l.claude, l.managed, l.copilot].includes("installed") : l.claude === "absent" || l.copilot === "absent";
  if (drift) {
    io.err(`devenv-guard-ctl: the hooks do not match the ${off ? "opt-out" : "default"}: run devenv-guard-ctl ${off ? "--disable" : "--enable"} yourself, or setup claude-guard and setup copilot-guard.\n`);
    return EXIT_REFUSED;
  }
  return EXIT_OK;
}

function steps(io: CtlIo): number {
  const failed = io.runSteps();
  if (failed.length > 0) {
    io.err(`devenv-guard-ctl: the opt-out file is changed, but ${failed.join(" and ")} failed: fix it and run setup ${failed.join(" and setup ")}, then devenv-guard-ctl --status.\n`);
    return EXIT_REFUSED;
  }
  return EXIT_OK;
}

/** Run the tool. Returns the exit code; never throws for a refusal. */
export function runGuardCtl(flags: readonly string[], positionals: readonly string[], io: CtlIo): number {
  if (positionals.length > 0 || flags.length !== 1 || !["--enable", "--disable", "--status"].includes(flags[0] as string)) {
    io.err("devenv-guard-ctl: expected exactly one of --enable, --disable or --status\nUse --help for usage information\n");
    return EXIT_USAGE;
  }
  const flag = flags[0] as string;
  if (flag === "--status") return status(io);

  if (flag === "--enable") {
    try {
      io.remove(io.optOutFile);
    } catch (e) {
      io.err(`devenv-guard-ctl: cannot remove ${io.optOutFile}: ${(e as Error).message}\n`);
      return EXIT_REFUSED;
    }
    const code = steps(io);
    if (code === EXIT_OK) io.out("guard: ON\n");
    return code;
  }

  // The terminal comes before anything is shown: without one, nothing is offered.
  if (!io.hasTerminal()) {
    io.err("devenv-guard-ctl: refused: --disable needs a terminal where you can confirm the change. Run it yourself, from a terminal.\n");
    return EXIT_REFUSED;
  }
  const typed = io.ask(
    "Turn the command guard OFF for this machine?\nEvery agent session of this user will run commands with no guard, until you run devenv-guard-ctl --enable.\nType 'disable' to confirm: ",
  );
  if (typed === null || typed.trim() !== "disable") {
    io.err("devenv-guard-ctl: refused: not confirmed, nothing was written.\n");
    return EXIT_REFUSED;
  }
  try {
    io.create(io.optOutFile);
  } catch (e) {
    io.err(`devenv-guard-ctl: cannot write ${io.optOutFile}: ${(e as Error).message}\n`);
    return EXIT_REFUSED;
  }
  const code = steps(io);
  if (code === EXIT_OK) io.out("guard: OFF\n");
  return code;
}
