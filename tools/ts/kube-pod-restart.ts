// kube-pod-restart — restart a deployment with `kubectl rollout restart`.
// Resolve the deployment fragment to exactly one match (refuses on
// zero/multiple), require confirmation, then roll the pods without ever
// scaling the workload down. Guard contract: multi-match exits 3, refusal
// exits 2, declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_CONFLICT, EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirm } from "../lib/ui/prompts.ts";
import {
  applyKubeContext, KUBE_CONFIRM_DECLINED_STATUS,
  currentContext,
  listDeployments,
  resolveNamespace,
  resolveSingleMatch, spawnKubectlInherit } from "../lib/domain/kube/kube.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: kube-pod-restart <deployment-name-part> [-n|--namespace NS]

Restart the one deployment matching deployment-name-part with a rolling
\`kubectl rollout restart\` (the workload is never scaled down). Refuses on zero
or multiple matches so a partial name can never restart an unintended workload.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --context NAME         Kubernetes context for every kubectl call (default: the active context)
  -n, --namespace NS     Namespace`);
  process.exit(0);
}

let depPart = "";
let nsInput = "";
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-pod-restart",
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
  nsInput = (cli.values.namespace as string | undefined) ?? (cli.values.n as string | undefined) ?? "";
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (depPart === "") {
  logError("usage: kube-pod-restart <deployment-name-part> [-n|--namespace <ns>]");
  process.exit(EXIT_MISUSE);
}

const resolution = resolveNamespace(nsInput);
if (resolution.kind === "unreachable") {
  logError(resolution.message);
  process.exit(EXIT_GENERAL_ERROR);
}
if (resolution.kind === "ambiguous") {
  logError(`Namespace '${resolution.candidate}' is ambiguous — matches: ${resolution.matches.join(" ")}`);
  process.exit(EXIT_GENERAL_ERROR);
}
if (resolution.kind === "no-match") {
  logError(`No namespace matches '${resolution.candidate}' — available: ${resolution.available.join(" ")}`);
  process.exit(EXIT_GENERAL_ERROR);
}
const ns = resolution.ns;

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
// The --yes channel (agent authority): per-invocation argv flag — the
// sanctioned non-interactive confirm for licensed in-frame agents that
// asked in conversation first. One confirmation line, argv-visible in the
// transcript. YES=1 stays guard-defeat (matrix: never a blanket env var).
if (assumeYes) {
  console.log(`confirmed: --yes restart deployment '${deployment}' (rollout restart in namespace ${ns}, context ${kubeContext})`);
}
const confirmed = assumeYes
  ? true
  : process.env.YES === "1" || process.env.FORCE_YES === "1"
  ? true
  : await confirm({ message: `Restart deployment '${deployment}' (rollout restart in namespace ${ns}, context ${kubeContext})?`, fallback: false });
if (!confirmed) {
  if (process.stdin.isTTY !== true) {
    console.error(`Refusing to proceed without confirmation (use --yes for the sanctioned non-interactive confirm): Restart deployment '${deployment}' (rollout restart in namespace ${ns}, context ${kubeContext})`);
    process.exit(EXIT_MISUSE);
  }
  console.log("Aborted.");
  process.exit(KUBE_CONFIRM_DECLINED_STATUS);
}

console.log(`Restarting deployment: ${deployment}`);
const r = spawnKubectlInherit(["rollout", "restart", "deployment", deployment, "-n", ns]);
if (!r.ok) process.exit(r.status);

console.log(`Deployment ${deployment} restarted successfully.`);
