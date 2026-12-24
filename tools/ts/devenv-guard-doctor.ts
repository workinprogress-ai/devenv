#!/usr/bin/env node
// devenv-guard-doctor — is the command guard standing? Runs the offline script contract and the static
// wiring checks (Claude and Copilot lanes) at once; `--live` adds one real host call per lane
// (user-run). The logic is in lib/domain/guard-doctor.ts.
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE, EXIT_SUCCESS } from "../lib/core/exit-codes.ts";
import { LANES, diagnose, report, startEnvOf } from "../lib/domain/guard-doctor.ts";
import type { Lane } from "../lib/domain/guard-canary.ts";
import { guardRoot, home } from "./setup-steps/lib.ts";

assertNodeFloor();

function usage(): void {
  console.log(`Usage: devenv-guard-doctor [--live [--lane claude|copilot]]

Check that the command guard is standing, and say what repairs it when it is not. The Claude Code
lane and the Copilot CLI lane are checked alike.

  1. script   the real engine, run offline against a canary snapshot in each lane's dialect: it
              refuses what it must (in the form that host reads), allows the rest, and fails
              closed on bad input and on a missing snapshot
  2. wiring   per lane, the hook (Claude: ~/.claude/settings.json; Copilot CLI: its own file in
              \${COPILOT_HOME:-~/.copilot}/hooks) against the opt-out file; then the tier snapshot
              (and whether it is stale against the descriptors, with the command that
              regenerates it), the grants in force with their expiry, and any project
              settings file under the workspace that sets disableAllHooks; then, as warnings
              that never fail the run, whether the toolbox's read-only trees are locked and
              whether any locked file differs from its git HEAD, and whether the command
              stand-ins are there, found first on PATH, not switched off by a DEVENV_IN_TOOL
              left in the session, and refusing their canary command
  3. live     with --live: one real host call per lane that tries a prohibited command and must
              be refused, and one that tries the stand-ins' canary. It starts the host and needs your login; run it yourself. A lane whose
              host is not installed is reported as skipped; with --lane it is a failure.

Exit codes: 0 every check passed; 1 a check failed; 2 usage.

Options:
  --live                  Add the live check
  --lane <claude|copilot> With --live: check only that lane
${usageCommonFlags({ noDryRun: true, noDevenv: true })}`);
}

let live: boolean | Lane = false;
try {
  const cli = toolCli({
    name: "devenv-guard-doctor",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    allowPositionals: false,
    options: { live: { type: "boolean", default: false }, lane: { type: "string" } },
  });
  if (cli.common.help) {
    usage();
    process.exit(EXIT_SUCCESS);
  }
  const lane = cli.values["lane"];
  if (lane !== undefined && cli.values["live"] !== true) throw new Error("--lane only applies with --live");
  if (lane !== undefined && !(LANES as readonly string[]).includes(lane as string)) throw new Error(`--lane must be one of: ${LANES.join(", ")}`);
  live = lane !== undefined ? (lane as Lane) : cli.values["live"] === true;
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

try {
  const checks = diagnose({ home: home(), root: guardRoot(), env: process.env, now: Date.now(), callerEnv: startEnvOf(process.ppid) }, live);
  console.log(report(checks));
  process.exit(checks.every((c) => c.ok) ? EXIT_SUCCESS : EXIT_GENERAL_ERROR);
} catch (err) {
  console.error(errorMessage(err));
  process.exit(EXIT_GENERAL_ERROR);
}
