// guard-grant.ts — the logic of `devenv-guard-grant`: the user opens one prohibited command or form
// of the command guard for a bounded time. The tool body is a thin entry; everything here takes
// its terminal, clock and grants file as inputs, so the refusal paths are tested without a
// real terminal.
//
// What makes the grant the user's and no one else's:
//   - it is written only with a real terminal and an explicit confirmation typed there: the
//     prompt names the unit and the duration, and the answer is the unit itself;
//   - it opens only a unit the descriptors mark `prohibited` and `grantable`, resolved through
//     the same resolver the guard answers through, so a form grant is checked against the same
//     `forms` data the guard reads;
//   - it lasts at most four hours (default thirty minutes) and has no use count.
// Every refusal writes nothing. Listing and revoking need no terminal: they only show or remove.
// Revoking is the one write that needs none: it can only tighten the guard, and the engine refuses
// every agent call to this tool.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  DEFAULT_TTL_SECONDS,
  GrantError,
  MAX_TTL_SECONDS,
  addGrant,
  isUnit,
  readGrants,
  revokeGrant,
} from "../../guard/grants.ts";
import { isProgramName, type UnlistedMode } from "../../guard/unlisted.ts";
import { resolveTier } from "./command-descriptors.ts";

/** Everything the tool touches outside itself. */
export interface GrantIo {
  /** True when a person can answer at a terminal. */
  hasTerminal(): boolean;
  /** Show the prompt on the terminal and return the line typed, or null when none could be read. */
  ask(prompt: string): string | null;
  out(text: string): void;
  err(text: string): void;
  now(): number;
  /** The grants file. */
  file: string;
  /** The unlisted-command setting in force: a program no descriptor describes is grantable only when it is deny. */
  unlistedMode(): UnlistedMode;
}

export const EXIT_OK = 0;
/** The grant was refused: nothing was written. */
export const EXIT_REFUSED = 1;
/** Bad usage: an unknown option, a missing unit, an unreadable duration or one over the ceiling. */
export const EXIT_USAGE = 2;

export const USAGE = `Usage: devenv-guard-grant UNIT [DURATION] | --list | --revoke UNIT

Open one prohibited command or form of the command guard, for a bounded time. Run it
yourself, from a terminal: an agent cannot, and it refuses to run without one.

  UNIT        a whole command ("kubectl", opens every prohibited use of it), one declared
              form ("az pipelines", opens only that form) or one declared flag
              ("pr-merge --self-approve"); each may be given as separate words
  DURATION    30m, 2h or 90s (default 30m, at most 4h)
  --list      show the grants that are in force
  --revoke    remove the grant for a unit (the one change that needs no terminal: it only tightens)

The unit must be prohibited and grantable in the command descriptors (command-tier shows
which). You are shown the unit and the duration and confirm by typing the unit.

Exit codes: 0 done; 1 refused, nothing written; 2 usage.`;

const DURATION = /^(\d+)([smh])$/;

/** Seconds in a duration word like 30m, or null when the word is not one. */
export function parseDuration(word: string): number | null {
  const m = DURATION.exec(word);
  if (m === null) return null;
  return Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2] as "s" | "m" | "h"];
}

function when(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
}

