// kube-node-cordon — mark the one node matching a name part unschedulable, guarded.
// Resolve the fragment to exactly one node (refuses on zero/multiple), show it, require confirmation,
// then cordon. Running pods stay; only new scheduling stops. Guard contract: multi-match exits 3,
// refusal exits 2, declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirmMutationOrExit, resolveOneOrExit } from "../lib/ui/kube-mutation.ts";
import { applyKubeContext, currentContext, listResources, spawnKubectl, spawnKubectlInherit } from "../lib/domain/kube/kube.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: kube-node-cordon <node-name-part>

Mark the one node matching node-name-part unschedulable: running pods stay, nothing new is
scheduled onto it. Undo with kube-node-uncordon. Refuses on zero or multiple matches.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --context NAME         Kubernetes context for every kubectl call (default: the active context)`);
  process.exit(0);
}

let part = "";
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-node-cordon",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: { context: { type: "string" }, yes: { type: "boolean", default: false } },
  });
  if (cli.common.help) usage();
  applyKubeContext(cli.values["context"]);
  part = cli.positionals[0] ?? "";
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (part === "") {
  logError("usage: kube-node-cordon <node-name-part>");
  process.exit(EXIT_MISUSE);
}

const node = resolveOneOrExit((o) => listResources("nodes", o), { filter: part });
const preview = spawnKubectl(["get", "node", node]).stdout.split("\n").filter((l) => l !== "");
await confirmMutationOrExit({ change: `cordon node '${node}' (context ${currentContext()})`, assumeYes, preview });

console.log(`Cordoning node: ${node}...`);
const r = spawnKubectlInherit(["cordon", node]);
process.exit(r.status);
