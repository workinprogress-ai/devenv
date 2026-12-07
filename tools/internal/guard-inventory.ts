#!/usr/bin/env node
// guard-inventory — an internal, read-only report: which programs the command guard's descriptors describe.
// Sizes the command inventory from the replay corpus, the container's PATH and the install-extras catalog.
// It runs outside the guard hook, spends nothing and prints program names and counts only, never an argument.
// The logic is in lib/policy/guard-inventory.ts.
import { join } from "node:path";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE, EXIT_SUCCESS } from "../lib/core/exit-codes.ts";
import { buildReport, extrasNames, formatReport, pathExecutables, readCorpus, scanCorpus } from "../lib/policy/guard-inventory.ts";
import { loadSnapshot, resolve } from "../guard/tiers.ts";

assertNodeFloor();

const root = join(import.meta.dirname, "..", "..");
const DEFAULT_CORPUS = join(root, "tools", "tests", "fixtures", "guard-replay.jsonl");
const DEFAULT_EXTRAS = join(root, ".devcontainer", "install-extras");

function usage(): void {
  console.log(`Usage: node tools/internal/guard-inventory.ts [--all] [--corpus FILE] [--path DIRS] [--extras DIR]

Report which programs the command guard's descriptors describe. Counts the distinct programs in the
replay corpus, the executables on a PATH and the install-extras catalog, and marks each listed (some
descriptor layer in the generated tier snapshot declares it) or unlisted. Shell builtins, keywords and
path-form programs are counted apart: they are never refused as unlisted. Read-only; it prints program
names and counts, never an argument.

Run bootstrap first so the tier snapshot (tools/guard/tiers.json) exists and is current.

Exit codes: 0 report printed; 1 the tier snapshot or a source could not be read; 2 usage.

Options:
  --all             Also list the unlisted PATH-only and install-extras names (default: counts only)
  --corpus <file>   Replay corpus (default: tools/tests/fixtures/guard-replay.jsonl)
  --path <dirs>     Colon-separated directories to scan (default: $PATH)
  --extras <dir>    Install-extras directory (default: .devcontainer/install-extras)
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Environment Variables:
    PATH                        The directories scanned when --path is not given
    DEVENV_TIER_SNAPSHOT        Alternate tier snapshot file (the guard's own override)`);
}

function misuse(message: string): never {
  console.error(message);
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

const str = (v: string | boolean | undefined): string | undefined => (typeof v === "string" ? v : undefined);

let cli;
try {
  cli = toolCli({
    name: "guard-inventory",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    allowPositionals: false,
    options: {
      all: { type: "boolean", default: false },
      corpus: { type: "string" },
      path: { type: "string" },
      extras: { type: "string" },
    },
  });
} catch (err) {
  misuse(errorMessage(err));
}

if (cli.common.help) {
  usage();
  process.exit(EXIT_SUCCESS);
}

try {
  const snapshot = loadSnapshot();
  const corpusFile = str(cli.values["corpus"]) ?? DEFAULT_CORPUS;
  const corpusText = readCorpus(corpusFile);
  if (corpusText === "") throw new Error(`replay corpus ${corpusFile} is missing or empty`);
  const report = buildReport(
    {
      corpus: scanCorpus(corpusText),
      pathNames: pathExecutables(str(cli.values["path"]) ?? process.env["PATH"] ?? ""),
      extras: extrasNames(str(cli.values["extras"]) ?? DEFAULT_EXTRAS),
    },
    (program) => resolve(snapshot, program) !== null,
  );
  console.log(formatReport(report, { all: cli.values["all"] === true }));
  process.exit(EXIT_SUCCESS);
} catch (err) {
  console.error(errorMessage(err));
  process.exit(EXIT_GENERAL_ERROR);
}
