#!/usr/bin/env node
// tier-gate — the danger-gate CLI for devenv-operate's execution-plan
// lane: classify planned actions against the tier oracle (the
// destructive/restricted/prohibited gate — one danger vocabulary),
// compute the re-gate delta against a run ledger's approved set, and
// read a ledger's run state for crash reacquisition. Read-only by
// design: every verb resolves and prints; nothing mutates state (the
// writing session owns the ledger file; this tool is the machine side
// of its grammar).
//
// check: actions as JSON on stdin or a file — [{"command": "...",
// "args": [...]}] — classified; exits 0 with one tab-separated
// result line per action (disposition, key, tier, source, matched,
// license, route); exit 1 when any action is unknown (the census-gap
// stop signal — the gated set is still printed first) or the input is
// unparseable.
// delta: --ledger <path> + proposed actions — the re-gate set (newly
// gated actions whose keys are not in the ledger's approved set).
// state: --ledger <path> — the active run's reacquirable state.
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { readFileSync } from "node:fs";
import {
  classifyActions,
  reGateDelta,
  type PlannedAction,
} from "../lib/domain/tier-gate.ts";
import {
  parseRunState,
  RunLedgerParseError,
} from "../lib/domain/run-ledger.ts";

assertNodeFloor();

function usage(): void {
  console.log(`Usage: tier-gate check [ACTIONS.json] | delta --ledger PATH ACTIONS.json | state --ledger PATH

The plan-approval gate for operate runs: classify planned actions
against the caution vocabulary (dangerous = destructive |
restricted | prohibited — the oracle's tiers, one vocabulary), diff a
proposed plan against a run ledger's approved set (the re-gate delta:
benign edits never re-gate; new dangerous actions and changed args on
gated commands do), and read a run ledger's state block (crash
reacquisition). Read-only: resolves and prints; the writing session
owns the ledger file.

Actions JSON: an array of {"command": string, "args": string[]}.
args entries must be strings; args containing the approved-field
separator ("|") or tab characters are rejected — the key grammar has
no escaping (one space-joined canonical form).

Output: one tab-separated line per resolution —
disposition, key (command + args, space-joined), tier, source,
matched, license, route. state emits: runId, area, status,
env-class, approved keys (space-joined keys, " | "-separated).

Exit codes: 0 resolved (check may carry gated actions — approval is
the session's step); 1 unknown action (check/delta — the census-gap
stop, never a default tier) or unparseable ledger/actions input; 2
usage errors (unknown verb, missing --ledger, malformed argument
shapes).

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --ledger PATH           The run ledger to read (delta/state verbs)`);
}

class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

