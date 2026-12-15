// kube-pod-scale — scale a deployment or statefulset, guarded.
// Validate replicas numerically BEFORE touching
// kubectl, resolve the name fragment to exactly one deployment or statefulset (refuses on
// zero/multiple), require confirmation, then scale. Guard contract:
// multi-match exits 3, refusal exits 2, declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirmMutationOrExit, resolveNamespaceOrExit, resolveOneOrExit } from "../lib/ui/kube-mutation.ts";
import { applyKubeContext, currentContext, listDeployments, listStatefulsets, spawnKubectlInherit } from "../lib/domain/kube/kube.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: kube-pod-scale <workload-name-part> <replicas> [-n|--namespace NS]

Scale the one deployment or statefulset matching workload-name-part to <replicas>.
Refuses on zero or multiple matches (a deployment and a statefulset both matching
count as two) so a partial name can never scale an unintended workload.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --context NAME         Kubernetes context for every kubectl call (default: the active context)
  -n, --namespace NS     Namespace`);
  process.exit(0);
}

let depPart = "";
let replicas = "";
let nsInput = "";
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-pod-scale",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      namespace: { type: "string" },
      n: { type: "string" },
      context: { type: "string" },
      yes: { type: "boolean", default: false },
    },
  });
  if (cli.common.help) usage();
  applyKubeContext(cli.values["context"]);
  depPart = cli.positionals[0] ?? "";
  replicas = cli.positionals[1] ?? "";
  nsInput = (cli.values.namespace as string | undefined) ?? (cli.values.n as string | undefined) ?? "";
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (depPart === "" || replicas === "") {
  logError("usage: kube-pod-scale <workload-name-part> <replicas> [-n|--namespace <ns>]");
  process.exit(EXIT_MISUSE);
}

// Replica count must be a non-negative integer before anything touches kubectl.
if (!/^[0-9]+$/.test(replicas)) {
  logError(`Replica count must be a non-negative integer, got: '${replicas}'`);
  process.exit(EXIT_MISUSE);
}

const ns = resolveNamespaceOrExit(nsInput);

// Deployments and statefulsets are searched together, so a fragment that fits one of each is ambiguous.
const workload = resolveOneOrExit(
  (o) => [...listDeployments(o).map((n) => `deployment/${n}`), ...listStatefulsets(o).map((n) => `statefulset/${n}`)],
  { namespace: ns, filter: depPart },
);
const [kind, name] = workload.split("/") as [string, string];

const change = `scale ${kind} '${name}' to ${replicas} replicas in namespace ${ns} (context ${currentContext()})`;
await confirmMutationOrExit({ change, assumeYes });

console.log(`Scaling ${kind}: ${name} to ${replicas} replicas...`);
const r = spawnKubectlInherit(["scale", kind, name, `--replicas=${replicas}`, "-n", ns]);
process.exit(r.status);
