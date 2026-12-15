// ui/kube-metadata-tool.ts — the flow of kube-pod-label and kube-pod-annotate, which differ only in
// the verb: validate the KEY=VALUE / KEY- edits before kubectl, resolve one workload, show each touched
// key's current and new value, confirm, then run the kubectl verb. Guard contract: multi-match exits 3,
// refusal exits 2, declined exits 130.

import { errorMessage, logError } from "../core/logging.ts";
import { EXIT_MISUSE } from "../core/exit-codes.ts";
import type { toolCli } from "../core/cli.ts";
import { usageCommonFlags } from "../core/cli.ts";
import { confirmMutationOrExit, resolveNamespaceOrExit, resolveOneOrExit } from "./kube-mutation.ts";
import { applyKubeContext, currentContext, getResourceJson, listResources, spawnKubectlInherit } from "../domain/kube/kube.ts";

export type MetadataVerb = "label" | "annotate";

/** The kinds these tools reach, by the spellings a caller may use. */
const KINDS: Readonly<Record<string, string>> = {
  deployment: "deployment",
  deployments: "deployment",
  deploy: "deployment",
  statefulset: "statefulset",
  statefulsets: "statefulset",
  sts: "statefulset",
  pod: "pod",
  pods: "pod",
  po: "pod",
};

const KEY = /^([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\/)?[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const LABEL_VALUE = /^([A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?)?$/;

interface Edit {
  key: string;
  /** undefined removes the key. */
  value: string | undefined;
}

function parseEdit(verb: MetadataVerb, text: string): Edit {
  if (text.endsWith("-") && !text.includes("=")) {
    const key = text.slice(0, -1);
    if (!KEY.test(key)) throw new Error(`'${key}' is not a valid ${verb} key`);
    return { key, value: undefined };
  }
  const eq = text.indexOf("=");
  if (eq <= 0) throw new Error(`Expected KEY=VALUE or KEY-, got: '${text}'`);
  const key = text.slice(0, eq);
  const value = text.slice(eq + 1);
  if (!KEY.test(key)) throw new Error(`'${key}' is not a valid ${verb} key`);
  if (verb === "label" ? !LABEL_VALUE.test(value) || value.length > 63 : /[\n\0]/.test(value)) {
    throw new Error(`'${value}' is not a valid ${verb} value`);
  }
  return { key, value };
}

/** The options both tools take. */
export const METADATA_OPTIONS = {
  namespace: { type: "string" },
  n: { type: "string" },
  context: { type: "string" },
  kind: { type: "string" },
  overwrite: { type: "boolean", default: false },
  yes: { type: "boolean", default: false },
} as const;

export async function runMetadataTool(verb: MetadataVerb, cli: ReturnType<typeof toolCli>): Promise<void> {
  const tool = verb === "label" ? "kube-pod-label" : "kube-pod-annotate";
  const noun = verb === "label" ? "labels" : "annotations";
  const field = verb === "label" ? "labels" : "annotations";

  function usage(): never {
    console.log(`Usage: ${tool} <workload-name-part> <KEY=VALUE | KEY-> ... [--kind KIND] [--overwrite] [-n|--namespace NS]

Set (KEY=VALUE) or remove (KEY-) ${noun} on the one deployment, statefulset or pod matching
workload-name-part. KIND is deployment (default), statefulset or pod. Changing a key that already has
a different value needs --overwrite. Refuses on zero or multiple matches.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --kind KIND            deployment (default), statefulset or pod
  --overwrite            Allow replacing an existing value
  --context NAME         Kubernetes context for every kubectl call (default: the active context)
  -n, --namespace NS     Namespace`);
    process.exit(0);
  }

  if (cli.common.help) usage();
  applyKubeContext(cli.values["context"]);
  const part = cli.positionals[0] ?? "";
  const editTexts = cli.positionals.slice(1);
  const kindInput = ((cli.values["kind"] as string | undefined) ?? "deployment").toLowerCase();
  const overwrite = cli.values["overwrite"] === true;
  const nsInput = (cli.values.namespace as string | undefined) ?? (cli.values.n as string | undefined) ?? "";
  const assumeYes = cli.values["yes"] === true;

  if (part === "" || editTexts.length === 0) {
    logError(`usage: ${tool} <workload-name-part> <KEY=VALUE | KEY-> ... [--kind KIND] [--overwrite] [-n|--namespace <ns>]`);
    process.exit(EXIT_MISUSE);
  }
  const kind = KINDS[kindInput];
  if (kind === undefined) {
    logError(`Unknown --kind '${kindInput}': use deployment, statefulset or pod`);
    process.exit(EXIT_MISUSE);
  }
  let edits: Edit[];
  try {
    edits = editTexts.map((t) => parseEdit(verb, t));
  } catch (err) {
    logError(errorMessage(err));
    process.exit(EXIT_MISUSE);
  }

  const ns = resolveNamespaceOrExit(nsInput);
  const name = resolveOneOrExit((o) => listResources(`${kind}s`, o), { namespace: ns, filter: part });

  const current = (JSON.parse(getResourceJson(kind, name, ns)) as { metadata?: Record<string, Record<string, string> | undefined> }).metadata?.[field] ?? {};
  const clash = edits.filter((e) => e.value !== undefined && current[e.key] !== undefined && current[e.key] !== e.value);
  if (clash.length > 0 && !overwrite) {
    logError(`Refusing to replace existing ${noun} without --overwrite: ${clash.map((e) => `${e.key} (now '${current[e.key]}')`).join(", ")}`);
    process.exit(EXIT_MISUSE);
  }

  const preview = [`${noun} on ${kind} ${name}:`];
  for (const e of edits) {
    const now = current[e.key] === undefined ? "(unset)" : `'${current[e.key]}'`;
    preview.push(`  ${e.key}: ${now} -> ${e.value === undefined ? "(removed)" : `'${e.value}'`}`);
  }
  await confirmMutationOrExit({
    change: `${verb} ${kind} '${name}' in namespace ${ns}: ${editTexts.join(" ")} (context ${currentContext()})`,
    assumeYes,
    preview,
  });

  const r = spawnKubectlInherit([verb, kind, name, "-n", ns, ...(overwrite ? ["--overwrite"] : []), ...editTexts]);
  process.exit(r.status);
}
