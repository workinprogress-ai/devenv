#!/usr/bin/env node
// repo-update-config.ts - Apply or update configuration (rulesets) to an
//                         existing cloned repository
// Version: 1.2.0
// Description: Takes a path to an existing cloned repository and applies
//              configuration settings (particularly GitHub rulesets) based
//              on the repository type. If the type is not specified, it is
//              detected from the repository's GitHub settings.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { resolveToolsRoot } from "../lib/core/self-root.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError, logInfo } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { providerOrgGet } from "../lib/providers/provider-core.ts";
import { reposNameWithOwner } from "../lib/providers/facade/repos.ts";
import type { SelfMerge } from "../lib/providers/merge-policy.ts";
import {
  loadRepoTypesConfig,
  validateRepoType,
  detectRepoType,
  configureMergePolicyOnly,
  configureRulesetsForType,
  configureTemplateSettingForType,
  configureMergeTypesForType,
  configurePrBranchDeletionForType,
  configureRepositoryFeaturesForType,
  configureRepositoryPermissionsForType,
  repoTypesConfigPath,
} from "../lib/domain/repos/types.ts";

assertNodeFloor();

const toolsDir = resolveToolsRoot(import.meta.url);
const SCRIPT_VERSION = "1.2.0";

const USAGE_TEXT = `Usage: repo-update-config <repo-path> [--type <type>] [--dry-run]
                          [--allow-self-merge | --restrict-merge] [--merge-policy-only]

Changes the repository's REMOTE settings (rulesets, merge types, features,
branch deletion, team and user permissions) to match its type. Refuses a
repository whose owner is not the configured organization. Exits non-zero when
any step fails.

Arguments:
  repo-path                Path to the cloned repository

Options:
${usageCommonFlags({ noDevenv: true })}
  --type <type>            Repository type (optional; auto-detected if not provided)
  --allow-self-merge       Let authors merge their own pull requests
  --restrict-merge         Do not: GitHub leaves merging to admins, Azure asks
                           for someone else's approval
  --merge-policy-only      Change only the merge setting (when one of the two
                           flags above is given) and the type's required checks.
                           A repository without protection is left alone.

Without a merge flag a protected repository keeps its present merge setting; a
new one gets its type's allowSelfMerge.

Examples:
  repo-update-config ~/repos/my-service
  repo-update-config ~/repos/my-docs --type documentation
  repo-update-config ~/repos/my-service --restrict-merge --merge-policy-only`;

function usage(status: number = EXIT_MISUSE): never {
  // Requested help is stdout / exit 0; a misuse hint is stderr / exit 2.
  (status === 0 ? console.log : console.error)(USAGE_TEXT);
  process.exit(status);
}

let repoPath = "";
let repoType = "";
let dryRun = false;
let selfMerge: SelfMerge | undefined;
let mergePolicyOnly = false;
try {
  const cli = toolCli({
    name: "repo-update-config",
    version: SCRIPT_VERSION,
    argv: process.argv.slice(2),
    options: {
      type: { type: "string" },
      "allow-self-merge": { type: "boolean", default: false },
      "restrict-merge": { type: "boolean", default: false },
      "merge-policy-only": { type: "boolean", default: false },
    },
  });
  if (cli.common.help) usage(0);
  repoPath = cli.positionals[0] ?? "";
  if (cli.positionals.length > 1) {
    logError("Too many positional arguments");
    usage();
  }
  repoType = typeof cli.values.type === "string" ? cli.values.type : "";
  dryRun = cli.common.dryRun;
  if (cli.values["allow-self-merge"] === true && cli.values["restrict-merge"] === true) {
    logError("Use either --allow-self-merge or --restrict-merge, not both");
    usage();
  }
  if (cli.values["allow-self-merge"] === true) selfMerge = "allowed";
  if (cli.values["restrict-merge"] === true) selfMerge = "restricted";
  mergePolicyOnly = cli.values["merge-policy-only"] === true;
} catch (err) {
  logError(errorMessage(err));
  usage();
}

if (repoPath === "") {
  logError("Repository path is required");
  usage();
}

// Org identity gate (after argument parsing, so --help and misuse need no
// config): fail fast when unresolvable (env override → config → seed).
const configuredOrg = providerOrgGet();
if (configuredOrg === "") {
  logError("Organization identity unresolved. Configure [organization] org in devenv.config or run setup.");
  process.exit(EXIT_MISUSE);
}

if (!existsSync(repoPath) || !statSync(repoPath).isDirectory()) {
  logError(`Repository path does not exist or is not a directory: ${repoPath}`);
  process.exit(EXIT_MISUSE);
}

const REPO_TYPES_CONFIG = repoTypesConfigPath(undefined, toolsDir);
if (!existsSync(REPO_TYPES_CONFIG)) {
  logError(`Repo types config not found: ${REPO_TYPES_CONFIG}`);
  process.exit(1);
}
const config = loadRepoTypesConfig(REPO_TYPES_CONFIG);

// Get the full repository name from git remote (gh first, git-remote fallback).
logInfo("Reading repository information...");
const fullName = await getFullRepoName(repoPath);
if (fullName === null) process.exit(1);
logInfo(`Repository: ${fullName}`);

