// kube-set-image — change a deployment's container image(s), guarded.
// Validate every CONTAINER=IMAGE pair BEFORE touching kubectl, resolve the
// deployment fragment to exactly one match (refuses on zero/multiple), require
// confirmation, then set the image. Guard contract: multi-match exits 3,
// refusal exits 2, declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_CONFLICT, EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirm } from "../lib/ui/prompts.ts";
import { applyKubeContext, KUBE_CONFIRM_DECLINED_STATUS, currentContext, spawnKubectlInherit } from "../lib/domain/kube/kube.ts";
import { listDeployments, resolveNamespace, resolveSingleMatch } from "../lib/domain/kube/kube.ts";

assertNodeFloor();

// A container name (or * for every container) and an image reference that cannot be read as a flag.
const PAIR = /^[A-Za-z0-9*][A-Za-z0-9._-]*=[^\s=-][^\s=]*$/;

function usage(): never {
  console.log(`Usage: kube-set-image <deployment-name-part> <container>=<image> [<container>=<image> ...] [-n|--namespace NS]

Set the image of one or more containers of the one deployment matching
deployment-name-part. Refuses on zero or multiple matches so a partial name
can never change an unintended workload.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --context NAME         Kubernetes context for every kubectl call (default: the active context)
  -n, --namespace NS     Namespace`);
  process.exit(0);
}

let depPart = "";
let pairs: string[] = [];
let nsInput = "";
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-set-image",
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
  pairs = cli.positionals.slice(1);
  nsInput = (cli.values.namespace as string | undefined) ?? (cli.values.n as string | undefined) ?? "";
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (depPart === "" || pairs.length === 0) {
  logError("usage: kube-set-image <deployment-name-part> <container>=<image> [<container>=<image> ...] [-n|--namespace <ns>]");
  process.exit(EXIT_MISUSE);
}

// Every pair must be CONTAINER=IMAGE before anything touches kubectl.
const badPair = pairs.find((p) => !PAIR.test(p));
if (badPair !== undefined) {
  logError(`Expected CONTAINER=IMAGE, got: '${badPair}'`);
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
const change = `set image ${pairs.join(" ")} on deployment '${deployment}' in namespace ${ns} (context ${kubeContext})`;
if (assumeYes) {
  console.log(`confirmed: --yes ${change}`);
}
const confirmed = assumeYes
  ? true
  : process.env.YES === "1" || process.env.FORCE_YES === "1"
  ? true
  : await confirm({ message: `Proceed to ${change}?`, fallback: false });
if (!confirmed) {
  if (process.stdin.isTTY !== true) {
    console.error(`Refusing to proceed without confirmation (use --yes for the sanctioned non-interactive confirm): ${change}`);
    process.exit(EXIT_MISUSE);
  }
  console.log("Aborted.");
  process.exit(KUBE_CONFIRM_DECLINED_STATUS);
}

console.log(`Setting image on deployment: ${deployment} (${pairs.join(" ")})...`);
const r = spawnKubectlInherit(["set", "image", "deployment", deployment, ...pairs, "-n", ns]);
process.exit(r.status);
