// kube-intercept — intercept cluster traffic into local services via
// telepresence. Mappings come from a file and/or argv, each
// DEPLOYMENT=<port-spec> resolved against the namespace's deployments and
// intercepted at the deployment level (telepresence intercept semantics:
// port-spec names a declared container port; numeric specs keep the legacy
// number-form). A native watchdog (when this run starts the daemons)
// reconnects on drop and re-establishes the intercepts; SIGINT/SIGTERM
// leaves only what this run started.
//
// Mapping forms:
//   DEPLOY=LOCAL:PORTNAME   intercept DEPLOY's port named PORTNAME → local LOCAL
//   DEPLOY=PORTNAME         same, local port resolved from the named port
//   DEPLOY=LOCAL:NUMBER     legacy numeric pod port
//   DEPLOY=NUMBER           legacy bare numeric port
// Named ports are the primary form: telepresence matches declared container
// port names; unnamed ports are not interceptable.

import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { EXIT_CONFLICT, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR } from "../lib/core/exit-codes.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { applyKubeContext, kubeContext, listDeployments, resolveNamespace, spawnKubectl } from "../lib/domain/kube/kube.ts";

assertNodeFloor();

const WATCHDOG_INTERVAL_MS = 5000;
const SCRIPT_VERSION = "2.0.0";

function usage(status = 0): never {
  (status === 0 ? console.log : console.error)(`Usage: kube-intercept [-n|--namespace <ns>] [mapping_file] DEPLOYMENT=<port-spec> [DEPLOYMENT=<port-spec> ...]

Intercept cluster traffic into local services via telepresence. Each mapping
targets a deployment; the port-spec names a declared container port (primary)
or gives a legacy numeric port. Comma-separate multiple port-specs per
deployment; mappings also load from a file (one per line, # comments).

Port-spec forms:
  LOCAL:PORTNAME   named port (e.g. api=5678:http) — telepresence matches
                   declared container port names; unnamed ports are not
                   interceptable
  PORTNAME         named port, local port = the named port's containerPort
  LOCAL:NUMBER     legacy numeric pod port
  NUMBER           legacy bare numeric port

Lifecycle: when the wrapper starts the telepresence daemons it keeps running
with a watchdog (reconnect re-establishes intercepts) — stop it with Ctrl-C
(interactive) or SIGINT/SIGTERM (exit 130, daemons stop). When attaching to
already-running daemons, interactive runs stay foreground; non-interactive
runs exit 0 after starting intercepts (the daemons hold them). With --context,
the wrapper attaches only to daemons that report that same context and refuses
otherwise, before anything mutates the cluster.

Options:
  --context NAME       Kubernetes context for every kubectl and telepresence call (default: the active context)
  -n, --namespace NS   Namespace
${usageCommonFlags({ noDryRun: true })}`);
  process.exit(status);
}