// Owner gate: this tool rewrites remote settings, so it only ever acts on the
// configured organization's repositories (GitHub owner names are case-insensitive).
const owner = fullName.includes("/") ? fullName.slice(0, fullName.indexOf("/")) : "";
if (owner.toLowerCase() !== configuredOrg.toLowerCase()) {
  logError(`Refusing to change '${fullName}': its owner '${owner}' is not the configured organization '${configuredOrg}'.`);
  process.exit(EXIT_GENERAL_ERROR);
}

if (mergePolicyOnly) {
  if (repoType === "") repoType = detectRepoType(fullName, config) ?? "";
  if (repoType !== "" && config.types[repoType] === undefined) {
    logError(`Unknown repository type '${repoType}'. Valid types: ${Object.keys(config.types).join(", ")}`);
    process.exit(EXIT_GENERAL_ERROR);
  }
  // Without a type only the merge flag applies; required checks stay as they are.
  logInfo(`Repository type: ${repoType === "" ? "not detected (required checks stay as they are)" : repoType}`);
  const result = await configureMergePolicyOnly(fullName, config.types[repoType], { dryRun, ...(selfMerge !== undefined ? { selfMerge } : {}) });
  for (const failure of result.failures) logError(`${fullName}: ${failure}`);
  if (result.applied) logInfo("✓ Merge policy applied");
  process.exit(result.failures.length > 0 ? EXIT_GENERAL_ERROR : 0);
}

// Detect repo type if not specified. No-match is a named failure listing the
// valid types (bash prompted on /dev/tty; that interactive flow is deferred —
// the non-interactive path must not validate the empty string).
if (repoType === "") {
  logInfo("Detecting repository type...");
  repoType = detectRepoType(fullName, config) ?? "";
  if (repoType === "") {
    logError(`Could not auto-detect the repository type for '${fullName}'.`);
    logError(`Valid types: ${Object.keys(config.types).join(", ")}`);
    logError("Re-run with --type <type>.");
    process.exit(EXIT_GENERAL_ERROR);
  }
}
logInfo(`Repository type: ${repoType}`);

// Validate the repo type
try {
  validateRepoType(fullName, repoType, config);
} catch {
  process.exit(1);
}

// Apply configuration — every step reports its real outcome; any failure makes
// the run exit non-zero.
logInfo(dryRun ? `[dry-run] Nothing will be changed; reporting what would be applied for type '${repoType}'...` : `Applying configuration for type '${repoType}'...`);
const stepOptions = { dryRun, ...(selfMerge !== undefined ? { selfMerge } : {}) };
const failedSteps: string[] = [];

const rulesets = await configureRulesetsForType(fullName, repoType, config, toolsDir, stepOptions);
for (const failure of rulesets.failures) failedSteps.push(`rulesets: ${failure}`);
if (!(await configureTemplateSettingForType(fullName, repoType, config, stepOptions))) failedSteps.push("template setting");
if (!(await configureMergeTypesForType(fullName, repoType, config, stepOptions))) failedSteps.push("merge types");
if (!(await configurePrBranchDeletionForType(fullName, repoType, config, stepOptions))) failedSteps.push("PR branch deletion");
if (!(await configureRepositoryFeaturesForType(fullName, repoType, config, stepOptions))) failedSteps.push("repository features");
if (!(await configureRepositoryPermissionsForType(fullName, repoType, config, stepOptions))) failedSteps.push("repository permissions");

if (dryRun) {
  logInfo("[dry-run] Done — no settings were changed.");
  process.exit(failedSteps.length > 0 ? EXIT_GENERAL_ERROR : 0);
}
if (failedSteps.length > 0) {
  logError(`Configuration was NOT fully applied to ${fullName}; failed: ${failedSteps.join("; ")}`);
  process.exit(EXIT_GENERAL_ERROR);
}
logInfo("✓ Configuration applied");

/** owner/repo from the provider view (cwd seam), falling back
 * to the git remote URL (SSH and HTTPS forms) — get_full_repo_name's chain. */
async function getFullRepoName(repoDir: string): Promise<string | null> {
  const viewed = await reposNameWithOwner(repoDir);
  if (viewed !== null) return viewed;
  const git = spawnSync("git", ["config", "--get", "remote.origin.url"], { encoding: "utf8", cwd: repoDir });
  const gitUrl = git.status === 0 ? (git.stdout ?? "").trim() : "";
  if (gitUrl === "") {
    logError("No git remote 'origin' found in repository");
    return null;
  }
  const ssh = /^git@[^:]+:([^/]+)\/(.+?)(?:\.git)?$/.exec(gitUrl);
  if (ssh !== null && ssh[1] !== undefined && ssh[2] !== undefined) return `${ssh[1]}/${ssh[2]}`;
  const https = /[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(gitUrl);
  if (https !== null && https[1] !== undefined && https[2] !== undefined) return `${https[1]}/${https[2]}`;
  logError(`Could not extract owner/repo from remote URL: ${gitUrl}`);
  return null;
}
