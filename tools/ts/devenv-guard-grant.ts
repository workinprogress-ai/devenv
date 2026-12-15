#!/usr/bin/env node
// devenv-guard-grant — the user opens one prohibited command or form of the command guard for a
// bounded time. Needs a terminal and a typed confirmation; the guard refuses every agent call
// to it. The logic is in lib/domain/guard-grant.ts.
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { grantsPath } from "../guard/grants.ts";
import { readSetting, unlistedPath } from "../guard/unlisted.ts";
import { USAGE, realTerminal, runGuardGrant, type GrantArgs } from "../lib/domain/guard-grant.ts";

assertNodeFloor();

// The unit may carry a flag word (`pr-merge --self-approve`), so the options are the leading dashed words only;
// from the first word that is not an option on, every word belongs to the unit and its duration.
const argv = process.argv.slice(2);
const firstWord = argv.findIndex((a) => !a.startsWith("-"));
const optionArgs = firstWord === -1 ? argv : argv.slice(0, firstWord);
const unitWords = firstWord === -1 ? [] : argv.slice(firstWord);

let args: GrantArgs;
try {
  const cli = toolCli({
    name: "devenv-guard-grant",
    version: "1.0.0",
    argv: optionArgs,
    noDryRun: true,
    options: {
      list: { type: "boolean", default: false },
      revoke: { type: "boolean", default: false },
    },
  });
  if (cli.common.help) {
    console.log(`${USAGE}\n\nOptions:\n${usageCommonFlags({ noDryRun: true, noDevenv: true })}`);
    process.exit(0);
  }
  args = { list: cli.values["list"] === true, revoke: cli.values["revoke"] === true, words: [...cli.positionals, ...unitWords] };
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

process.exit(
  runGuardGrant(args, {
    ...realTerminal(),
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    now: () => Date.now(),
    file: grantsPath(process.env),
    unlistedMode: () => readSetting(unlistedPath(process.env)).mode,
  }),
);
