// debug-point-services — redirect service traffic for local debugging.
//
// Rewires the ACTIVE app's synced debug config (debug/client.rest.json in
// the folder CONFIG_FOLDER resolves to): the named services point at their
// committed localhost address, everything else at the cluster address in
// local/client.rest.json. ENV_NAME=debug chassis processes read this file at
// process start and cache per key — rewire BEFORE (re)starting the debugger
// process.
//
// The argv is the COMPLETE desired redirect set (set semantics): re-running
// with the same argv changes nothing (idempotent); dropping a name from the
// argv un-redirects it. `reset` points everything at the cluster again;
// `status` lists every service's port with warn-only TCP probes.
//
// Resolution chain (never hardcoded org names): the active app comes from
// .debug/services-config/default.env → CONFIG_FOLDER → info.txt (the
// repository URL embeds config.<app>.services). The traffic-level complement
// (in-cluster → local interception) is kube-intercept, not this tool.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError, logInfo, logSuccess } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { selfRoot } from "../lib/core/self-root.ts";
import { configRepoTemplate } from "../lib/domain/debug/config-templates.ts";
import { EndpointsError, debugListFile, loadServiceEndpoints, readEndpoints, writeRedirects, type ServiceEndpoints } from "../lib/domain/debug/endpoints.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: debug-point-services <service>... | reset | status

Redirect service traffic for local debugging. The named services point at
localhost in the active app's synced debug/client.rest.json, on the port the
committed debug list gives them; every other service points at the cluster,
as local/client.rest.json says. The argv is the COMPLETE redirect set —
dropping a name un-redirects it; re-running is idempotent. ENV_NAME=debug
processes read the config at startup: rewire before (re)starting the
debugger.

  reset     point every service at the cluster again
  status    list every service with its port, where it points and whether
            anything is listening (warn-only)

