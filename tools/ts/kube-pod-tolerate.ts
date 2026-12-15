// kube-pod-tolerate — let one deployment or statefulset run on nodes carrying a taint, guarded.
// Takes the taint in the KEY[=VALUE]:EFFECT spelling kube-node-taint lists, reads the workload's
// existing tolerations and appends one (a plain patch of the list would replace it), shows what will
// change, requires confirmation, then patches. Guard contract: multi-match exits 3, refusal exits 2,
// declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirmMutationOrExit, resolveNamespaceOrExit, resolveOneOrExit } from "../lib/ui/kube-mutation.ts";
import {
  applyKubeContext,
  currentContext,
  getResourceJson,
  listDeployments,
  listStatefulsets,
  spawnKubectlInherit,
} from "../lib/domain/kube/kube.ts";
import { describeToleration, parseTaint, tolerationFor, toleratesTaint, type Toleration } from "../lib/domain/kube/taint.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: kube-pod-tolerate <workload-name-part> <TAINT> [-n|--namespace NS]

Let the one deployment or statefulset matching workload-name-part run on nodes carrying TAINT.
TAINT is KEY[=VALUE]:EFFECT, the text kube-node-taint prints. The workload's existing tolerations
are kept; a taint it already tolerates is reported and nothing is changed.

This edits the live workload, so its pods are replaced (a rolling update). Where a GitOps
controller manages the workload, the next sync can revert the change: put the durable toleration
in the chart or manifest.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --context NAME         Kubernetes context for every kubectl call (default: the active context)
  -n, --namespace NS     Namespace`);
  process.exit(0);
}

let part = "";
let taintText = "";
let nsInput = "";
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-pod-tolerate",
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
  part = cli.positionals[0] ?? "";
  taintText = cli.positionals[1] ?? "";
  nsInput = (cli.values.namespace as string | undefined) ?? (cli.values.n as string | undefined) ?? "";
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (part === "" || taintText === "") {
  logError("usage: kube-pod-tolerate <workload-name-part> <KEY[=VALUE]:EFFECT> [-n|--namespace <ns>]");
  process.exit(EXIT_MISUSE);
}
let taint;
try {
  taint = parseTaint(taintText);
} catch (err) {
  logError(errorMessage(err));
  process.exit(EXIT_MISUSE);
}

const ns = resolveNamespaceOrExit(nsInput);
// Deployments and statefulsets are searched together, so a fragment that fits one of each is ambiguous.
const workload = resolveOneOrExit(
  (o) => [...listDeployments(o).map((n) => `deployment/${n}`), ...listStatefulsets(o).map((n) => `statefulset/${n}`)],
  { namespace: ns, filter: part },
);
const [kind, name] = workload.split("/") as [string, string];

const existing = (JSON.parse(getResourceJson(kind, name, ns)) as { spec?: { template?: { spec?: { tolerations?: Toleration[] } } } }).spec
  ?.template?.spec?.tolerations;
const current = existing ?? [];
if (toleratesTaint(current, taint)) {
  console.log(`${kind} ${name} already tolerates ${taintText}; nothing changed`);
  process.exit(0);
}

const toleration = tolerationFor(taint);
const patch =
  existing == null
    ? [{ op: "add", path: "/spec/template/spec/tolerations", value: [toleration] }]
    : [{ op: "add", path: "/spec/template/spec/tolerations/-", value: toleration }];
const preview = [
  current.length === 0 ? `${kind} ${name} has no tolerations` : `tolerations on ${kind} ${name}:`,
  ...current.map((t) => `  ${describeToleration(t)}`),
  `will add: ${describeToleration(toleration)}`,
  "the pod template changes, so the workload's pods will be replaced",
  "a GitOps sync can revert this live change; put the durable toleration in the chart or manifest",
];
await confirmMutationOrExit({
  change: `let ${kind} '${name}' in namespace ${ns} tolerate ${taintText} (context ${currentContext()})`,
  assumeYes,
  preview,
});

const r = spawnKubectlInherit(["patch", kind, name, "-n", ns, "--type=json", "-p", JSON.stringify(patch)]);
process.exit(r.status);
