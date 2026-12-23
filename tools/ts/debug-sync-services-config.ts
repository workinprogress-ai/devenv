// debug-sync-services-config — clone an app's service configuration
// repository (config.<app>.services) and extract it into the app's local
// services-config folder.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError, logInfo, logSuccess } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { gitTransportUrl } from "../lib/providers/facade/urls.ts";
import { providerOrgGet } from "../lib/providers/provider-core.ts";
import { selfRoot } from "../lib/core/self-root.ts";
import { configRepoFor } from "../lib/domain/debug/config-templates.ts";
import { debugListFile, writeRedirects } from "../lib/domain/debug/endpoints.ts";

assertNodeFloor();

function usage(): never {
  console.log(`Usage: debug-sync-services-config <app> [branch]

Sync an app's service configuration repository (config.<app>.services)
into that app's local services-config folder
(.debug/services-config/<app>). Per-app folders coexist, so several
apps can be synced side by side; an existing folder is replaced. A synced
debug/client.rest.json leaves every service pointing at the cluster, as
local/client.rest.json says (redirect with debug-point-services). The
clone URL is derived from the organization; pass --repo-url or set
SERVICES_CONFIG_REPO to clone from somewhere else.

One shared .debug/services-config/default.env holds the app-independent
variables (servers, ports) plus a CONFIG_FOLDER line naming the app
services should read. The file is created once and never rewritten by
this tool — sync never switches. Switch the active app with
debug-use-config <app> (or edit the CONFIG_FOLDER line by hand).

CONFIG_FOLDER overrides the target folder for one sync (a whole-folder
path with the same rules below). It must be an absolute path, not a
symbolic link, and not /, the home directory, DEVENV_ROOT, the current
directory or an ancestor of any of them. An existing folder must be
empty, a previously extracted config, or a git working tree with
nothing local-only: clean, no ignored or untracked files, no unpushed
commits and no stashes.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

  --repo-url <url>  Repository to clone (default: derived from the
                    [debug] config_repo_template, by default
                    config.<app>.services; SERVICES_CONFIG_REPO env also
                    overrides)
  app               The application name
  branch            Branch to check out (default: the repository default)`);
  process.exit(0);
}

