// debug-use-config — switch which synced app's service configuration
// services resolve, by rewriting the CONFIG_FOLDER line in the shared
// services-config default.env. Listing mode shows the synced apps and
// the active one.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError, logInfo, logSuccess } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { selfRoot } from "../lib/core/self-root.ts";

assertNodeFloor();

const SYNC_TOOL = join(selfRoot(fileURLToPath(import.meta.url)), "tools", "ts", "debug-sync-services-config.ts");

function usage(): never {
  console.log(`Usage: debug-use-config [app] [branch]

Switch which synced app's service configuration services see, by
rewriting the CONFIG_FOLDER line in the shared
.debug/services-config/default.env. Everything else in the file is
preserved — user-added variables survive the switch. Without an
argument, lists the synced apps under .debug/services-config/ and
marks the active one.

With a branch argument, the app is first re-synced from that branch
(via debug-sync-services-config) and then activated.

The target folder must be a previously extracted config (its info.txt
was written by debug-sync-services-config); an app that was never
synced cannot be activated.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

  app      The application to activate
  branch   Re-sync the app from this branch before activating it`);
  process.exit(0);
}

let app = "";
let branch = "";
try {
  const cli = toolCli({
    name: "debug-use-config",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
  });
  if (cli.common.help) usage();
  if (cli.positionals.length > 2) {
    logError("Too many arguments: at most app and branch");
    console.error("Use --help for usage information");
    process.exit(EXIT_MISUSE);
  }
  app = cli.positionals[0] ?? "";
  branch = cli.positionals[1] ?? "";
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

function refuse(reason: string): never {
  logError(reason);
  process.exit(EXIT_MISUSE);
}

const servicesRoot = resolve(
  join(process.env.DEVENV_ROOT ?? selfRoot(import.meta.url), ".debug", "services-config"),
);
const sharedDefaultEnv = join(servicesRoot, "default.env");

// A synced app folder carries the metadata file the sync tool writes.
function isSyncedConfig(folder: string): boolean {
  try {
    return lstatSync(folder).isDirectory()
      && readFileSync(join(folder, "info.txt"), "utf8").startsWith("# Configuration extracted:");
  } catch {
    return false;
  }
}

function syncedApps(): string[] {
  if (!existsSync(servicesRoot)) return [];
  return readdirSync(servicesRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && isSyncedConfig(join(servicesRoot, e.name)))
    .map((e) => e.name)
    .sort();
}

// The CONFIG_FOLDER line's current value, or undefined when the file is
// missing or carries no line.
function activeTarget(): string | undefined {
  try {
    const line = readFileSync(sharedDefaultEnv, "utf8")
      .split("\n")
      .find((l) => l.startsWith("CONFIG_FOLDER="));
    return line === undefined ? undefined : line.slice("CONFIG_FOLDER=".length).trim();
  } catch {
    return undefined;
  }
}

if (app === "") {
  // Listing mode: synced apps, active one marked.
  const apps = syncedApps();
  if (apps.length === 0) {
    logInfo(`No synced app configs under ${servicesRoot}`);
    logInfo("Sync one first: debug-sync-services-config <app>");
    process.exit(0);
  }
  const active = activeTarget();
  for (const name of apps) {
    const isActive = active !== undefined && resolve(active) === resolve(join(servicesRoot, name));
    console.log(`${isActive ? "*" : " "} ${name}${isActive ? "  (active)" : ""}`);
  }
  process.exit(0);
}

if (!/^[a-z0-9-]+$/.test(app)) {
  refuse(`Invalid app name '${app}'. Use lowercase letters, digits and dashes.`);
}

if (branch !== "") {
  // Switch = sync + activate: re-sync the app from the requested branch
  // through the sibling tool first — the app may never have been synced,
  // and this run is what creates its folder. On failure the CONFIG_FOLDER
  // line is untouched, so the active app is unchanged.
  logInfo(`Re-syncing '${app}' from branch '${branch}'...`);
  const r = spawnSync("node", [SYNC_TOOL, app, branch], { stdio: "inherit" });
  if (r.status !== 0 || r.error !== undefined) {
    logError(`Re-sync of '${app}' from '${branch}' failed; the active app is unchanged.`);
    process.exit(r.status ?? EXIT_GENERAL_ERROR);
  }
}

const targetFolder = join(servicesRoot, app);
if (!isSyncedConfig(targetFolder)) {
  refuse(`'${app}' is not a synced app config under ${servicesRoot}. Sync it first: debug-sync-services-config ${app}`);
}

if (!existsSync(sharedDefaultEnv)) {
  refuse(`No shared ${sharedDefaultEnv} — nothing has been synced yet. Run: debug-sync-services-config ${app}`);
}

// Line-only edit: the file is rewritten byte-for-byte except the single
// CONFIG_FOLDER line, so user-added variables always survive the switch.
const before = readFileSync(sharedDefaultEnv, "utf8");
const lines = before.split("\n");
const index = lines.findIndex((l) => l.startsWith("CONFIG_FOLDER="));
if (index < 0) {
  refuse(`${sharedDefaultEnv} has no CONFIG_FOLDER line; repair or delete the file and re-sync.`);
}
lines[index] = `CONFIG_FOLDER=${targetFolder}`;
writeFileSync(sharedDefaultEnv, lines.join("\n"));

logSuccess(`Active services config switched to '${app}'`);
logInfo(`CONFIG_FOLDER now points at: ${targetFolder}`);
logInfo(`Switched file: ${sharedDefaultEnv}`);