function minutes(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/** Why a unit may not be granted, or null when it may. Resolution goes through the shared resolver. */
export function refusalFor(unit: string, unlistedMode: UnlistedMode = "allow"): string | null {
  const words = unit.split(" ");
  const [name, ...form] = words as [string, ...string[]];
  const answer = resolveTier(name, form);
  if (answer === null) {
    // A program no descriptor describes is a grantable unit exactly when the unlisted setting refuses it.
    if (form.length === 0 && isProgramName(name)) {
      if (unlistedMode === "deny") return null;
      return `'${name}' is not declared in the command descriptors, and the unlisted-command setting is allow, so it runs without a grant: there is nothing to open.`;
    }
    return `'${name}' is not declared in the command descriptors, so there is nothing to open.`;
  }
  if (answer.tier === "restricted") {
    const skills = answer.license ?? [];
    const how =
      skills.length > 0
        ? `run it from ${skills.join(", ")}, or have the session's user permit it`
        : "no skill is licensed, so a skill asks the session's user to permit it";
    return `'${unit}' is not prohibited (it resolves to restricted), so there is nothing to open: the guard allows it, and the license is the skill's own check — ${how}.`;
  }
  if (answer.tier !== "prohibited") {
    return `'${unit}' is not prohibited (it resolves to ${answer.tier}), so there is nothing to open.`;
  }
  // The unit must be exactly what the descriptors refuse: the whole command, or one declared form.
  const declared = answer.matchedForm;
  if (form.length === 0 ? declared !== undefined : declared !== form.join(" ")) {
    return declared === undefined
      ? `'${unit}' is not a declared form of '${name}': the refusal is on the command as a whole, so grant '${name}'.`
      : `'${unit}' is not a declared form: the form that refuses it is '${name} ${declared}', so grant that.`;
  }
  if (answer.grantable !== true) {
    return `'${unit}' is not grantable: the descriptors do not allow a grant to open it. Run the command yourself.`;
  }
  return null;
}

/** What the command line said, once the entry has parsed it. */
export interface GrantArgs {
  list: boolean;
  revoke: boolean;
  /** The positional words: the unit, and for a grant a trailing duration. */
  words: readonly string[];
}

/** Run the tool. Returns the exit code; never throws for a refusal. */
export function runGuardGrant(args: GrantArgs, io: GrantIo): number {
  const { list, revoke } = args;
  const words = [...args.words];

  if (list) {
    if (revoke || words.length > 0) {
      io.err("devenv-guard-grant: --list takes no other arguments\n");
      return EXIT_USAGE;
    }
    const now = io.now();
    const grants = readGrants(io.file, now);
    if (grants.length === 0) io.out("no grants in force\n");
    for (const g of grants) io.out(`${g.unit}\texpires ${when(g.expiresAt)} (in ${minutes(Math.max(1, Math.round((g.expiresAt - now) / 1000)))})\n`);
    return EXIT_OK;
  }

  if (revoke) {
    const unit = words.join(" ");
    if (!isUnit(unit)) {
      io.err("devenv-guard-grant: --revoke needs one command or one form\n");
      return EXIT_USAGE;
    }
    try {
      if (revokeGrant(io.file, unit, io.now())) io.out(`revoked: ${unit}\n`);
      else io.out(`no grant for '${unit}'\n`);
      return EXIT_OK;
    } catch (e) {
      io.err(`devenv-guard-grant: ${(e as Error).message}\n`);
      return EXIT_REFUSED;
    }
  }

  // The duration is the last word when it looks like one; the rest is the unit.
  let ttl = DEFAULT_TTL_SECONDS;
  const last = words[words.length - 1];
  if (last !== undefined && DURATION.test(last)) {
    ttl = parseDuration(last) as number;
    words.pop();
  }
  const unit = words.join(" ");
  if (unit === "") {
    io.err("devenv-guard-grant: missing UNIT\nUse --help for usage information\n");
    return EXIT_USAGE;
  }
  if (!isUnit(unit)) {
    io.err(`devenv-guard-grant: '${unit}' is not one command or one form\n`);
    return EXIT_USAGE;
  }
  if (ttl < 1 || ttl > MAX_TTL_SECONDS) {
    io.err(`devenv-guard-grant: a duration must be between 1s and ${minutes(MAX_TTL_SECONDS)}\n`);
    return EXIT_USAGE;
  }

  // The terminal comes before anything is looked up or shown: without one, nothing is offered.
  if (!io.hasTerminal()) {
    io.err("devenv-guard-grant: refused: it needs a terminal where you can confirm the grant. Run it yourself, from a terminal.\n");
    return EXIT_REFUSED;
  }
  let why: string | null;
  try {
    why = refusalFor(unit, io.unlistedMode());
  } catch (e) {
    io.err(`devenv-guard-grant: cannot read the command descriptors: ${(e as Error).message}\n`);
    return EXIT_REFUSED;
  }
  if (why !== null) {
    io.err(`devenv-guard-grant: refused: ${why}\n`);
    return EXIT_REFUSED;
  }

  const until = io.now() + ttl * 1000;
  const typed = io.ask(
    `Open '${unit}' for ${minutes(ttl)} (until ${when(until)})?\nThe guard will allow every use of it by any session of this user until then.\nType the unit to confirm: `,
  );
  if (typed === null || typed.trim() !== unit) {
    io.err("devenv-guard-grant: refused: not confirmed, nothing was written.\n");
    return EXIT_REFUSED;
  }
  try {
    const g = addGrant(io.file, unit, ttl, io.now());
    io.out(`granted: ${g.unit} until ${when(g.expiresAt)}\n`);
    return EXIT_OK;
  } catch (e) {
    io.err(`devenv-guard-grant: ${e instanceof GrantError ? e.message : (e as Error).message}\n`);
    return EXIT_REFUSED;
  }
}

/** The real terminal: a person at the controlling terminal, answering on it. */
export function realTerminal(): Pick<GrantIo, "hasTerminal" | "ask"> {
  return {
    hasTerminal: () => process.stdin.isTTY === true && process.stderr.isTTY === true && existsSync("/dev/tty"),
    ask: (prompt) => {
      process.stderr.write(prompt);
      const r = spawnSync("bash", ["-c", 'read -r answer < /dev/tty; printf "%s" "$answer"'], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
      });
      return r.status === 0 ? (r.stdout ?? "") : null;
    },
  };
}
