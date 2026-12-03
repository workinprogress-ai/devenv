#!/usr/bin/env node
// guard-doctor — is the command guard standing? Runs the offline script contract and the static
// wiring check at once; `--live` adds one real Claude call (user-run). The logic is in
// lib/domain/guard-doctor.ts.
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE, EXIT_SUCCESS } from "../lib/core/exit-codes.ts";
import { diagnose, report } from "../lib/domain/guard-doctor.ts";
import { toolbox, home } from "./setup-steps/lib.ts";

assertNodeFloor();

function usage(): void {
  console.log(`Usage: guard-doctor [--live]

Check that the command guard is standing, and say what repairs it when it is not.

  1. script   the real engine, run offline against a canary snapshot: it refuses what it must,
              allows the rest, fails closed on bad input and on a missing snapshot
  2. wiring   the hook in ~/.claude/settings.json against the enable flag, the tier snapshot
              (and whether it is stale against the descriptors, with the command that
              regenerates it), and the grants in force with their expiry
  3. live     with --live: one real Claude call that tries a prohibited command and must be
              refused. It starts Claude and needs your login; run it yourself.

Exit codes: 0 every check passed; 1 a check failed; 2 usage.

Options:
  --live                  Add the live check
${usageCommonFlags({ noDryRun: true, noDevenv: true })}`);
}

let live = false;
try {
  const cli = toolCli({
    name: "guard-doctor",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    allowPositionals: false,
    options: { live: { type: "boolean", default: false } },
  });
  if (cli.common.help) {
    usage();
    process.exit(EXIT_SUCCESS);
  }
  live = cli.values["live"] === true;
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

try {
  const checks = diagnose({ home: home(), root: toolbox(), env: process.env, now: Date.now() }, live);
  console.log(report(checks));
  process.exit(checks.every((c) => c.ok) ? EXIT_SUCCESS : EXIT_GENERAL_ERROR);
} catch (err) {
  console.error(errorMessage(err));
  process.exit(EXIT_GENERAL_ERROR);
}
