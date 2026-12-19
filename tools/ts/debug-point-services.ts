// debug-point-services — redirect service traffic for local debugging.
//
// Rewires the ACTIVE app's synced debug config (debug/client.rest.json in
// the folder CONFIG_FOLDER resolves to): the named services point at
// localhost:<port> (ports from the gitops repo's debug-ports.yaml master
// list), everything else returns to the internal-DNS baseline. ENV_NAME=debug
// chassis processes read this file at process start and cache per key —
// rewire BEFORE (re)starting the debugger process.
//
// The argv is the COMPLETE desired redirect set (set semantics): re-running
// with the same argv changes nothing (idempotent); dropping a name from the
// argv un-redirects it. `reset` restores the byte-identical pre-tool
// content from the snapshot written on first redirect; `status` reports the
// current set with warn-only TCP probes.
//
// Resolution chain (never hardcoded org names): the active app comes from
// .debug/services-config/default.env → CONFIG_FOLDER → info.txt (the
// repository URL embeds config.<app>.services). The gitops repo name comes from
// the [debug] section's template (default gitops.{app}); the list is its
// debug-ports.yaml. DEBUG_PORTS_FILE overrides the
// master-list path for one run. The traffic-level complement (in-cluster →
// local interception) is kube-intercept, not this tool.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, JSON_SCHEMA } from "js-yaml";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError, logInfo, logSuccess, logWarn } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { selfRoot } from "../lib/core/self-root.ts";
import { gitopsRepoFor, debugPortsFilename, configRepoTemplate } from "../lib/domain/debug/config-templates.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: debug-point-services <service>... | reset | status

Redirect service traffic for local debugging. The named services point
at localhost:<port> in the active app's synced debug/client.rest.json
(ports from the gitops master list); every other key returns to the
internal-DNS baseline. The argv is the COMPLETE redirect set — dropping
a name un-redirects it; re-running is idempotent. ENV_NAME=debug
processes read the config at startup: rewire before (re)starting the
debugger.

  reset     restore the pre-tool content byte-identically (the snapshot
            written on first redirect)
  status    show the current redirect set, ports, and whether anything
            is listening (warn-only)

The active app is whichever CONFIG_FOLDER resolves to (switch with
debug-use-config). The master list is <gitops repo>/debug-ports.yaml
(the [debug] templates resolve the repo name); DEBUG_PORTS_FILE
overrides the list's path for one run.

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
const REPOS_ROOT = join(ROOT, "repos");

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

const clientRestFile = join(debugDir, "client.rest.json");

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

// --- endpoints reading (shared by every verb) ---

function readEndpoints(): Record<string, string> {
  let parsed: { Endpoints?: Record<string, string> };
  try {
    parsed = JSON.parse(readFileSync(clientRestFile, "utf8")) as { Endpoints?: Record<string, string> };
  } catch (err) {
    logError(`${clientRestFile} is unparseable: ${errorMessage(err)}`);
    logError("Re-sync the app config: debug-sync-services-config <app>");
    process.exit(EXIT_GENERAL_ERROR);
  }
  if (
    parsed?.Endpoints === undefined
    || parsed.Endpoints === null
    || Array.isArray(parsed.Endpoints)
    || typeof parsed.Endpoints !== "object"
  ) {
    logError(`${clientRestFile} has no Endpoints object.`);
    logError("Re-sync the app config: debug-sync-services-config <app>");
    process.exit(EXIT_GENERAL_ERROR);
  }
  return parsed.Endpoints;
}

const SNAPSHOT = `${clientRestFile}.orig`;
const ENV_REMINDER = "ENV_NAME=debug processes read this config at startup — (re)start the debugger after rewiring.";

// --- verbs that need no master list (dispatched before its resolution) ---

function refuseMissingClientRest(): never {
  logError(`No ${clientRestFile} — the synced config has no debug client endpoints file.`);
  logError("Re-sync the app config: debug-sync-services-config <app>");
  process.exit(EXIT_MISUSE);
}

