// kube-rollout-undo — roll a deployment back to its previous (or a given) revision, guarded.
// Validate the revision numerically BEFORE touching kubectl, resolve the
// deployment fragment to exactly one match (refuses on zero/multiple), require
// confirmation, then roll back. Guard contract: multi-match exits 3,
// refusal exits 2, declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_CONFLICT, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirmMutationOrExit, resolveNamespaceOrExit } from "../lib/ui/kube-mutation.ts";
import { applyKubeContext, currentContext, spawnKubectlInherit } from "../lib/domain/kube/kube.ts";
import { listDeployments, resolveSingleMatch } from "../lib/domain/kube/kube.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: kube-rollout-undo <deployment-name-part> [--to-revision N] [-n|--namespace NS]

Roll the one deployment matching deployment-name-part back to its previous
revision, or to revision N. Refuses on zero or multiple matches so a partial
name can never roll back an unintended workload.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --to-revision N        Revision to roll back to (default: the previous one)
  --context NAME         Kubernetes context for every kubectl call (default: the active context)
  -n, --namespace NS     Namespace`);
  process.exit(0);
}

let depPart = "";
let revision = "";
let extraPositionals = 0;
let nsInput = "";
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-rollout-undo",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      namespace: { type: "string" },
      n: { type: "string" },
      context: { type: "string" },
      "to-revision": { type: "string" },
      yes: { type: "boolean", default: false },
    },
  });
  if (cli.common.help) usage();
  applyKubeContext(cli.values["context"]);
  depPart = cli.positionals[0] ?? "";
  extraPositionals = cli.positionals.length - 1;
  revision = (cli.values["to-revision"] as string | undefined) ?? "";
  nsInput = (cli.values.namespace as string | undefined) ?? (cli.values.n as string | undefined) ?? "";
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (depPart === "" || extraPositionals > 0) {
  logError("usage: kube-rollout-undo <deployment-name-part> [--to-revision N] [-n|--namespace <ns>]");
  process.exit(EXIT_MISUSE);
}

// The revision must be a positive integer before anything touches kubectl.
if (revision !== "" && !/^[1-9][0-9]*$/.test(revision)) {
  logError(`Revision must be a positive integer, got: '${revision}'`);
  process.exit(EXIT_MISUSE);
}

const ns = resolveNamespaceOrExit(nsInput);

const match = resolveSingleMatch((o) => listDeployments(o), { namespace: ns, filter: depPart });
if (match.kind === "none") {
  logError(match.message);
  process.exit(EXIT_MISUSE);
}
if (match.kind === "ambiguous") {
  logError(`Pattern '${depPart}' matches ${match.matches.length} resources — be more specific:`);
  console.error(match.matches.join("\n"));
  process.exit(EXIT_CONFLICT);
}
const deployment = match.name;

const kubeContext = currentContext();
const target = revision === "" ? "the previous revision" : `revision ${revision}`;
const change = `roll back deployment '${deployment}' to ${target} in namespace ${ns} (context ${kubeContext})`;
await confirmMutationOrExit({ change, assumeYes });

console.log(`Rolling back deployment: ${deployment} to ${target}...`);
const r = spawnKubectlInherit(["rollout", "undo", "deployment", deployment, ...(revision === "" ? [] : [`--to-revision=${revision}`]), "-n", ns]);
process.exit(r.status);