function readActions(source: string | undefined): PlannedAction[] {
  let raw: string;
  if (source === undefined || source === "-") {
    raw = readFileSync(0, "utf8");
  } else {
    try {
      raw = readFileSync(source, "utf8");
    } catch {
      throw new Error(`cannot read actions file '${source}'`);
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`actions input is not valid JSON — ${(err as Error).message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error("actions input must be a JSON array of {command, args}");
  }
  return parsed.map((entry) => {
    if (typeof entry !== "object" || entry === null) {
      throw new InputError("actions entries must be objects {command, args}");
    }
    const e = entry as { command?: unknown; args?: unknown };
    if (typeof e.command !== "string") {
      throw new InputError("actions entry missing a string 'command'");
    }
    // A non-array args value is a malformed entry, never an args-less
    // action — coercing it would re-key the action and skip subcommand
    // resolution (a destructive subcommand passed as a bare string
    // would classify at its ceiling and slip through un-gated).
    if (e.args !== undefined && !Array.isArray(e.args)) {
      throw new InputError(
        `actions entry 'args' must be an array of strings (got ${typeof e.args})`,
      );
    }
    const args = Array.isArray(e.args) ? e.args : [];
    for (const arg of args) {
      if (typeof arg !== "string") {
        throw new InputError("actions entry 'args' must be strings");
      }
      // The key grammar has no escaping — separator-bearing args could
      // alias distinct actions (tab) or destroy the approved field
      // (pipe). Rejected loudly, never silently re-keyed.
      if (arg.includes("|") || arg.includes("\t")) {
        throw new InputError(
          `actions arg '${arg}' contains a key-grammar separator (| or tab) — the canonical key has no escaping`,
        );
      }
    }
    return { command: e.command, args: args as string[] };
  });
}

function printResolutions(resolutions: ReturnType<typeof classifyActions>): void {
  // Keys are the canonical space-joined form (the module's actionKey) —
  // printed verbatim so check output, the ledger's approved field, and
  // delta matching are byte-identical (the approval round trip).
  for (const r of resolutions) {
    const parts = [
      r.disposition,
      r.key,
      r.resolution?.tier ?? "unknown",
      r.resolution?.source ?? "-",
      r.resolution?.matched ?? "-",
      r.resolution?.license?.join(",") ?? "-",
      r.resolution?.route ?? "-",
    ];
    console.log(parts.join("\t"));
  }
}

try {
  const cli = toolCli({
    name: "tier-gate",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      ledger: { type: "string", default: "" },
    },
  });
  if (cli.common.help) {
    usage();
    process.exit(0);
  }
  const verb = cli.positionals[0] ?? "";
  if (verb === "") {
    console.error("tier-gate: missing verb (check | delta | state)");
    console.error("Use --help for usage information");
    process.exit(EXIT_MISUSE);
  }
  const ledgerPath = (cli.values as { ledger?: string }).ledger ?? "";
  const actionsSource = cli.positionals[1];

  if (verb === "check") {
    // A --ledger flag on check is a caller who meant delta: the flag
    // is refused loudly, never silently ignored.
    if (ledgerPath !== "") {
      console.error("tier-gate: check does not take --ledger (did you mean delta?)");
      console.error("Use --help for usage information");
      process.exit(EXIT_MISUSE);
    }
    if ((actionsSource === undefined || actionsSource === "-") && process.stdin.isTTY === true) {
      console.error(
        "tier-gate: no actions file given and stdin is a terminal — pipe actions JSON or pass a file path",
      );
      process.exit(EXIT_MISUSE);
    }
    let actions: PlannedAction[];
    try {
      actions = readActions(actionsSource);
    } catch (err) {
      // Input parse failures are the input-failure class: exit 1,
      // same as an unparseable ledger (usage errors stay at 2).
      console.error(errorMessage(err));
      process.exit(EXIT_GENERAL_ERROR);
    }
    const resolutions = classifyActions(actions);
    printResolutions(resolutions);
    const unknown = resolutions.filter((r) => r.disposition === "unknown");
    if (unknown.length > 0) {
      for (const u of unknown) {
        console.error(
          `tier-gate: '${u.action.command}' is not declared anywhere — the census-gap lane, never a default tier`,
        );
      }
      process.exit(EXIT_GENERAL_ERROR);
    }
    process.exit(0);
  }

  if (verb === "delta") {
    if (ledgerPath === "") {
      console.error("tier-gate: delta requires --ledger PATH");
      console.error("Use --help for usage information");
      process.exit(EXIT_MISUSE);
    }
    if ((actionsSource === undefined || actionsSource === "-") && process.stdin.isTTY === true) {
      console.error(
        "tier-gate: no actions file given and stdin is a terminal — pipe actions JSON or pass a file path",
      );
      process.exit(EXIT_MISUSE);
    }
    let actions: PlannedAction[];
    try {
      actions = readActions(actionsSource);
    } catch (err) {
      console.error(errorMessage(err));
      process.exit(EXIT_GENERAL_ERROR);
    }
    let approvedKeys: string[];
    try {
      approvedKeys = parseRunState(readFileSync(ledgerPath, "utf8")).approvedKeys;
    } catch (err) {
      console.error(
        `tier-gate: cannot parse run ledger '${ledgerPath}' — ${errorMessage(err)}`,
      );
      process.exit(EXIT_GENERAL_ERROR);
    }
    const resolutions = classifyActions(actions);
    const unknown = resolutions.filter((r) => r.disposition === "unknown");
    if (unknown.length > 0) {
      for (const u of unknown) {
        console.error(
          `tier-gate: '${u.action.command}' is not declared anywhere — the census-gap lane, never a default tier`,
        );
      }
      process.exit(EXIT_GENERAL_ERROR);
    }
    const delta = reGateDelta(approvedKeys, actions);
    printResolutions(delta);
    process.exit(0);
  }

  if (verb === "state") {
    if (ledgerPath === "") {
      console.error("tier-gate: state requires --ledger PATH");
      console.error("Use --help for usage information");
      process.exit(EXIT_MISUSE);
    }
    try {
      const state = parseRunState(readFileSync(ledgerPath, "utf8"));
      console.log(
        [
          state.runId,
          state.area,
          state.status,
          state.envClass ?? "-",
          state.approvedKeys.join(" | "),
        ].join("\t"),
      );
    } catch (err) {
      if (err instanceof RunLedgerParseError) {
        console.error(`tier-gate: ${err.message}`);
        process.exit(EXIT_GENERAL_ERROR);
      }
      console.error(
        `tier-gate: cannot read run ledger '${ledgerPath}' — ${errorMessage(err)}`,
      );
      process.exit(EXIT_GENERAL_ERROR);
    }
    process.exit(0);
  }

  console.error(`tier-gate: unknown verb '${verb}' (check | delta | state)`);
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}
