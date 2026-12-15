// kube-apply — apply, create or replace objects from manifest files, guarded.
// Read every manifest BEFORE touching kubectl, resolve the namespace, refuse a manifest that names
// another namespace or a cluster-scoped kind, let the server validate with a dry-run, show what will
// change, require confirmation, then run the write. Guard contract: refusal exits 2, declined exits 130.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { confirmMutationOrExit, resolveNamespaceOrExit } from "../lib/ui/kube-mutation.ts";
import { applyKubeContext, currentContext, spawnKubectl, spawnKubectlInherit } from "../lib/domain/kube/kube.ts";
import { clusterScopedKindsFromApiResources, readManifest } from "../lib/domain/kube/manifest.ts";

assertNodeFloor();

/** How many lines of the diff a confirmation shows; the rest is counted, not printed. */
const DIFF_PREVIEW_LINES = 200;

function usage(): never {
  console.log(`Usage: kube-apply <manifest-file> [<manifest-file> ...] [--create | --replace] [-n|--namespace NS]

Apply (default), create or replace the objects in the manifest files, in one namespace.
Refuses a manifest that names another namespace or a kind the server reports as
cluster-scoped (Namespace, ClusterRole, custom cluster-scoped resources ...), or that uses a YAML
merge key (<<). Any document with an items array is read item by item, as kubectl does. The server
validates with a dry-run first, and the objects (and, for apply, the diff against the cluster) are shown before the confirmation.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --create               kubectl create instead of apply
  --replace              kubectl replace instead of apply
  --context NAME         Kubernetes context for every kubectl call (default: the active context)
  -n, --namespace NS     Namespace`);
  process.exit(0);
}

let files: string[] = [];
let mode: "apply" | "create" | "replace" = "apply";
let nsInput = "";
let assumeYes = false;
try {
  const cli = toolCli({
    name: "kube-apply",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      namespace: { type: "string" },
      n: { type: "string" },
      context: { type: "string" },
      create: { type: "boolean", default: false },
      replace: { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
    },
  });
  if (cli.common.help) usage();
  applyKubeContext(cli.values["context"]);
  files = cli.positionals;
  if (cli.values["create"] === true && cli.values["replace"] === true) {
    throw new Error("--create and --replace are mutually exclusive");
  }
  mode = cli.values["create"] === true ? "create" : cli.values["replace"] === true ? "replace" : "apply";
  nsInput = (cli.values.namespace as string | undefined) ?? (cli.values.n as string | undefined) ?? "";
  assumeYes = cli.values["yes"] === true;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (files.length === 0) {
  logError("usage: kube-apply <manifest-file> [<manifest-file> ...] [--create | --replace] [-n|--namespace <ns>]");
  process.exit(EXIT_MISUSE);
}

let objects;
let content: string;
try {
  ({ objects, content } = readManifest(files));
} catch (err) {
  logError(errorMessage(err));
  process.exit(EXIT_MISUSE);
}

const ns = resolveNamespaceOrExit(nsInput);

// The server says which kinds are cluster-scoped (including custom resources); no answer means no apply.
const scopeLookup = spawnKubectl(["api-resources", "--namespaced=false", "-o", "wide"]);
if (scopeLookup.status !== 0) {
  logError(`Could not ask the server which kinds are cluster-scoped (api-resources exited ${scopeLookup.status}); nothing was changed`);
  if (scopeLookup.stderr.trim() !== "") console.error(scopeLookup.stderr.trimEnd());
  process.exit(EXIT_GENERAL_ERROR);
}
let clusterKinds: Set<string>;
try {
  clusterKinds = clusterScopedKindsFromApiResources(scopeLookup.stdout);
} catch (err) {
  logError(`${errorMessage(err)}; nothing was changed`);
  process.exit(EXIT_GENERAL_ERROR);
}
const clusterScoped = objects.filter((o) => clusterKinds.has(o.kind));
if (clusterScoped.length > 0) {
  logError(
    `Refusing cluster-scoped objects (a namespace cannot bound them): ${clusterScoped.map((o) => `${o.kind}/${o.name}`).join(", ")}`,
  );
  process.exit(EXIT_MISUSE);
}
const elsewhere = objects.filter((o) => o.namespace !== "" && o.namespace !== ns);
if (elsewhere.length > 0) {
  logError(
    `Refusing objects that name another namespace than '${ns}': ${elsewhere.map((o) => `${o.kind}/${o.name} (${o.namespace})`).join(", ")}`,
  );
  process.exit(EXIT_MISUSE);
}

// kubectl reads the bytes checked above from stdin: the file names never reach it (no comma or URL
// interpretation) and a file edited after the confirmation changes nothing.
const stdinArgs = ["-f", "-"];
const input = { input: content };

// The server validates the whole change before anything is shown or written.
const dryRun = spawnKubectl([mode, ...stdinArgs, "-n", ns, "--dry-run=server"], input);
if (dryRun.status !== 0) {
  logError(`The server rejected the manifests (dry-run ${mode} exited ${dryRun.status}); nothing was changed`);
  if (dryRun.stderr.trim() !== "") console.error(dryRun.stderr.trimEnd());
  if (dryRun.stdout.trim() !== "") console.error(dryRun.stdout.trimEnd());
  process.exit(EXIT_GENERAL_ERROR);
}

const preview = [`${mode} in namespace ${ns}:`, ...objects.map((o) => `  ${o.kind}/${o.name}`)];
if (mode === "apply") {
  // kubectl diff exits 0 for no difference, 1 for a difference, above 1 for a failure.
  const diff = spawnKubectl(["diff", ...stdinArgs, "-n", ns], input);
  if (diff.status > 1) {
    logError(`kubectl diff failed (exit ${diff.status}); nothing was changed`);
    if (diff.stderr.trim() !== "") console.error(diff.stderr.trimEnd());
    process.exit(EXIT_GENERAL_ERROR);
  }
  const lines = diff.stdout.split("\n").filter((l) => l !== "");
  preview.push(diff.status === 0 ? "no differences from the cluster" : "differences from the cluster:");
  preview.push(...lines.slice(0, DIFF_PREVIEW_LINES));
  if (lines.length > DIFF_PREVIEW_LINES) preview.push(`... ${lines.length - DIFF_PREVIEW_LINES} more diff lines not shown`);
}

const change = `${mode} ${objects.length} object(s) from ${files.join(", ")} in namespace ${ns} (context ${currentContext()})`;
await confirmMutationOrExit({ change, assumeYes, preview });

const r = spawnKubectlInherit([mode, ...stdinArgs, "-n", ns], input);
process.exit(r.status);