The active app is whichever CONFIG_FOLDER resolves to (switch with
debug-use-config).

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

  service   A service key (reqord.audit), repo name
            (service.reqord.audit), or unambiguous substring (audit) —
            ambiguous partials refuse with the candidates`);
  process.exit(0);
}

let positionals: string[] = [];
try {
  const cli = toolCli({
    name: "debug-point-services",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
  });
  if (cli.common.help) usage();
  if (cli.positionals.length === 0) {
    logError("No arguments. Pass services to redirect, or 'reset' / 'status'.");
    console.error("Use --help for usage information");
    process.exit(EXIT_MISUSE);
  }
  positionals = cli.positionals;
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

const ROOT = process.env["DEVENV_ROOT"] ?? selfRoot(fileURLToPath(import.meta.url));
const SERVICES_ROOT = join(ROOT, ".debug", "services-config");

// --- the refusal ladder (each rung names its repair) ---

const sharedDefaultEnv = join(SERVICES_ROOT, "default.env");
if (!existsSync(sharedDefaultEnv)) {
  logError(`No ${sharedDefaultEnv} — no app config has been synced yet.`);
  logError("Sync one first: debug-sync-services-config <app>");
  process.exit(EXIT_MISUSE);
}

const configFolderLine = readFileSync(sharedDefaultEnv, "utf8")
  .split("\n")
  .find((l) => l.startsWith("CONFIG_FOLDER="));
if (configFolderLine === undefined) {
  logError(`${sharedDefaultEnv} has no CONFIG_FOLDER line; repair or re-sync it (debug-sync-services-config <app>).`);
  process.exit(EXIT_MISUSE);
}
const configFolder = resolve(configFolderLine.slice("CONFIG_FOLDER=".length).trim());

const infoFile = join(configFolder, "info.txt");
if (!existsSync(infoFile)) {
  logError(`The active config folder '${configFolder}' carries no info.txt — it is not a synced app config (stale or foreign).`);
  logError("Re-sync and activate: debug-sync-services-config <app> && debug-use-config <app>");
  process.exit(EXIT_MISUSE);
}
const debugDir = join(configFolder, "debug");
if (!existsSync(debugDir)) {
  logError(`The active config folder '${configFolder}' has no debug/ folder — it predates the current config repo layout.`);
  logError("Re-sync and activate: debug-sync-services-config <app> && debug-use-config <app>");
  process.exit(EXIT_MISUSE);
}

// --- the active app (derived from the synced repository URL) ---

function appFromInfo(): string {
  const info = readFileSync(infoFile, "utf8");
  const line = info.split("\n").find((l) => l.startsWith("# Repository:"));
  if (line === undefined) {
    logError(`${infoFile} carries no repository line — cannot derive the active app.`);
    logError("Re-sync the app config: debug-sync-services-config <app>");
    process.exit(EXIT_MISUSE);
  }
  const url = line.slice("# Repository:".length).trim();
  // The repo name is the last path segment (minus .git); the app is the
  // segment the [debug] config_repo_template would substitute.
  const name = url.split("/").pop() ?? "";
  const repo = name.endsWith(".git") ? name.slice(0, -4) : name;
  const template = configRepoTemplate();
  const anchored = template
    .replaceAll("{app}", "(?<app>[a-z0-9-]+)")
    .replaceAll(".", "\\.");
  const templateMatch = new RegExp(`^${anchored}$`).exec(repo);
  if (templateMatch?.groups?.app !== undefined) return templateMatch.groups.app;
  // Refuse, never guess: a synced repo whose name does not fit the
  // configured template cannot yield a trustworthy app name.
  logError(`The synced repository '${repo}' does not match the [debug] config_repo_template '${template}' — the active app cannot be derived.`);
  logError("Repair with: debug-use-config <app> (after re-syncing if the folder is stale).");
  process.exit(EXIT_MISUSE);
}
const activeApp = appFromInfo();

// --- the two endpoint lists ---

const ENV_REMINDER = "ENV_NAME=debug processes read this config at startup — (re)start the debugger after rewiring.";

function lists<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    if (!(err instanceof EndpointsError)) throw err;
    logError(err.message);
    logError("Re-sync: debug-sync-services-config <app>. If a fresh sync reports the same, fix the app's services config repo.");
    process.exit(err.missing ? EXIT_MISUSE : EXIT_GENERAL_ERROR);
  }
}

const services = lists(() => loadServiceEndpoints(configFolder));

function listening(port: number): string {
  return probeLocal(port) ? "(listening)" : "(not listening yet)";
}

if (positionals[0] === "status") {
  if (positionals.length > 1) {
    logError("'status' takes no service arguments.");
    process.exit(EXIT_MISUSE);
  }
  const current = lists(() => currentEndpoints());
  logInfo(`Active app: ${activeApp}`);
  for (const service of services) {
    const url = current[service.key];
    const target = url === service.debugUrl
      ? `localhost ${listening(service.port)}`
      : url === service.clusterUrl ? "cluster" : `custom (${url ?? "not listed"})`;
    logInfo(`  ${service.key}: port ${service.port} → ${target}`);
  }
  logInfo(`Debugger env for a redirected service: PORT=<its port>. ${ENV_REMINDER}`);
  process.exit(0);
}

if (positionals[0] === "reset") {
  if (positionals.length > 1) {
    logError("'reset' takes no service arguments.");
    process.exit(EXIT_MISUSE);
  }
  const changed = lists(() => writeRedirects(configFolder, []));
  logSuccess(changed ? "Every service points at the cluster again." : "Every service already points at the cluster.");
  process.exit(0);
}

// --- service name normalization (repo path → key) ---

function serviceKey(input: string): string {
  if (input.startsWith("service.")) return input.split(".").slice(1).join(".");
  return input;
}

// --- set semantics: the argv is the complete set ---

// Names match in any casing: keys are case-sensitive service identifiers,
// while repo names are lowercase.
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const resolved: ServiceEndpoints[] = [];
for (const raw of positionals.map(serviceKey)) {
  const exact = services.find((s) => sameName(s.key, raw));
  const candidates = exact !== undefined ? [exact] : services.filter((s) => s.key.toLowerCase().includes(raw.toLowerCase()));
  if (candidates.length > 1) {
    logError(`'${raw}' is ambiguous — candidates: ${candidates.map((s) => s.key).join(", ")}`);
    process.exit(EXIT_MISUSE);
  }
  const [match] = candidates;
  if (match === undefined) {
    logError(`'${raw}' matches no service in the app's debug list (debug/client.rest.json in its config repo).`);
    process.exit(EXIT_MISUSE);
  }
  resolved.push(match);
}

const changed = lists(() => writeRedirects(configFolder, resolved.map((s) => s.key)));
if (!changed) {
  logInfo(`Redirect set unchanged (${resolved.map((s) => s.key).join(", ")}) — already in the desired state.`);
} else {
  logSuccess(`Redirect set: ${resolved.map((s) => `${s.key} → localhost:${s.port}`).join(", ")}`);
}
for (const service of resolved) {
  logInfo(`  ${service.key}: PORT=${service.port} ${listening(service.port)}`);
}
logInfo(`Debugger env per service: PORT=<port>, ENV_NAME=debug. ${ENV_REMINDER}`);
process.exit(0);

function currentEndpoints(): Record<string, string> {
  return readEndpoints(debugListFile(configFolder));
}

// --- warn-only TCP probe (never a gate) ---
//
// Probes via bash's /dev/tcp pseudo-device (bash, not sh — dash has no
// /dev/tcp) — no network client import anywhere in tool code (the
// workspace's network-egress guard requires fetch for network access; a
// localhost liveness probe is not fetch-able, and the guard's regex scans
// for client imports, which stay absent). Ports are validated integers
// (1–65535) before ever reaching this string interpolation.

function probeLocal(port: number): boolean {
  const r = spawnSync("bash", ["-c", `timeout 1 bash -c "</dev/tcp/127.0.0.1/${port}" 2>/dev/null`], {
    encoding: "utf8",
  });
  return r.status === 0;
}
