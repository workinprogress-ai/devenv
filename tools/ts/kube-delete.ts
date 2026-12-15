// kube-delete — delete one job, cronjob or configmap, guarded.
// Refuse a kind outside the allowlist BEFORE touching kubectl, resolve the name fragment to exactly
// one object (refuses on zero/multiple), show it, require confirmation, then delete. Pods have their
// own tool. Guard contract: multi-match exits 3, refusal exits 2, declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirmMutationOrExit, resolveNamespaceOrExit, resolveOneOrExit } from "../lib/ui/kube-mutation.ts";
import { applyKubeContext, currentContext, listResources, spawnKubectl, spawnKubectlInherit } from "../lib/domain/kube/kube.ts";

assertNodeFloor();

/** The kinds this tool deletes, by the spellings a caller may use. */
const KINDS: Readonly<Record<string, string>> = {
  job: "job",
  jobs: "job",
  cronjob: "cronjob",
  cronjobs: "cronjob",
  cj: "cronjob",
  configmap: "configmap",
  configmaps: "configmap",
  cm: "configmap",
};

function usage(): never {
  console.log(`Usage: kube-delete <kind> <name-part> [-n|--namespace NS]

Delete the one object of <kind> whose name matches name-part. Kinds: job, cronjob, configmap.
Refuses on zero or multiple matches so a partial name can never delete an unintended object.
Pods are deleted with kube-pod-delete; other kinds have no sanctioned delete.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --context NAME         Kubernetes context for every kubectl call (default: the active context)
  -n, --namespace NS     Namespace`);
  process.exit(0);
}

let kindInput = "";
let part = "";
let nsInput = "";
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-delete",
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
  kindInput = (cli.positionals[0] ?? "").toLowerCase();
  part = cli.positionals[1] ?? "";
  nsInput = (cli.values.namespace as string | undefined) ?? (cli.values.n as string | undefined) ?? "";
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (kindInput === "" || part === "") {
  logError("usage: kube-delete <kind> <name-part> [-n|--namespace <ns>]");
  process.exit(EXIT_MISUSE);
}
if (["pod", "pods", "po"].includes(kindInput)) {
  logError("Pods are deleted with kube-pod-delete");
  process.exit(EXIT_MISUSE);
}
const kind = KINDS[kindInput];
if (kind === undefined) {
  logError(`Refusing to delete kind '${kindInput}': kube-delete handles job, cronjob and configmap only`);
  process.exit(EXIT_MISUSE);
}

const ns = resolveNamespaceOrExit(nsInput);
const name = resolveOneOrExit((o) => listResources(`${kind}s`, o), { namespace: ns, filter: part });

const shown = spawnKubectl(["get", kind, name, "-n", ns]);
const preview = shown.stdout.split("\n").filter((l) => l !== "");
await confirmMutationOrExit({ change: `delete ${kind} '${name}' in namespace ${ns} (context ${currentContext()})`, assumeYes, preview });

console.log(`Deleting ${kind}: ${name}...`);
const r = spawnKubectlInherit(["delete", kind, name, "-n", ns]);
process.exit(r.status);
