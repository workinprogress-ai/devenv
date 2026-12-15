// guard-unlisted.ts — the logic of `devenv-guard-unlisted`: the user chooses what the command guard does with
// programs no descriptor describes (`allow`, the default, logs them; `deny` refuses them as grantable
// units). The tool body is a thin entry; everything here takes its terminal and setting file as inputs,
// so the refusal paths are tested without a real terminal.
//
// What makes the change the user's and no one else's:
//   - it is written only with a real terminal and an explicit confirmation typed there: the answer is
//     the new word itself;
//   - every refusal writes nothing;
//   - `status` needs no terminal: it only shows the setting.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readSetting, type UnlistedMode, type UnlistedSetting } from "../../guard/unlisted.ts";

export { realTerminal } from "./guard-grant.ts";

/** Everything the tool touches outside itself. */
export interface UnlistedIo {
  /** True when a person can answer at a terminal. */
  hasTerminal(): boolean;
  /** Show the prompt on the terminal and return the line typed, or null when none could be read. */
  ask(prompt: string): string | null;
  out(text: string): void;
  err(text: string): void;
  /** The setting file. */
  file: string;
}

export const EXIT_OK = 0;
/** The change was refused: nothing was written. */
export const EXIT_REFUSED = 1;
/** Bad usage: an unknown word or the wrong number of words. */
export const EXIT_USAGE = 2;

export const USAGE = `Usage: devenv-guard-unlisted allow | deny | status

Choose what the command guard does with a program no command descriptor describes.
Run it yourself, from a terminal: an agent cannot, and it refuses to run without one.

  allow     an unlisted program runs and is written to the observe log (the default)
  deny      an unlisted program is refused by name; open one for a while with devenv-guard-grant
  status    show the setting in force

allow and deny show the change and ask you to confirm by typing the word. The setting is
one word in a file outside every repository, beside the guard's opt-out file.

Exit codes: 0 done; 1 refused, nothing written; 2 usage.`;

function describe(setting: UnlistedSetting, file: string): string {
  const base = setting.mode === "allow" ? "allow: unlisted programs run and are logged" : "deny: unlisted programs are refused by name";
  if (setting.problem !== null) {
    return `${base}\nthe setting file is invalid (${setting.problem}), so it counts as deny: run devenv-guard-unlisted allow or devenv-guard-unlisted deny to repair it\nfile: ${file}\n`;
  }
  return `${base}\nfile: ${file}\n`;
}

/** Write the setting atomically: a part file in the same directory, then a rename. */
function writeSetting(file: string, mode: UnlistedMode): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const part = `${file}.part`;
  writeFileSync(part, `${mode}\n`, { mode: 0o600 });
  renameSync(part, file);
}

/** Run the tool. Returns the exit code; never throws for a refusal. */
export function runGuardUnlisted(words: readonly string[], io: UnlistedIo): number {
  if (words.length !== 1) {
    io.err("devenv-guard-unlisted: expected one of allow, deny or status\nUse --help for usage information\n");
    return EXIT_USAGE;
  }
  const word = words[0] as string;
  if (word === "status") {
    io.out(describe(readSetting(io.file), io.file));
    return EXIT_OK;
  }
  if (word !== "allow" && word !== "deny") {
    io.err(`devenv-guard-unlisted: '${word}' is not allow, deny or status\nUse --help for usage information\n`);
    return EXIT_USAGE;
  }

  // The terminal comes before anything is shown: without one, nothing is offered.
  if (!io.hasTerminal()) {
    io.err("devenv-guard-unlisted: refused: it needs a terminal where you can confirm the change. Run it yourself, from a terminal.\n");
    return EXIT_REFUSED;
  }
  const current = readSetting(io.file);
  const effect =
    word === "deny"
      ? "The guard will refuse every program no descriptor describes, for every session of this user, until you change it back."
      : "The guard will let every program no descriptor describes run, for every session of this user, and log it.";
  const typed = io.ask(`Set unlisted programs to '${word}' (now: ${current.mode}${current.problem === null ? "" : `, invalid file: ${current.problem}`})?\n${effect}\nType the word to confirm: `);
  if (typed === null || typed.trim() !== word) {
    io.err("devenv-guard-unlisted: refused: not confirmed, nothing was written.\n");
    return EXIT_REFUSED;
  }
  try {
    writeSetting(io.file, word);
  } catch (e) {
    io.err(`devenv-guard-unlisted: cannot write ${io.file}: ${(e as Error).message}\n`);
    return EXIT_REFUSED;
  }
  io.out(`unlisted programs: ${word}\n`);
  return EXIT_OK;
}