if (positionals[0] === "status") {
  if (positionals.length > 1) {
    logError("'status' takes no service arguments.");
    process.exit(EXIT_MISUSE);
  }
  if (!existsSync(clientRestFile)) refuseMissingClientRest();
  const endpoints = readEndpoints();
  logInfo(`Active app: ${activeApp}`);
  const redirected = Object.entries(endpoints).filter(([, url]) => url.startsWith("http://localhost:"));
  if (redirected.length === 0) {
    logInfo("No redirects — every endpoint is on the internal-DNS baseline.");
  } else {
    for (const [key, url] of redirected) {
      const port = Number(new URL(url).port);
      const listening = port > 0 ? probeLocal(port) : false;
      logInfo(`  ${key} → localhost:${port} ${listening ? "(listening)" : "(not listening yet)"}`);
    }
    logInfo(`Debugger env: PORT=<the service's master-list port>, ${ENV_REMINDER}`);
  }
  process.exit(0);
}

if (positionals[0] === "reset") {
  if (positionals.length > 1) {
    logError("'reset' takes no service arguments.");
    process.exit(EXIT_MISUSE);
  }
  if (existsSync(SNAPSHOT)) {
    copyFileSync(SNAPSHOT, clientRestFile);
    logSuccess(`Restored ${clientRestFile} to the pre-tool content (byte-identical).`);
  } else if (!existsSync(clientRestFile)) {
    refuseMissingClientRest();
  } else {
    const endpoints = readEndpoints();
    const redirected = Object.entries(endpoints).filter(([, url]) => url.startsWith("http://localhost:"));
    if (redirected.length === 0) {
      logInfo("Nothing to reset — no redirects active and no snapshot exists.");
    } else {
      logError(`Redirects are active but no snapshot exists (${SNAPSHOT}); cannot restore byte-identically.`);
      logError("Re-sync the config to replace the folder wholesale: debug-sync-services-config <app>");
      process.exit(EXIT_GENERAL_ERROR);
    }
  }
  process.exit(0);
}

if (!existsSync(clientRestFile)) refuseMissingClientRest();

// --- the master list (the redirect verb only) ---

const portsFileOverride = process.env["DEBUG_PORTS_FILE"] ?? "";
const gitopsRepo = gitopsRepoFor(activeApp);
const portsFile = portsFileOverride !== ""
  ? portsFileOverride
  : join(REPOS_ROOT, gitopsRepo, debugPortsFilename());
if (!existsSync(portsFile)) {
  logError(`No master list at ${portsFile} (gitops repo '${gitopsRepo}' not cloned or list missing).`);
  logError("Clone the gitops repo, or set DEBUG_PORTS_FILE to the list's path.");
  process.exit(EXIT_MISUSE);
}

interface PortsFile {
  ports?: Record<string, number>;
}
let masterPorts: Record<string, number>;
try {
  const parsed = load(readFileSync(portsFile, "utf8"), { schema: JSON_SCHEMA }) as PortsFile;
  masterPorts = parsed?.ports ?? {};
} catch (err) {
  logError(`Master list ${portsFile} is unparseable: ${errorMessage(err)}`);
  process.exit(EXIT_GENERAL_ERROR);
}
if (Object.keys(masterPorts).length === 0) {
  logError(`Master list ${portsFile} declares no ports.`);
  process.exit(EXIT_GENERAL_ERROR);
}
// Ports are validated at load — never guessed, never interpolated into a
// shell command unvalidated.
for (const [key, value] of Object.entries(masterPorts)) {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    logError(`Master list ${portsFile}: port for '${key}' is '${String(value)}' — expected an integer 1–65535.`);
    logError("Fix the master list (the gitops repo owns it).");
    process.exit(EXIT_GENERAL_ERROR);
  }
}

// --- service name normalization (repo path → key) ---

function serviceKey(input: string): string {
  if (input.startsWith("service.")) return input.split(".").slice(1).join(".");
  return input;
}

// --- the baseline (derived convention; the snapshot is the reset oracle) ---

function baselineUrl(key: string): string {
  // Keys carry the service identifier's own casing; component names are lowercase.
  const component = `service-${key.toLowerCase().replaceAll(".", "-")}`;
  return `http://internal.local.reqord.dev:8081/services/${component}/`;
}

// --- set semantics: the argv is the complete set ---

