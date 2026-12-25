// next-id — resolve the next free numeric identifier deterministically.
// Filename mode (--pattern with {N}) and in-document
// mode (--file + --prefix scanning PREFIX-NNN tokens).

import { closeSync, existsSync, openSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { invalidArgs } from "../lib/core/args.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.1.0";

function usage(): never {
  console.log(`Usage: next-id [OPTIONS]

Resolve the next free numeric identifier deterministically. Two modes:

Filename mode (one of --pattern):
    next-id --pattern 'Plan-issue-42-{N}.md' [--dir DIR] [--width W] [--filename] [--reserve]
    Scans DIR for files matching the pattern with {N} as a digit run,
    finds the highest existing number, prints the next one.

In-document mode (--file + --prefix):
    next-id --file Specifications-orders-001.md --prefix 'SPEC-'
    Scans the file for PREFIX-NNN tokens (zero-padded or not),
    finds the highest, prints the next number (--full prints PREFIX-NNN).

Options:
    --pattern GLOB               Filename pattern containing {N} (filename mode)
    --dir DIR                    Directory to scan (default: current directory)
    --width W                    Zero-pad width override (default: widest existing, min 1)
    --filename                   Print the full next filename instead of just the number
    --reserve                    Filename mode: create the file (empty) before printing it, so
                                 that sessions asking at the same moment get different files.
                                 Without it nothing is created and two callers can get the same answer.
    --file FILE                  Document to scan (in-doc mode)
    --prefix PREFIX              ID prefix to scan for, e.g. 'SPEC-', 'Q-', 'ADR-', 'AC-'
    --full                       In-doc mode: print 'PREFIX<NNN>' instead of the bare number
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Output: the next number (zero-padded like existing entries), or the full
filename / PREFIX-NNN with --filename / --full.

Exit Codes:
    0 success
    1 the file could not be reserved
    2 invalid arguments`);
  process.exit(0);
}

let pattern = "";
let dir = ".";
let file = "";
let prefix = "";
let width = "";
let printFilename = false;
let full = false;
let reserve = false;

try {
  const cli = toolCli({
    name: "next-id",
    version: SCRIPT_VERSION,
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      pattern: { type: "string" },
      dir: { type: "string", default: "." },
      width: { type: "string" },
      filename: { type: "boolean", default: false },
      file: { type: "string" },
      prefix: { type: "string" },
      full: { type: "boolean", default: false },
      reserve: { type: "boolean", default: false },
    },
  });
  if (cli.common.help) usage();
  pattern = (cli.values["pattern"] as string | undefined) ?? "";
  dir = (cli.values["dir"] as string | undefined) ?? ".";
  width = (cli.values["width"] as string | undefined) ?? "";
  printFilename = cli.values["filename"] === true;
  file = (cli.values["file"] as string | undefined) ?? "";
  prefix = (cli.values["prefix"] as string | undefined) ?? "";
  full = cli.values["full"] === true;
  reserve = cli.values["reserve"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (pattern !== "" && (file !== "" || prefix !== "")) {
  invalidArgs("--pattern cannot be combined with --file/--prefix");
}
if (file !== "" && prefix === "") invalidArgs("--prefix is required with --file");
if (reserve && pattern === "") invalidArgs("--reserve needs --pattern (filename mode)");
if (reserve && pattern.includes("*")) invalidArgs("--reserve needs a pattern without *, because it creates the file it names");
if (pattern === "" && file === "") {
  invalidArgs("Provide --pattern (filename mode) or --file + --prefix (in-doc mode)");
}

let maxNum = 0;
let maxWidth = 0;

if (pattern !== "") {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    invalidArgs(`Directory not found: ${dir}`);
  }
  const npos = pattern.indexOf("{N}");
  if (npos < 0 || npos >= pattern.length - 1) {
    invalidArgs("--pattern must contain the {N} placeholder");
  }
  const literalPrefix = pattern.slice(0, npos);
  const suffix = pattern.slice(npos + 3); // fixed part after {N}
  for (const entry of readdirSync(dir)) {
    if (!entry.startsWith(literalPrefix)) continue;
    const rest = entry.slice(literalPrefix.length);
    const m = rest.match(/^(\d+)/);
    const digits = m?.[1];
    if (!digits) continue;
    // The {N} digit run; whatever follows must match the pattern's suffix
    // (fixed tail, or a prefix of it when the pattern has a -* tail).
    const after = rest.slice(digits.length);
    if (suffix === "" || after.startsWith(suffix.replace(/\*.*$/, ""))) {
      const n = Number(digits);
      if (n > maxNum) maxNum = n;
      if (digits.length > maxWidth) maxWidth = digits.length;
    }
  }
} else {
  if (!existsSync(file)) invalidArgs(`File not found: ${file}`);
  const content = readFileSync(file, "utf8");
  // Literal prefix, anchored at an identifier boundary so MAC-12 is not AC-12.
  const esc = prefix.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");
  const re = new RegExp(`(?<![A-Za-z0-9_])${esc}(\\d+)`, "g");
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (seen.has(m[1] as string)) continue;
    seen.add(m[1] as string);
    const n = Number(m[1]);
    if (n > maxNum) maxNum = n;
    if ((m[1] as string).length > maxWidth) maxWidth = (m[1] as string).length;
  }
}

let next = maxNum + 1;
const padWidth = width !== "" ? Number(width) : maxWidth > 0 ? maxWidth : 1;
let padded = String(next).padStart(padWidth, "0");

if (reserve) {
  // Exclusive create is the reservation: of several callers that computed the
  // same number, exactly one creates the file and the others move on to the next.
  for (;;) {
    try {
      closeSync(openSync(join(dir, pattern.replace("{N}", padded)), "wx"));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") {
        logError(`Could not reserve ${pattern.replace("{N}", padded)}: ${errorMessage(e)}`);
        process.exit(1);
      }
      next += 1;
      padded = String(next).padStart(padWidth, "0");
    }
  }
}

if (pattern !== "") {
  console.log(printFilename ? pattern.replace("{N}", padded) : padded);
} else {
  console.log(full ? `${prefix}${padded}` : padded);
}