let app = "";
let branch = "";
let explicitUrl = "";
try {
  const cli = toolCli({
    name: "debug-sync-services-config",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: { "repo-url": { type: "string" } },
  });
  if (cli.common.help) usage();
  if (cli.positionals.length > 2) {
    logError("Too many arguments: at most app and branch");
    console.error("Use --help for usage information");
    process.exit(EXIT_MISUSE);
  }
  app = cli.positionals[0] ?? "";
  branch = cli.positionals[1] ?? "";
  explicitUrl = (cli.values["repo-url"] as string | undefined) ?? "";
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (app === "") {
  logError("No app name provided. Pass the app to sync: debug-sync-services-config <app>");
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}
if (!/^[a-z0-9-]+$/.test(app)) {
  logError(`Invalid app name '${app}'. Use lowercase letters, digits and dashes.`);
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

let repoName = "";
try {
  repoName = configRepoFor(app);
} catch (err) {
  logError(errorMessage(err));
  logError("Fix the [debug] config_repo_template in devenv.config (a single {app} placeholder; e.g. config.{app}.services).");
  process.exit(EXIT_MISUSE);
}
let repoUrl = explicitUrl !== "" ? explicitUrl : (process.env.SERVICES_CONFIG_REPO ?? "");
if (repoUrl === "") {
  const org = providerOrgGet();
  if (org === "") {
    logError(`No organization configured and no repository given for ${repoName}. Pass --repo-url, set SERVICES_CONFIG_REPO, or configure [organization] org.`);
    console.error("Use --help for usage information");
    process.exit(EXIT_MISUSE);
  }
  repoUrl = await gitTransportUrl(org, repoName);
}

const configuredFolder = process.env.CONFIG_FOLDER
  ?? join(process.env.DEVENV_ROOT ?? selfRoot(import.meta.url), ".debug", "services-config", app);

function refuseFolder(reason: string): never {
  logError(`Refusing to use config folder '${configuredFolder}': ${reason}`);
  console.error("Set CONFIG_FOLDER to a dedicated, absolute folder path");
  process.exit(EXIT_MISUSE);
}

function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function isSameOrAncestor(folder: string, path: string): boolean {
  return folder === path || path.startsWith(`${folder}/`);
}

function gitOutput(dir: string, args: string[]): { ok: boolean; text: string } {
  const r = spawnSync("git", ["-C", dir, ...args], { stdio: "pipe", encoding: "utf8" });
  return { ok: r.status === 0 && r.error === undefined, text: (r.stdout ?? "").trim() };
}

// A git working tree (a `.git` directory or file) is only replaced when
// nothing local can be lost. Returns the kind of local content found, or
// undefined when the tree is safe to replace. Ignored and untracked files
// are passed explicitly so a user's status.showUntrackedFiles setting cannot
// weaken the check, and a git failure counts as not safe.
function localOnlyContent(folder: string): string | undefined {
  const status = gitOutput(folder, ["status", "--porcelain", "--ignored", "--untracked-files=all"]);
  if (!status.ok) return "git could not report its state";
  if (status.text !== "") return "uncommitted, untracked or ignored files";
  const unpushed = gitOutput(folder, ["rev-list", "--branches", "--not", "--remotes"]);
  if (!unpushed.ok) return "git could not report its state";
  if (unpushed.text !== "") return "commits that exist only locally";
  const stashes = gitOutput(folder, ["stash", "list"]);
  if (!stashes.ok) return "git could not report its state";
  if (stashes.text !== "") return "stashed changes";
  return undefined;
}

// The folder is replaced wholesale, so it must be unmistakably a config
// folder: absolute, not a symbolic link, not the home directory, the devenv
// root, the current directory or any ancestor of those, and — when it exists
// — a git working tree with nothing local-only, an empty directory, or the
// output of an earlier run of this tool (recognised by the metadata file it
// writes).
function validateTargetFolder(): string {
  if (!isAbsolute(configuredFolder)) refuseFolder("it is not an absolute path");
  const folder = resolve(configuredFolder);
  const home = resolve(homedir());
  if (folder === "/" || isSameOrAncestor(folder, home)) {
    refuseFolder("it is the home directory or one of its ancestors");
  }
  const canonicalFolder = canonicalPath(folder);
  const protectedRoots = [process.env.DEVENV_ROOT, selfRoot(import.meta.url)]
    .filter((root): root is string => root !== undefined && root !== "");
  for (const root of protectedRoots) {
    if (isSameOrAncestor(folder, resolve(root)) || isSameOrAncestor(canonicalFolder, canonicalPath(root))) {
      refuseFolder("it is the devenv root or one of its ancestors");
    }
  }
  if (isSameOrAncestor(folder, resolve(process.cwd())) || isSameOrAncestor(canonicalFolder, canonicalPath(process.cwd()))) {
    refuseFolder("it is the current directory or one of its ancestors; run the tool from another directory");
  }
  let stat;
  try {
    stat = lstatSync(folder);
  } catch {
    return folder; // does not exist yet: it will be created
  }
  if (stat.isSymbolicLink()) refuseFolder("it is a symbolic link; point CONFIG_FOLDER at the real directory");
  if (!stat.isDirectory()) refuseFolder("it exists and is not a directory");
  if (existsSync(join(folder, ".git"))) {
    const found = localOnlyContent(folder);
    if (found === undefined) return folder;
    refuseFolder(`it is a git working tree holding local-only content (${found})`);
  }
  if (readdirSync(folder).length === 0) return folder;
  try {
    if (readFileSync(join(folder, "info.txt"), "utf8").startsWith("# Configuration extracted:")) return folder;
  } catch {
    // no metadata file: not this tool's output
  }
  refuseFolder("it exists and is neither a git working tree, an empty directory nor a previously extracted config");
}

const targetFolder = validateTargetFolder();

// Everything is built in a staging folder beside the target; the existing
// config is only replaced once a complete new one is in hand, so a failed
// clone or checkout leaves local config untouched.
const staging = `${targetFolder}.new-${process.pid}`;

function failAndCleanUp(message: string): never {
  rmSync(staging, { recursive: true, force: true });
  logError(message);
  process.exit(EXIT_GENERAL_ERROR);
}

mkdirSync(dirname(targetFolder), { recursive: true });
rmSync(staging, { recursive: true, force: true });

logInfo(`Cloning config repository: ${repoUrl}`);
{
  // spawnSync never throws on a failed clone (the old execSync's throw was
  // the failure signal) — the status must be checked explicitly, or a
  // failed clone would "succeed" into an empty config folder.
  const r = spawnSync("git", ["clone", "--", repoUrl, staging], { stdio: "pipe", encoding: "utf8" });
  if (r.status !== 0 || r.error !== undefined) {
    failAndCleanUp(`Failed to clone config repository from: ${repoUrl} (${r.stderr?.trim() || r.error?.message || "git clone failed"})`);
  }
}

if (branch !== "") {
  logInfo(`Checking out branch: ${branch}`);
  const r = spawnSync("git", ["checkout", branch], { cwd: staging, stdio: "pipe", encoding: "utf8" });
  if (r.status !== 0 || r.error !== undefined) {
    failAndCleanUp(`Failed to check out branch '${branch}' (${r.stderr?.trim() || r.error?.message || "git checkout failed"})`);
  }
}

// Remove git and build artifacts.
logInfo("Cleaning up artifacts");
for (const artifact of [".git", ".gitignore", ".husky", ".repo", ".vscode", "node_modules", "scripts"]) {
  rmSync(join(staging, artifact), { recursive: true, force: true });
}

// The committed debug list points every service at localhost; a fresh sync
// ends with everything on the cluster, until debug-point-services says otherwise.
if (existsSync(debugListFile(staging))) {
  // A committed .orig must not stand in for the port list.
  rmSync(`${debugListFile(staging)}.orig`, { force: true });
  try {
    writeRedirects(staging, []);
  } catch (err) {
    failAndCleanUp(`${errorMessage(err).replaceAll(staging, "<config repo>")} Nothing was replaced.`);
  }
}

// Create info file with metadata.
const now = new Date().toISOString().replace("T", " ").slice(0, 19);
const lines = [`# Configuration extracted: ${now}`, `# Repository: ${repoUrl}`];
if (branch !== "") lines.push(`# Branch: ${branch}`);
writeFileSync(join(staging, "info.txt"), `${lines.join("\n")}\n`);

// Create the shared switch file once: app-independent vars plus the
// CONFIG_FOLDER line services resolve. User-edited afterwards — never
// rewritten here, so a re-sync of any app cannot flip the active app.
const servicesRoot = join(
  process.env.DEVENV_ROOT ?? selfRoot(import.meta.url),
  ".debug",
  "services-config",
);
const sharedDefaultEnv = join(servicesRoot, "default.env");
if (!existsSync(sharedDefaultEnv)) {
  mkdirSync(servicesRoot, { recursive: true });
  writeFileSync(sharedDefaultEnv, [
    "# Shared local environment for services configuration (app-independent).",
    "# Services resolve CONFIG_FOLDER from this file; switch the active app",
    "# with debug-use-config <app> (or edit that line by hand). Created once",
    "# by debug-sync-services-config; never rewritten by it.",
    "DICTIONARY_SERVER=localhost:6379",
    "DOCUMENT_SERVER=mongodb://localhost",
    "MESSAGE_BROKER_SERVER=nats://localhost:4222",
    `CONFIG_FOLDER=${targetFolder}`,
    "",
  ].join("\n"));
}

// Swap: the old folder is set aside, the new one moved in; a failed move
// puts the old one back before anything is deleted.
const previous = `${targetFolder}.old-${process.pid}`;
const hadPrevious = existsSync(targetFolder);
try {
  if (hadPrevious) {
    logInfo(`Replacing existing config folder: ${targetFolder}`);
    renameSync(targetFolder, previous);
  }
  renameSync(staging, targetFolder);
} catch (err) {
  if (hadPrevious && existsSync(previous) && !existsSync(targetFolder)) renameSync(previous, targetFolder);
  failAndCleanUp(`Failed to install the new config folder (${errorMessage(err)}); the existing config was kept`);
}
if (hadPrevious) rmSync(previous, { recursive: true, force: true });

const defaultEnv = sharedDefaultEnv;
logSuccess(`Services config for '${app}' refreshed from: ${repoUrl}`);
logInfo(`Config location: ${targetFolder}`);
logInfo(`App switch file: ${defaultEnv} (CONFIG_FOLDER selects the active app)`);
