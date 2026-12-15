#!/usr/bin/env node
// devenv-guard-unlisted — the user chooses what the command guard does with programs no descriptor
// describes. Needs a terminal and a typed confirmation to change; the guard refuses every agent
// call to it. The logic is in lib/domain/guard-unlisted.ts.
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { unlistedPath } from "../guard/unlisted.ts";
import { USAGE, realTerminal, runGuardUnlisted } from "../lib/domain/guard-unlisted.ts";

assertNodeFloor();

let words: readonly string[];
try {
  const cli = toolCli({
    name: "devenv-guard-unlisted",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {},
  });
  if (cli.common.help) {
    console.log(`${USAGE}\n\nOptions:\n${usageCommonFlags({ noDryRun: true, noDevenv: true })}`);
    process.exit(0);
  }
  words = cli.positionals;
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

process.exit(
  runGuardUnlisted(words, {
    ...realTerminal(),
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    file: unlistedPath(process.env),
  }),
);
