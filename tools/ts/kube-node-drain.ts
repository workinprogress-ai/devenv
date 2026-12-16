// kube-node-drain — cordon the one node matching a name part and evict its pods, guarded.
// Resolve the fragment to exactly one node (refuses on zero/multiple), let the server preview the
// eviction with a dry-run, require confirmation, then drain. DaemonSet pods are skipped by default;
// deleting data in emptyDir volumes is an explicit flag. The server dry-run is a failure signal, not a
// promise: it exits non-zero for a pod a disruption budget blocks as things stand (after retrying until
// its own short timeout), but it still lists that pod as "evicting" and passes when several pods share
// one budget. Guard contract: multi-match exits 3, refusal exits 2, declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirmMutationOrExit, resolveOneOrExit } from "../lib/ui/kube-mutation.ts";
import { applyKubeContext, currentContext, listResources, spawnKubectl, spawnKubectlInherit } from "../lib/domain/kube/kube.ts";

assertNodeFloor();

const DEFAULT_TIMEOUT = "5m";
const DURATION = /^[1-9][0-9]*(s|m|h)$/;
const DRY_RUN_TIMEOUT_SECONDS = 15;

function durationSeconds(duration: string): number {
  const unit = duration.slice(-1);
  return Number(duration.slice(0, -1)) * (unit === "h" ? 3600 : unit === "m" ? 60 : 1);
}

function usage(): never {
  console.log(`Usage: kube-node-drain <node-name-part> [--timeout DURATION] [--delete-emptydir-data]

Cordon the one node matching node-name-part and evict its pods so they reschedule elsewhere.
DaemonSet pods are left alone. The eviction is previewed with a server dry-run first; a pod that
a disruption budget blocks right now fails the preview, after at most 15s (or --timeout if shorter),
and the listed pods are candidates, not a promise: the real drain can still block.
Refuses on zero or multiple matches. Undo the cordon with kube-node-uncordon.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --timeout DURATION     Give up after this long, e.g. 90s, 5m, 1h (default: ${DEFAULT_TIMEOUT})
  --delete-emptydir-data Also evict pods that keep data in emptyDir volumes; that data is lost
  --context NAME         Kubernetes context for every kubectl call (default: the active context)`);
  process.exit(0);
}

let part = "";
let timeout = DEFAULT_TIMEOUT;
let deleteEmptyDir = false;
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-node-drain",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      context: { type: "string" },
      timeout: { type: "string" },
      "delete-emptydir-data": { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
    },
  });
  if (cli.common.help) usage();
  applyKubeContext(cli.values["context"]);
  part = cli.positionals[0] ?? "";
  timeout = (cli.values["timeout"] as string | undefined) ?? DEFAULT_TIMEOUT;
  deleteEmptyDir = cli.values["delete-emptydir-data"] === true;
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (part === "") {
  logError("usage: kube-node-drain <node-name-part> [--timeout DURATION] [--delete-emptydir-data]");
  process.exit(EXIT_MISUSE);
}
if (!DURATION.test(timeout)) {
  logError(`--timeout expects a duration like 90s, 5m or 1h, got: '${timeout}'`);
  process.exit(EXIT_MISUSE);
}

const node = resolveOneOrExit((o) => listResources("nodes", o), { filter: part });
const drainArgs = ["drain", node, "--ignore-daemonsets", `--timeout=${timeout}`, ...(deleteEmptyDir ? ["--delete-emptydir-data"] : [])];

// The server refuses what would block the drain (unmanaged pods, emptyDir data without the flag, a pod
// a disruption budget blocks right now) before anything is cordoned. Its stdout lists candidates only:
// a blocked pod is listed as evicting too, and pods that share one budget each pass alone.
// The dry-run retries a budget-blocked eviction until its timeout, so it gets a short one (never longer than the drain's own).
const dryRunTimeout = durationSeconds(timeout) < DRY_RUN_TIMEOUT_SECONDS ? timeout : `${DRY_RUN_TIMEOUT_SECONDS}s`;
const dryRun = spawnKubectl(["drain", node, "--ignore-daemonsets", `--timeout=${dryRunTimeout}`, ...(deleteEmptyDir ? ["--delete-emptydir-data"] : []), "--dry-run=server"]);
if (dryRun.status !== 0) {
  logError(`The drain would fail (dry-run exited ${dryRun.status}); nothing was changed`);
  if (dryRun.stderr.trim() !== "") console.error(dryRun.stderr.trimEnd());
  if (dryRun.stdout.trim() !== "") console.error(dryRun.stdout.trimEnd());
  process.exit(EXIT_GENERAL_ERROR);
}
const preview = [...dryRun.stdout.split("\n").filter((l) => l !== ""), "(eviction candidates: a disruption budget can still block one when the drain runs)"];
const change = `drain node '${node}' (timeout ${timeout}${deleteEmptyDir ? ", emptyDir data deleted" : ""}) (context ${currentContext()})`;
await confirmMutationOrExit({ change, assumeYes, preview });

console.log(`Draining node: ${node}...`);
const r = spawnKubectlInherit(drainArgs);
process.exit(r.status);
