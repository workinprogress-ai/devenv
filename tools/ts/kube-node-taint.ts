// kube-node-taint — list, add or remove a taint on the one node matching a name part, guarded.
// With no taint it is a read: it prints the node's taints. Adding or removing needs the taint in the
// KEY[=VALUE]:EFFECT spelling that kube-pod-tolerate also takes, shows the current taints, and requires
// confirmation. Guard contract: multi-match exits 3, refusal exits 2, declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirmMutationOrExit, resolveOneOrExit } from "../lib/ui/kube-mutation.ts";
import { applyKubeContext, currentContext, getResourceJson, listResources, spawnKubectlInherit } from "../lib/domain/kube/kube.ts";
import { formatTaint, parseTaint, taintsMatching, taintsOfNodeJson } from "../lib/domain/kube/taint.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: kube-node-taint <node-name-part> [TAINT] [--remove]

With no TAINT, list the taints on the one node matching node-name-part (nothing is changed).
With TAINT, put it on the node, or with --remove take it off.

TAINT is KEY[=VALUE]:EFFECT, e.g. dedicated=gpu:NoSchedule. EFFECT is NoSchedule (no new pods),
PreferNoSchedule (avoid if possible) or NoExecute (also evicts running pods that do not tolerate it).
Let a workload run on a tainted node with kube-pod-tolerate, using the same TAINT text.
Refuses on zero or multiple node matches.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --remove               Remove TAINT instead of adding it
  --context NAME         Kubernetes context for every kubectl call (default: the active context)`);
  process.exit(0);
}

let part = "";
let taintText = "";
let remove = false;
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-node-taint",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      context: { type: "string" },
      remove: { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
    },
  });
  if (cli.common.help) usage();
  applyKubeContext(cli.values["context"]);
  part = cli.positionals[0] ?? "";
  taintText = cli.positionals[1] ?? "";
  remove = cli.values["remove"] === true;
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (part === "") {
  logError("usage: kube-node-taint <node-name-part> [KEY[=VALUE]:EFFECT] [--remove]");
  process.exit(EXIT_MISUSE);
}
if (remove && taintText === "") {
  logError("--remove needs the taint to remove: kube-node-taint <node-name-part> KEY[=VALUE]:EFFECT --remove");
  process.exit(EXIT_MISUSE);
}
let taint: ReturnType<typeof parseTaint> | undefined;
if (taintText !== "") {
  try {
    taint = parseTaint(taintText);
  } catch (err) {
    logError(errorMessage(err));
    process.exit(EXIT_MISUSE);
  }
}

const node = resolveOneOrExit((o) => listResources("nodes", o), { filter: part });
const nodeJson = getResourceJson("node", node);
const current = taintsOfNodeJson(nodeJson);
const currentLines = current.length === 0 ? [`node ${node} has no taints`] : [`taints on ${node}:`, ...current.map((t) => `  ${t}`)];

if (taint === undefined) {
  for (const line of currentLines) console.log(line);
  process.exit(0);
}

const wanted = taint;
const spelled = formatTaint(wanted);
// kubectl removes every taint with this key and effect, whatever its value: name each one before the confirmation.
const removed = remove ? taintsMatching(nodeJson, wanted.key, wanted.effect) : [];
if (remove && removed.length === 0) {
  logError(`node '${node}' has no taint with key ${taint.key} and effect ${taint.effect}; nothing was changed`);
  process.exit(EXIT_MISUSE);
}
const note =
  !remove && taint.effect === "NoExecute" ? ["NoExecute also evicts the running pods on this node that do not tolerate it"] : [];
const removing = remove ? [`removes every taint with key ${taint.key} and effect ${taint.effect}, whatever its value:`, ...removed.map((t) => `  ${t}`)] : [];
const verb = remove ? "remove" : "add";
await confirmMutationOrExit({
  change: `${verb} taint ${remove ? `${taint.key}:${taint.effect} (any value)` : spelled} ${remove ? "from" : "on"} node '${node}' (context ${currentContext()})`,
  assumeYes,
  preview: [...currentLines, ...removing, ...note],
});

const r = spawnKubectlInherit(["taint", "nodes", node, remove ? `${taint.key}:${taint.effect}-` : spelled]);
process.exit(r.status);