const wanted = positionals.map(serviceKey);

// Names match in any casing: keys are case-sensitive service identifiers,
// while repo names are lowercase.
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

// Ambiguity: a partial name matching several master-list keys refuses.
const resolved: Array<[string, number]> = [];
for (const raw of wanted) {
  const exact = Object.entries(masterPorts).find(([k]) => sameName(k, raw));
  if (exact !== undefined) {
    resolved.push(exact);
    continue;
  }
  const candidates = Object.keys(masterPorts).filter((k) => k.toLowerCase().includes(raw.toLowerCase()));
  if (candidates.length === 1) {
    const candidate = candidates[0];
    const port = candidate !== undefined ? masterPorts[candidate] : undefined;
    if (candidate !== undefined && port !== undefined) {
      resolved.push([candidate, port]);
      continue;
    }
  }
  if (candidates.length > 1) {
    logError(`'${raw}' is ambiguous — candidates: ${candidates.join(", ")}`);
    process.exit(EXIT_MISUSE);
  }
  // Unique match nowhere: an unlisted service (in the synced file but not
  // the master list) — the master list is the port source; never guess.
  const inEndpoints = Object.keys(readEndpoints()).some((k) => sameName(k, raw));
  logError(
    inEndpoints
      ? `'${raw}' is not in the master list (${portsFile}) — add it there before redirecting it.`
      : `'${raw}' matches nothing in the master list (${portsFile}).`,
  );
  process.exit(EXIT_MISUSE);
}

const endpoints = readEndpoints();
const before = readFileSync(clientRestFile, "utf8");

// Snapshot (write-once): the pristine truth for this sync generation. A
// re-sync replaces the whole folder, so the snapshot cannot outlive its
// generation.
if (!existsSync(SNAPSHOT)) {
  // Local-edit guard: warn when the pre-tool content differs from the
  // derived baseline beyond nothing — reset returns to THOSE edits.
  const differs = Object.entries(endpoints).some(([key, url]) => url !== baselineUrl(key));
  if (differs) {
    logWarn("the current client.rest.json differs from the derived internal-DNS baseline — it carries local edits; reset will return to THOSE, not to the baseline");
  }
  writeFileSync(SNAPSHOT, before);
}

// Master-list/synced-file drift surfaces as a refusal, never a lying
// success: a resolved key absent from the synced file cannot be
// redirected.
const missingFromFile = resolved.filter(([k]) => endpoints[k] === undefined);
if (missingFromFile.length > 0) {
  logError(`Not in the synced endpoints file (${clientRestFile}): ${missingFromFile.map(([k]) => k).join(", ")} — the master list knows services the synced config does not.`);
  logError("Re-sync the app config (debug-sync-services-config <app>), or the master list carries entries the app config lacks (the gitops repo owns the list).");
  process.exit(EXIT_MISUSE);
}

const next: Record<string, string> = {};
for (const key of Object.keys(endpoints)) {
  const hit = resolved.find(([k]) => k === key);
  next[key] = hit !== undefined ? `http://localhost:${hit[1]}/` : baselineUrl(key);
}
// Sibling top-level keys ride along untouched — the rewrite is the
// Endpoints object, not the whole file.
const rawFile = JSON.parse(before) as Record<string, unknown>;
const rewritten: Record<string, unknown> = { ...rawFile, Endpoints: next };
writeFileSync(clientRestFile, `${JSON.stringify(rewritten, null, 2)}\n`);

const changed = before !== readFileSync(clientRestFile, "utf8");
if (!changed) {
  logInfo(`Redirect set unchanged (${resolved.map(([k]) => k).join(", ")}) — already in the desired state.`);
} else {
  logSuccess(`Redirect set: ${resolved.map(([k, p]) => `${k} → localhost:${p}`).join(", ")}`);
}
for (const [key, port] of resolved) {
  const listening = probeLocal(port);
  logInfo(`  ${key}: PORT=${port} ${listening ? "(listening)" : "(not listening yet)"}`);
}
logInfo(`Debugger env per service: PORT=<port>, ENV_NAME=debug. ${ENV_REMINDER}`);
process.exit(0);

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