let nsInput = "";
let mappingsRaw: string[] = [];
try {
  const cli = toolCli({
    name: "kube-intercept",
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
  // Split the two causes the umbrella message conflates: a missing kubectl
  // binary vs a present-but-broken kubectl vs a reachable-binary/unreachable
  // cluster. The probe bypasses kube.ts's single-seam rule deliberately: the
  // desired semantics here is the spawn's own not-found result.
  const probe = spawnSync("kubectl", ["version", "--client"], { encoding: "utf8" });
  if (probe.error !== undefined) {
    console.error("kubectl not found on PATH — it is preinstalled in the dev container; outside it, install kubectl first");
  } else if (probe.status !== 0) {
    console.error("kubectl exists but fails to run (broken install or shim) — reinstall kubectl");
  } else {
    console.error("kubectl is present but cannot reach the cluster — check the context in use (the --context value, or the active context) and that the cluster is up");
  }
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
    // CR-tolerant: a CRLF mapping file's trailing CR otherwise fails port
    // validation invisibly (the CR renders nowhere in the error message).
    const trimmed = line.replace(/\r$/, "");
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    mappings.push(trimmed);
  }
}
mappings.push(...args);

if (mappings.length === 0) {
  usage(EXIT_MISUSE);
}

const isPortName = (value: string): boolean => /^[a-z][a-z0-9-]*$/i.test(value) && !/^[0-9]+$/.test(value);

/** Resolve a named container port's containerPort for DEPLOYMENT via
 * kubectl. Exits misuse when the deployment declares no such port — the
 * named-port form is only valid against a declared name. */
function fetchDeploymentSpec(deployment: string, portName: string, mapping: string): {
  spec?: { template?: { spec?: { containers?: Array<{ ports?: Array<{ name?: string; containerPort?: number }> }> } } };
} {
  let stdout = "";
  try {
    const r = spawnKubectl(["get", "deployment", deployment, "-n", ns, "-o", "json"]);
    if (r.status !== 0) {
      console.error(`Cannot read deployment ${deployment} to resolve port '${portName}': ${mapping}`);
      process.exit(EXIT_GENERAL_ERROR);
    }
    stdout = r.stdout;
  } catch (err) {
    console.error(errorMessage(err));
    process.exit(EXIT_GENERAL_ERROR);
  }
  // Parse failure is an environment problem (polluted output), not a mapping
  // problem — diagnose it as such instead of claiming the port is undeclared.
  try {
    return JSON.parse(stdout) as ReturnType<typeof fetchDeploymentSpec>;
  } catch {
    console.error(`kubectl returned unparseable output reading deployment ${deployment} (port '${portName}'): ${mapping}`);
    process.exit(EXIT_GENERAL_ERROR);
  }
}

function resolveContainerPort(deployment: string, portName: string, mapping: string): string {
  const spec = fetchDeploymentSpec(deployment, portName, mapping);
  for (const c of spec.spec?.template?.spec?.containers ?? []) {
    for (const p of c.ports ?? []) {
      if (p.name === portName && p.containerPort !== undefined) return String(p.containerPort);
    }
  }
  console.error(`Deployment ${deployment} declares no port named '${portName}' in mapping: ${mapping}`);
  process.exit(EXIT_MISUSE);
}

/** The deployment's declared ports (name + containerPort pairs), read once
 * per numeric-spec resolution. An empty list is a broken deployment shape —
 * deployment-level intercepts require a declared, *named* port. */
function declaredPorts(
  deployment: string,
  mapping: string,
): Array<{ name: string; containerPort: number }> {
  const spec = fetchDeploymentSpec(deployment, "", mapping);
  const ports: Array<{ name: string; containerPort: number }> = [];
  for (const c of spec.spec?.template?.spec?.containers ?? []) {
    for (const p of c.ports ?? []) {
      if (p.name !== undefined && p.name !== "" && p.containerPort !== undefined) {
        ports.push({ name: p.name, containerPort: p.containerPort });
      }
    }
  }
  return ports;
}

/** Resolve a numeric port spec to the deployment's matching declared port
 * name — the shape telepresence's deployment-level intercept addresses.
 * A bare number cannot target a deployment-level intercept (telepresence
 * matches declared port names), so the legacy numeric forms translate:
 * the declared port whose containerPort equals the number wins; a sole
 * declared port matches any number; otherwise the spec is refused with the
 * deployment's declared names listed — the user's next attempt is then one
 * copy-paste away. */
function resolveNumericToPortName(
  deployment: string,
  portNumber: string,
  mapping: string,
): string {
  const ports = declaredPorts(deployment, mapping);
  if (ports.length === 0) {
    console.error(`Deployment ${deployment} declares no named container ports — deployment-level intercepts need one (mapping: ${mapping}). Declare a port name in the deployment spec or use the DEPLOY=LOCAL:PORTNAME form.`);
    process.exit(EXIT_MISUSE);
  }
  const byNumber = ports.find((p) => String(p.containerPort) === portNumber);
  if (byNumber !== undefined) return byNumber.name;
  const first = ports[0] as { name: string; containerPort: number };
  if (ports.length === 1) return first.name;
  const declared = ports.map((p) => `${p.name} (${p.containerPort})`).join(", ");
  console.error(
    `Port ${portNumber} in mapping ${mapping} is not a declared containerPort of deployment ${deployment} — declared: ${declared}. Use a declared port name: DEPLOY=<local>:PORTNAME`,
  );
  process.exit(EXIT_MISUSE);
}

interface Intercept {
  deployment: string;
  /** "--port local:target" segments, one per port pair. */
  portArgs: string[];
}

const intercepts: Intercept[] = [];
for (const mapping of mappings) {
  const eq = mapping.indexOf("=");
  const depId = eq === -1 ? "" : mapping.slice(0, eq);
  const portSpecRaw = eq === -1 ? "" : mapping.slice(eq + 1);
  if (depId === "" || portSpecRaw === "") {
    console.error(`Invalid mapping format: ${mapping}`);
    process.exit(EXIT_MISUSE);
  }
  // Resolve the deployment (unique match required; several matches are a
  // wrong-target hazard and refuse, mirroring the pod contract).
  let deployments: string[];
  try {
    // Exact match first: the listing filter is a regex, and a regex-
    // metacharactered exact name (api.foo) could otherwise single-match a
    // different deployment (api-foo). An exact hit bypasses the filter.
    deployments = listDeployments({ namespace: ns });
    if (deployments.includes(depId)) {
      deployments = [depId];
    } else {
      try {
        const re = new RegExp(depId, "i");
        deployments = deployments.filter((d) => re.test(d));
      } catch {
        console.error(`invalid deployment name pattern: ${depId}`);
        process.exit(EXIT_MISUSE);
      }
    }
  } catch (err) {
    console.error(errorMessage(err));
    process.exit(EXIT_GENERAL_ERROR);
  }
  if (deployments.length === 0) {
    console.error(`Failed to select deployment for intercept: ${depId}`);
    process.exit(EXIT_GENERAL_ERROR);
  }
  if (deployments.length > 1) {
    // An intercept replacing the wrong deployment among several matches is a
    // silent wrong-target action — refuse, even under KUBE_NO_INTERACTIVE=1
    // (blind picking is not safe here).
    if (process.env.KUBE_NO_INTERACTIVE === "1") {
      console.error(`KUBE_NO_INTERACTIVE=1 cannot pick among ${deployments.length} deployments matching '${depId}' — pin the exact deployment name.`);
      process.exit(EXIT_CONFLICT);
    }
    console.error(`Multiple deployments match '${depId}' (${deployments.length} found) — be more specific.`);
    process.exit(EXIT_CONFLICT);
  }
  const deployment = deployments[0] as string;

  const portArgs: string[] = [];
  for (const pair of portSpecRaw.split(",")) {
    let localPort: string;
    let targetPort: string;
    if (pair.includes(":")) {
      // JS split-with-limit truncates: a third segment would vanish
      // silently (api=8080:http:grpc parsed as 8080:http). Refuse instead.
      const segments = pair.split(":");
      if (segments.length > 2) {
        console.error(`Port pair has too many ':' segments in mapping: ${mapping}`);
        process.exit(EXIT_MISUSE);
      }
      localPort = segments[0] ?? "";
      targetPort = segments[1] ?? "";
      // LOCAL:NUMBER pair: the numeric target resolves to the deployment's
      // matching declared port name (same translation as the bare form);
      // the local side stays verbatim. LOCAL:PORTNAME passes through.
      if (/^[0-9]+$/.test(targetPort)) {
        targetPort = resolveNumericToPortName(deployment, targetPort, mapping);
      }
    } else if (/^[0-9]+$/.test(pair)) {
      // Legacy bare numeric: the number resolves to the deployment's
      // matching declared port (name); the local side stays the number.
      localPort = pair;
      targetPort = resolveNumericToPortName(deployment, pair, mapping);
    } else if (isPortName(pair)) {
      // DEPLOY=PORTNAME: resolve the named port's containerPort for the
      // local side so telepresence receives a numeric local port.
      localPort = resolveContainerPort(deployment, pair, mapping);
      targetPort = pair;
    } else {
      console.error(`Port must be a name or numeric in mapping: ${mapping}`);
      process.exit(EXIT_MISUSE);
    }
    if (localPort === "" || !/^[0-9]+$/.test(localPort)) {
      console.error(`Local port must be numeric in mapping: ${mapping}`);
      process.exit(EXIT_MISUSE);
    }
    // Target: a declared port name (primary form) — numeric targets are
    // resolved to names above, so what reaches telepresence always
    // addresses a declared port. Any residual non-name is a bug in this
    // resolution chain, not a user shape; refuse it as such.
    if (!isPortName(targetPort)) {
      console.error(`Port target did not resolve to a declared port name in mapping: ${mapping}`);
      process.exit(EXIT_MISUSE);
    }
    // Pair form validates the declared name too — the bare form refuses
    // eagerly; asymmetry would push the failure into telepresence's generic
    // error after side effects have run. Same status-aware resolution path:
    // a kubectl failure must not masquerade as "port not declared".
    if (isPortName(targetPort)) resolveContainerPort(deployment, targetPort, mapping);
    portArgs.push("--port", `${localPort}:${targetPort}`);
  }
  // Duplicate mappings for one deployment would run a second `telepresence
  // intercept` under the same default intercept name — the later run
  // replaces the earlier's ports and cleanup `leave`s twice. Refuse loudly.
  if (intercepts.some((i) => i.deployment === deployment)) {
    console.error(`Duplicate mapping for deployment ${deployment} — combine the ports in one mapping (comma-separated).`);
    process.exit(EXIT_MISUSE);
  }
  intercepts.push({ deployment, portArgs });
}

function telepresenceConnected(): boolean {
  const r = spawnSync("telepresence", ["status", "--output", "json"], { encoding: "utf8" });
  try {
    const j = JSON.parse(r.stdout) as { user_daemon?: { status?: string } };
    return j.user_daemon?.status === "Connected";
  } catch {
    return false;
  }
}

interface UserDaemonStatus {
  status?: string;
  namespace?: string;
  kubernetes_context?: string;
}

function telepresenceUserDaemon(): UserDaemonStatus | undefined {
  const r = spawnSync("telepresence", ["status", "--output", "json"], { encoding: "utf8" });
  try {
    const j = JSON.parse(r.stdout) as { user_daemon?: UserDaemonStatus };
    return j.user_daemon;
  } catch {
    return undefined;
  }
}

/** The argv for a namespace-aware daemon connect. Telepresence resolves
 * intercept workloads in the daemon's connected namespace — a bare
 * `telepresence connect` lands in the context's default namespace, so a
 * non-default -n needs the flag here or every intercept fails with a
 * misleading "workload not found" (the workloads are never looked for in
 * the right namespace). */
function connectArgv(): string[] {
  return ["connect", "--namespace", ns, ...contextArgs()];
}

/** `--context NAME` for the telepresence calls that target a cluster, or nothing without an explicit context. */
function contextArgs(): string[] {
  const ctx = kubeContext();
  return ctx === undefined ? [] : ["--context", ctx];
}

function ensureOssClient(): void {
  // The OSS line is the only wall-free client; an enterprise client on PATH
  // walls connect behind an Ambassador Cloud account. Fail loud rather than
  // hang so the fix (install the pinned OSS client) is discoverable.
  const v = spawnSync("telepresence", ["version"], { encoding: "utf8" });
  const out = (v.stdout ?? "") + (v.stderr ?? "");
  if (v.status !== 0 || /enterprise/i.test(out)) {
    console.error("telepresence client is missing or enterprise-walled — install it with: install-extras telepresence (or the kubernetes-tools set)");
    process.exit(EXIT_GENERAL_ERROR);
  }
}

let watchdogTimer: ReturnType<typeof setInterval> | undefined;
/** True when this run started the telepresence daemons (vs attaching to a
 * user's pre-existing session) — cleanup only stops what we started. */
let ownsDaemons = false;

function runIntercepts(): void {
  for (const it of intercepts) {
    const r = spawnSync("telepresence", ["intercept", it.deployment, ...it.portArgs], { stdio: "inherit" });
    if (r.status !== 0) {
      if (r.status === null && r.signal === "SIGINT") cleanup(130);
      console.error(`telepresence intercept failed for deployment ${it.deployment}`);
      cleanup(EXIT_GENERAL_ERROR);
    }
  }
}

function startWatchdog(): void {
  // Native loop: poll the JSON status; reconnect when the daemon drops, and
  // re-establish the intercepts — a reconnect alone leaves zero intercepts
  // while the wrapper would keep claiming they are active.
  watchdogTimer = setInterval(() => {
    if (telepresenceConnected()) return;
    console.error("[telepresence-watchdog] not connected — reconnecting...");
    const r = spawnSync("telepresence", connectArgv(), { stdio: "inherit" });
    if (r.status !== 0) {
      if (r.status === null && r.signal === "SIGINT") cleanup(130);
      console.error("[telepresence-watchdog] reconnect failed; will retry");
      return;
    }
    console.error("[telepresence-watchdog] reconnected — re-establishing intercepts...");
    runIntercepts();
  }, WATCHDOG_INTERVAL_MS);
  watchdogTimer.unref();
}

function cleanup(exitCode = 0): never {
  console.error("\nStopping all intercepts...");
  if (watchdogTimer !== undefined) clearInterval(watchdogTimer);
  if (ownsDaemons) {
    spawnSync("telepresence", ["quit", "--stop-daemons"], { stdio: "ignore" });
  } else {
    // Leave the user's session alone; drop only this run's intercepts.
    for (const it of intercepts) spawnSync("telepresence", ["leave", it.deployment], { stdio: "ignore" });
  }
  process.exit(exitCode);
}

process.on("SIGINT", () => cleanup(130));
process.on("SIGTERM", () => cleanup(130));

ensureOssClient();

/** Refuse to attach to a daemon that is connected to another namespace or cluster than this run targets.
 * Runs before anything mutates the cluster (only reads precede it), so a refusal has no side effects. */
function refuseMismatchedDaemon(daemon: UserDaemonStatus | undefined): void {
  // Telepresence resolves intercept workloads in the daemon's connected
  // namespace; a daemon connected to another namespace fails every
  // intercept with a misleading "workload not found". Re-pointing a live
  // daemon is not possible (connect errors with "Cluster configuration
  // changed"), so the actionable fix is a daemon restart — name it.
  const daemonNs = daemon?.namespace;
  if (daemonNs !== undefined && daemonNs !== ns) {
    console.error(`telepresence daemons are connected to namespace '${daemonNs}' but the intercepts target '${ns}' — intercepts would fail with "workload not found". Quit and let this run reconnect them:`);
    const keepContext = kubeContext();
    console.error(`    telepresence quit --stop-daemons && kube-intercept ${keepContext !== undefined ? `--context ${keepContext} ` : ""}-n <ns> DEPLOY=<port-spec>`);
    process.exit(EXIT_GENERAL_ERROR);
  }
  // The same holds for the cluster: an explicit --context promises the intercepts land
  // there, and a daemon connected elsewhere would create them on the wrong cluster. A
  // daemon that does not report its context cannot be confirmed, so it refuses too.
  // Quitting is the user's call: it ends the daemons of their own session.
  const wantContext = kubeContext();
  if (wantContext !== undefined && daemon?.kubernetes_context !== wantContext) {
    const have = daemon?.kubernetes_context;
    console.error(
      have === undefined
        ? `telepresence daemons are already connected but do not report their context, so '${wantContext}' cannot be confirmed — intercepts could land on another cluster. If the daemons are yours to stop, quit them and let this run reconnect:`
        : `telepresence daemons are connected to context '${have}' but --context names '${wantContext}' — intercepts would land on the wrong cluster. If the daemons are yours to stop, quit them and let this run reconnect:`,
    );
    console.error("    telepresence quit --stop-daemons && kube-intercept --context <ctx> -n <ns> DEPLOY=<port-spec>");
    process.exit(EXIT_GENERAL_ERROR);
  }
}

// One status read decides attach vs connect, and a mismatched attach is refused before the
// traffic-manager step can mutate the cluster.
const existingDaemon = telepresenceUserDaemon();
const attaching = existingDaemon?.status === "Connected";
if (attaching) refuseMismatchedDaemon(existingDaemon);

// Ensure the OSS traffic-manager exists (install when missing). The OSS
// client does not auto-install on connect (enterprise clients do), so this
// must run before the first connect attempt. The check targets the OSS
// default manager namespace (ambassador); a manager installed elsewhere
// needs telepresence's own --manager-namespace — not expressible here yet.
let tm: { status: number };
try {
  tm = spawnKubectl(["get", "deployment", "traffic-manager", "-n", "ambassador", "--no-headers"]);
} catch (err) {
  console.error(errorMessage(err));
  process.exit(EXIT_GENERAL_ERROR);
}
if (tm.status !== 0) {
  console.log("Installing OSS traffic-manager on cluster...");
  const helm = spawnSync("telepresence", ["helm", "install", ...contextArgs()], { stdio: "inherit" });
  if (helm.status === null && helm.signal === "SIGINT") cleanup(130);
  if (helm.status !== 0) {
    console.error("telepresence helm install failed — cannot intercept without a traffic-manager");
    cleanup(EXIT_GENERAL_ERROR);
  }
}

if (!attaching) {
  console.log("Starting telepresence...");
  // Set before the connect attempt: a SIGINT during connect (partial
  // daemons already running) must take the quit-daemons cleanup path, not
  // the attach path's `leave`-against-a-half-connected-session.
  ownsDaemons = true;
  const c = spawnSync("telepresence", connectArgv(), { stdio: "inherit" });
  if (c.status === null && c.signal === "SIGINT") cleanup(130);
  if (c.status !== 0) {
    console.error("telepresence connect failed");
    cleanup(EXIT_GENERAL_ERROR);
  }
  startWatchdog();
} else {
  console.log("Telepresence already connected (attaching; daemons are left running on exit).");
}

console.log("Starting intercepts...");
runIntercepts();

if (watchdogTimer !== undefined) {
  if (process.stdin.isTTY) {
    console.log("Intercepts are active with a connection watchdog (reconnect re-establishes intercepts). To exit, press Ctrl-C.");
  } else {
    console.log("Intercepts are active with a connection watchdog (reconnect re-establishes intercepts). Non-interactive run: stop with SIGINT/SIGTERM (exit 130); the daemons stop with it.");
  }
  // Keep the process alive while the watchdog runs — in scripts as well: the
  // watchdog is the durability guarantee (a dropped daemon is reconnected and
  // the intercepts re-established). Killing the process ends that.
  setInterval(() => undefined, 1 << 30);
} else if (process.stdin.isTTY) {
  console.log("Intercepts are active (attached; no watchdog on this path). To exit, press Ctrl-C — intercepts are left, daemons untouched.");
  setInterval(() => undefined, 1 << 30);
} else {
  // Non-interactive attach: the intercepts live in the user's pre-existing
  // daemons, which outlive this process; exit clean.
  console.log("Intercepts are active (non-interactive attach; the running daemons hold them).");
  process.exit(0);
}
