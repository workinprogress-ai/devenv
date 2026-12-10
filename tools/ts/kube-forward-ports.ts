// kube-forward-ports — port-forward to one or more pods, auto-reconnecting.
// Mappings come from a file (POD=PORT or
// POD=LOCAL:PODPORT per line) and/or argv; each mapping resolves its pod
// via kube-pod-select; forwards run in parallel and reconnect until
// interrupted. SIGINT/SIGTERM stops all forwards cleanly.

import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { EXIT_CONFLICT, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { logError } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR } from "../lib/core/exit-codes.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { applyKubeContext, listPods, resolveNamespace, spawnKubectlStream } from "../lib/domain/kube/kube.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";

function usage(status = 0): never {
  (status === 0 ? console.log : console.error)(`Usage: kube-forward-ports [-n|--namespace <ns>] [mapping_file] POD=PORT or POD=LOCAL_PORT:POD_PORT [POD=PORT ...]

Forward local ports to pods. Mappings come from a mapping file and/or argv;
each value is POD=PORT (same local and pod port) or POD=LOCAL_PORT:POD_PORT.
Pods are resolved via kube-pod-select (auto-select on a unique match).
All forwards run in parallel and reconnect when they die until interrupted.

Options:
  --context NAME       Kubernetes context for every kubectl call (default: the active context)
  -n, --namespace NS   Namespace
${usageCommonFlags({ noDryRun: true })}`);
  process.exit(status);
}

let nsInput = "";
let mappingsRaw: string[] = [];
try {
  const cli = toolCli({
    name: "kube-forward-ports",
    version: SCRIPT_VERSION,
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      namespace: { type: "string", short: "n" },
      context: { type: "string" },
    },
  });
  if (cli.common.help) usage();
  applyKubeContext(cli.values["context"]);
  nsInput = (cli.values["namespace"] as string | undefined) ?? "";
  mappingsRaw = [...cli.positionals];
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}
const resolution = resolveNamespace(nsInput);
if (resolution.kind === "unreachable") {
  console.error(resolution.message);
  process.exit(EXIT_GENERAL_ERROR);
}
if (resolution.kind === "ambiguous") {
  console.error(`Namespace '${resolution.candidate}' is ambiguous — matches: ${resolution.matches.join(" ")}`);
  process.exit(EXIT_GENERAL_ERROR);
}
if (resolution.kind === "no-match") {
  console.error(`No namespace matches '${resolution.candidate}' — available: ${resolution.available.join(" ")}`);
  process.exit(EXIT_GENERAL_ERROR);
}
const ns = resolution.ns;

// Mappings: first argv entry may be a mapping file; the rest are inline.
const mappings: string[] = [];
const args = [...mappingsRaw];
if (args.length > 0 && statSync(args[0] as string, { throwIfNoEntry: false })?.isFile()) {
  const file = args.shift() as string;
  let content = "";
  try {
    content = readFileSync(file, "utf8");
  } catch (err) {
    logError(`Cannot read mapping file ${file}: ${errorMessage(err)}`);
    process.exit(EXIT_GENERAL_ERROR);
  }
  for (const line of content.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    mappings.push(line);
  }
}
mappings.push(...args);

if (mappings.length === 0) {
  usage(EXIT_MISUSE);
}

interface Forward {
  pod: string;
  localPort: string;
  podPort: string;
}

const forwards: Forward[] = [];
for (const mapping of mappings) {
  const eq = mapping.indexOf("=");
  const podId = eq === -1 ? "" : mapping.slice(0, eq);
  const portMapping = eq === -1 ? "" : mapping.slice(eq + 1);
  if (podId === "" || portMapping === "") {
    console.error(`Invalid mapping format: ${mapping}`);
    process.exit(EXIT_MISUSE);
  }
  let localPort: string;
  let podPort: string;
  if (portMapping.includes(":")) {
    const parts = portMapping.split(":", 2);
    localPort = parts[0] ?? "";
    podPort = parts[1] ?? "";
  } else {
    localPort = portMapping;
    podPort = portMapping;
  }
  if (!/^[0-9]+$/.test(localPort) || !/^[0-9]+$/.test(podPort)) {
    console.error(`Ports must be numeric in mapping: ${mapping}`);
    process.exit(EXIT_MISUSE);
  }
  // Resolve the pod via the select flow (unique match auto-selects; several
  // offer the pick; none errors).
  let pods: string[];
  try {
    pods = listPods({ namespace: ns, filter: podId });
  } catch (err) {
    console.error(errorMessage(err));
    process.exit(EXIT_GENERAL_ERROR);
  }
  if (pods.length === 0) {
    console.error(`No matching pods found for '${podId}'.`);
    process.exit(EXIT_GENERAL_ERROR);
  }
  if (pods.length > 1) {
    // A forward attaching to the wrong pod among several matches is a silent
    // wrong-target action — refuse (kube-pod-select owns interactive picking).
    // Divergence from kube-pod-select's non-TTY contract is deliberate:
    // KUBE_NO_INTERACTIVE=1 keeps first-match only for the single-match
    // case; among several matches even that env picks blind, so it errors
    // too. CI/recorded flows must pin the pod name exactly.
    if (process.env.KUBE_NO_INTERACTIVE === "1") {
      console.error(`KUBE_NO_INTERACTIVE=1 cannot pick among ${pods.length} pods matching '${podId}' — pin the exact pod name.`);
      process.exit(EXIT_CONFLICT);
    }
    console.error(`Multiple pods match '${podId}' (${pods.length} found) — be more specific.`);
    process.exit(EXIT_CONFLICT);
  }
  const pod = pods[0] as string;
  console.log(`Mapping: local port ${localPort} to pod '${pod}' on port ${podPort}.`);
  forwards.push({ pod, localPort, podPort });
}

console.log("Starting port-forwards...");
let terminated = false;

const children: ReturnType<typeof spawnKubectlStream>[] = [];

function cleanup(): void {
  console.error("\nStopping all port-forwards...");
  terminated = true;
  for (const c of children) c.kill("SIGTERM");
  spawnSync("stty", ["sane"], { stdio: "ignore" });
  process.exit(0);
}

process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);

for (const f of forwards) {
  const label = `${f.pod}:${f.localPort}->${f.podPort}`;
  const runOnce = (): void => {
    if (terminated) return;
    console.log(`[${label}] Starting port-forward...`);
    const child = spawnKubectlStream(["port-forward", "-n", ns, f.pod, `${f.localPort}:${f.podPort}`]);
    children.push(child);
    child.stdout?.on("data", (d: Buffer) => process.stdout.write(`[${label}] ${d.toString()}`));
    child.stderr?.on("data", (d: Buffer) => process.stdout.write(`[${label}] ${d.toString()}`));
    child.on("exit", () => {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      if (!terminated) {
        console.log(`[${label}] Port-forward died. Reconnecting...`);
        setTimeout(runOnce, 100);
      } else {
        console.log(`[${label}] Terminated.`);
      }
    });
  };
  runOnce();
}

// Keep the process alive while forwards run.
setInterval(() => undefined, 1 << 30);
