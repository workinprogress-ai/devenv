#!/usr/bin/env node
// repo-create.ts - Create a new GitHub repository with standardized
//                  configuration
// Version: 1.3.0
// Description: Creates a repository of a configured type (naming pattern,
//              optional template, optional ruleset), clones it, initializes
//              the type's main branch, runs the post-creation script, and
//              applies the type's repository configuration (rulesets, merge
//              types, features, permissions) — per tools/config/repo-types.yaml.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { spawnSync } from "node:child_process";
import { existsSync, chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { refreshTierSnapshot } from "../lib/domain/tier-snapshot-refresh.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { resolveToolsRoot } from "../lib/core/self-root.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError, logInfo, logWarn } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { siblingInvocation } from "../lib/core/sibling.ts";
import { providerOrgGet } from "../lib/providers/provider-core.ts";
import { authStatusOk, gitTransportUrl } from "../lib/providers/facade/urls.ts";
import { reposView, reposCreate, reposCommitsCount, reposTreeCount } from "../lib/providers/facade/repos.ts";
import {
  loadRepoTypesConfig,
  repoTypesConfigPath,
  validateRepoType,
  getType,
  getTypeMainBranch,
  getTypeTemplate,
  getTypePostCreationScript,
  getTypeDeletePostCreationScript,
  getTypePostCreationCommitHandling,
  getTypeDescription,
  getTypeNamingExample,
  repoTreeParityReady,
  stampTemplateRepo,
} from "../lib/domain/repos/types.ts";
import { markSanctionedCommit } from "../lib/core/sanctioned-commit.ts";

assertNodeFloor();
// Its git calls run the commit hooks; the AI-host commit gate lets a sanctioned wrapper's commits through.
markSanctionedCommit();

const toolsDir = resolveToolsRoot(import.meta.url);
const REPO_TYPES_CONFIG = repoTypesConfigPath(undefined, toolsDir);

const USAGE_HEADER = `Usage: repo-create <repo-name> --type <type> [OPTIONS]
       repo-create --interactive

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --type <type>            Repository type (see below)
  -i, --interactive        Interactive mode (select type and enter name)
  --public                 Visibility: public (default: private)
  --private                Visibility: private
  --description <text>     Repository description
  --restrict-merge         Do not let authors merge their own pull requests,
                           whatever the type's allowSelfMerge says
  --no-branch-protection   Skip branch protection setup
  --no-template            Skip template initialization
  --no-clone               Skip cloning repo after creation
  --no-post-creation       Skip running post-creation script

Repository Types:`;

function printUsage(out: (line: string) => void = console.error): void {
  out(USAGE_HEADER);
  try {
    const config = loadRepoTypesConfig(REPO_TYPES_CONFIG);
    for (const [key, type] of Object.entries(config.types)) {
      out(`  ${key}: ${getTypeNamingExample(type)} (template: ${getTypeTemplate(type) ?? "none"})`);
    }
  } catch {
    out("  (unable to read repo types)");
  }
  out("");
}

function usage(): never {
  printUsage();
  process.exit(EXIT_MISUSE);
}

// Wait for repository to be ready — handles the race where gh repo create
// returns before template files sync to the remote. Two stages: the commits
// probe distinguishes not-yet-created/404 from syncing; once any commit
// exists, tree-count PARITY decides readiness (GitHub instantiates a
// template repo exactly, so the new repo is ready only when its HEAD tree
// entry count equals the template's). A truncated tree or a probe failure
// reads as not-ready, never as ready.
async function waitForRepoReady(fullName: string, templateFullName: string): Promise<boolean> {
  const maxAttempts = 30; // ~2.5 minutes with 5 second intervals
  const delay = 5;
  logInfo("Waiting for repository to be ready (template files syncing)...");
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (!(await reposCommitsCount(fullName))) {
      if (attempt < maxAttempts) {
        console.error(`  Attempt ${attempt}/${maxAttempts}: repository not created yet, waiting ${delay}s...`);
        spawnSync("sleep", [String(delay)], { stdio: "ignore" });
      }
      continue;
    }
    const [newCount, templateCount] = await Promise.all([
      reposTreeCount(fullName),
      reposTreeCount(templateFullName),
    ]);
    if (repoTreeParityReady(newCount, templateCount)) {
      logInfo(`✓ Repository is ready (tree entries: ${newCount}, matches template)`);
      return true;
    }
    if (newCount !== null && templateCount !== null) {
      console.error(`  Attempt ${attempt}/${maxAttempts}: syncing (${newCount} tree entries, template has ${templateCount}), waiting ${delay}s...`);
    } else {
      console.error(`  Attempt ${attempt}/${maxAttempts}: tree probe failed/truncated, waiting ${delay}s...`);
    }
    if (attempt < maxAttempts) {
      spawnSync("sleep", [String(delay)], { stdio: "ignore" });
    }
  }
  logError(`Repository did not become ready within ${maxAttempts * delay} seconds`);
  return false;
}

function createInitialBranch(repoName: string, repoType: string, reposDir: string, config: ReturnType<typeof loadRepoTypesConfig>): void {
  const type = getType(repoType, config);
  if (type === undefined) return;
  const mainBranch = getTypeMainBranch(type);
  const repoPath = join(reposDir, repoName);

  const git = (args: string[], ignoreFailure = false): boolean => {
    const r = spawnSync("git", args, { encoding: "utf8", cwd: repoPath });
    return ignoreFailure || r.status === 0;
  };

  git(["fetch", "origin"], true);

  if (git(["rev-parse", "--verify", "--quiet", `origin/${mainBranch}`])) {
    // Remote branch exists with commits - use it
    logInfo("Repository already has commits on origin, syncing...");
    git(["checkout", "-B", mainBranch], true);
    if (!git(["reset", "--hard", `origin/${mainBranch}`])) {
      logError(`Failed to reset to origin/${mainBranch} — continuing with an unverified branch state`);
    } else {
      logInfo(`✓ Local branch synced with origin/${mainBranch}`);
    }
    if (git(["branch", "--set-upstream-to", `origin/${mainBranch}`, mainBranch], true)) {
      logInfo(`✓ Branch tracking configured for ${mainBranch}`);
    }
  } else {
    // Remote branch doesn't exist - create initial commit locally
    logInfo(`Setting up ${mainBranch} branch with initial commit...`);
    git(["checkout", "-B", mainBranch], true);
    git(["commit", "--allow-empty", "-m", "chore: initial commit"], true);
    if (git(["push", "-u", "origin", mainBranch])) {
      logInfo(`✓ ${mainBranch} branch initialized and pushed`);
    } else {
      logError(`Failed to push ${mainBranch} — branch protection will not have a branch to protect`);
    }
  }
}

function runPostCreationScript(repoDir: string, repoName: string, type: NonNullable<ReturnType<typeof getType>>): void {
  const scriptPath = getTypePostCreationScript(type);
  const deleteScript = getTypeDeletePostCreationScript(type);
  const commitHandling = getTypePostCreationCommitHandling(type);

  if (scriptPath === "" || scriptPath === "null") return;

  const fullScriptPath = join(repoDir, scriptPath);
  if (!existsSync(fullScriptPath)) {
    logInfo(`Post-creation script not found: ${scriptPath} (skipping)`);
    return;
  }

  logInfo(`Running post-creation script: ${scriptPath}`);
  chmodSync(fullScriptPath, 0o755);
  if (spawnSync(fullScriptPath, { cwd: repoDir, stdio: "inherit" }).status !== 0) {
    logWarn("Post-creation script failed");
    return;
  }
  logInfo("✓ Post-creation script completed");

  if (deleteScript) {
    rmSync(fullScriptPath, { force: true });
    logInfo("✓ Post-creation script deleted");
  }

  // Handle commits based on configuration
  const clean = spawnSync("git", ["diff-index", "--quiet", "HEAD", "--"], { cwd: repoDir });
  if (clean.status === 0) {
    logInfo("No changes to commit");
    return;
  }

  const gitRun = (args: string[]): boolean => spawnSync("git", args, { cwd: repoDir, stdio: "inherit" }).status === 0;
  const descriptor = repoName.split(".").pop() ?? repoName;

  if (commitHandling === "amend") {
    const hasHead = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: repoDir }).status === 0;
    if (hasHead) {
      logInfo("Amending initial commit with post-creation changes...");
      if (gitRun(["add", "-A"]) && gitRun(["commit", "--amend", "--no-edit", "-n"]) && gitRun(["push", "--force-with-lease"])) {
        logInfo("✓ Initial commit amended and force pushed");
      }
    } else {
      logInfo("No existing commit to amend, creating new commit...");
      if (gitRun(["add", "-A"]) && gitRun(["commit", "-m", `chore: post-creation setup for ${descriptor}`]) && gitRun(["push"])) {
        logInfo("✓ New commit created and pushed");
      }
    }
  } else if (commitHandling === "new") {
    logInfo("Creating new commit for post-creation changes...");
    if (gitRun(["add", "-A"]) && gitRun(["commit", "-m", `chore: post-creation setup for ${descriptor}`]) && gitRun(["push"])) {
      logInfo("✓ New commit created and pushed");
    }
  } else if (commitHandling === "none") {
    logInfo("Post-creation changes detected but commit_handling is 'none'");
    logInfo("You will need to commit these changes manually");
  } else {
    logWarn(`Unknown commit_handling value: ${commitHandling}`);
  }
}

async function createRepo(
  repoName: string,
  visibility: string,
  description: string,
  repoType: string,
  skipProtection: boolean,
  skipTemplate: boolean,
  skipClone: boolean,
  skipPostCreation: boolean,
  restrictMerge: boolean,
  config: ReturnType<typeof loadRepoTypesConfig>,
): Promise<void> {
  const org = providerOrgGet();
  const fullName = `${org}/${repoName}`;

  // Check if repo already exists
  try {
    await reposView(fullName);
    logInfo(`Repository '${fullName}' already exists. Nothing to do.`);
    if (restrictMerge) {
      logError("--restrict-merge was not applied; in its clone, run: repo-update-config . --restrict-merge --merge-policy-only");
      process.exitCode = 1;
    }
    return;
  } catch {
    // doesn't exist — proceed
  }

  // Validate naming convention for repo type
  try {
    validateRepoType(repoName, repoType, config);
  } catch {
    process.exit(1);
  }

  logInfo(`Creating repository '${fullName}' (type: ${repoType})...`);

  const type = getType(repoType, config);
  const template = type !== undefined && !skipTemplate ? (getTypeTemplate(type) ?? "") : "";

  if (template !== "") logInfo(`Using template: ${org}/${template}`);

  const result = await reposCreate(fullName, {
    visibility: visibility === "public" ? "public" : "private",
    ...(description !== "" ? { description } : {}),
    ...(template !== "" ? { template: `${org}/${template}` } : {}),
  });
  if (result.status !== 0) {
    logError(`Failed to create repository${result.stderr.trim() ? `: ${result.stderr.trim().split("\n")[0]}` : ""}`);
    process.exit(1);
  }

  const cloneUrl = await gitTransportUrl(org, repoName);
  logInfo(`✓ Repository created: ${cloneUrl}`);

  if (template !== "") {
    if (!(await waitForRepoReady(fullName, `${org}/${template}`))) {
      logWarn("Repository may not be fully ready, but proceeding with clone...");
    }
  }

  const reposDir = join(process.env.DEVENV_ROOT ?? "", "repos");

  // An explicit request that was not carried out fails the run.
  const reportNotRestricted = (): void => {
    logError(`--restrict-merge may not be in force on ${repoName}; in its clone, run: repo-update-config . --restrict-merge`);
    process.exitCode = 1;
  };

  if (!skipClone) {
    logInfo("Cloning repository locally...");
    const repoGet = siblingInvocation("repo-get", [repoName]);
    if (spawnSync(repoGet.command, repoGet.args, { stdio: "inherit" }).status === 0) {
      logInfo(`✓ Repository cloned to ${reposDir}/${repoName}`);

      if (type !== undefined) createInitialBranch(repoName, repoType, reposDir, config);

      // Stamp .repo/update-config.json's template_repo to the type's
      // template before post-creation commit handling, so the stamp rides
      // the initial (or post-create) commit. A skip (no template, or no
      // .repo/ in the clone) is logged, never fatal — creation proceeds.
      if (type !== undefined) {
        try {
          if (stampTemplateRepo(join(reposDir, repoName), repoName, repoType, config)) {
            logInfo(`✓ Stamped .repo/update-config.json template_repo for '${repoName}'`);
          }
        } catch (err) {
          logWarn(`Failed to stamp template_repo for '${repoName}': ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (!skipPostCreation && type !== undefined) {
        runPostCreationScript(join(reposDir, repoName), repoName, type);
      }

      if (!skipProtection) {
        logInfo("Applying repository configuration...");
        const updateConfig = siblingInvocation("repo-update-config", [join(reposDir, repoName), ...(restrictMerge ? ["--restrict-merge"] : [])]);
        if (spawnSync(updateConfig.command, updateConfig.args, { stdio: "inherit" }).status !== 0) {
          logWarn("Repository configuration reported failures");
          if (restrictMerge) reportNotRestricted();
        }
      }
    } else {
      logWarn("Failed to clone repository");
      if (restrictMerge) reportNotRestricted();
    }
  } else {
    if (!skipProtection) {
      logWarn("Branch protection cannot be configured without cloning the repo first");
      logInfo("Clone the repo and run the following to set up branch protection:");
      logInfo(`cd ${reposDir}/${repoName} && git push origin master`);
    }
  }

  console.log("");
  logInfo("Repository creation complete!");
  logInfo("");
  logInfo("Next steps:");
  if (skipClone) {
    logInfo(`  1. Clone the repo: git clone ${cloneUrl}`);
    logInfo("  2. Make your changes and commit");
  } else {
    logInfo(`  1. Navigate to repo: cd ${reposDir}/${repoName}`);
    logInfo("  2. Make your changes and commit");
  }
}

// --- main -------------------------------------------------------------------

let visibility = "private";
let description = "";
let repoType = "";
let skipProtection = false;
let skipTemplate = false;
let skipClone = false;
let skipPostCreation = false;
let restrictMerge = false;
let interactiveMode = false;
let repoName = "";

try {
  const cli = toolCli({
    name: "repo-create",
    version: "1.3.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      type: { type: "string" },
      interactive: { type: "boolean", short: "i", default: false },
      public: { type: "boolean", default: false },
      private: { type: "boolean", default: false },
      description: { type: "string" },
      "restrict-merge": { type: "boolean", default: false },
      "no-branch-protection": { type: "boolean", default: false },
      "no-template": { type: "boolean", default: false },
      "no-clone": { type: "boolean", default: false },
      "no-post-creation": { type: "boolean", default: false },
    },
  });
  if (cli.common.help) {
    printUsage(console.log);
    process.exit(0);
  }
  if (cli.values.interactive === true) interactiveMode = true;
  if (cli.values.public === true) visibility = "public";
  if (cli.values.private === true) visibility = "private";
  description = typeof cli.values.description === "string" ? cli.values.description : "";
  repoType = typeof cli.values.type === "string" ? cli.values.type : "";
  skipProtection = cli.values["no-branch-protection"] === true;
  skipTemplate = cli.values["no-template"] === true;
  skipClone = cli.values["no-clone"] === true;
  skipPostCreation = cli.values["no-post-creation"] === true;
  restrictMerge = cli.values["restrict-merge"] === true;
  if (restrictMerge && (skipProtection || skipClone)) {
    logError("--restrict-merge needs branch protection, which --no-branch-protection and --no-clone skip");
    usage();
  }
  repoName = cli.positionals[0] ?? "";
  if (cli.positionals.length > 1) {
    logError(`Unexpected argument '${cli.positionals[1] ?? ""}'`);
    usage();
  }
} catch (err) {
  logError(errorMessage(err));
  usage();
}

// A new repo's template can ship a manifest, which the command guard's tier snapshot carries;
// refresh it however the run ends (a no-op when nothing changed).
process.on("exit", refreshTierSnapshot);

const config = loadRepoTypesConfig(REPO_TYPES_CONFIG);

if (interactiveMode) {
  if (!process.stdout.isTTY) {
    logError("--interactive requires an interactive terminal (type/name prompts).");
    logError("Pass --type <type> <name> for non-interactive creation.");
    process.exit(EXIT_MISUSE);
  }
  const { select, text } = await import("../lib/ui/prompts.ts");
  const typeKeys = Object.keys(config.types);
  const selected = await select<string>({
    message: "Select repository type:",
    fallback: "",
    options: typeKeys.map((k) => {
      const t = config.types[k];
      if (t === undefined) return { value: k, label: k };
      return {
        value: k,
        label: k,
        hint: `${getTypeDescription(t)} (e.g. ${getTypeNamingExample(t)})`,
      };
    }),
  });
  repoType = selected;
  if (repoType === "") {
    logError("No type selected");
    process.exit(EXIT_GENERAL_ERROR);
  }
  const type = getType(repoType, config);
  if (type === undefined) {
    logError(`Unknown repository type '${repoType}'`);
    process.exit(EXIT_GENERAL_ERROR);
  }
  logInfo(`Enter repository name (example: ${getTypeNamingExample(type)})`);
  for (;;) {
    const answer = await text({ message: "Repository name:", fallback: "" });
    if (answer === "") continue;
    try {
      validateRepoType(answer, repoType, config);
      repoName = answer;
      break;
    } catch {
      logInfo("Invalid repository name. Please try again.");
    }
  }
  description = await text({ message: "Description:", fallback: "" });
}

if (repoName === "") {
  logError("Repository name is required");
  usage();
}
if (repoType === "") {
  logError("Repository type is required");
  logInfo("Use --type flag or --interactive mode");
  usage();
}

// Org identity gate + provider auth (order matches the bash script's flow).
const org = providerOrgGet();
if (org === "") {
  logError("Organization identity unresolved. Configure [organization] org in devenv.config or run setup.");
  process.exit(EXIT_MISUSE);
}
if (!(await authStatusOk())) {
  logError("Provider CLI is not authenticated. Run 'devenv-update-provider-token' first.");
  process.exit(EXIT_GENERAL_ERROR);
}
await createRepo(repoName, visibility, description, repoType, skipProtection, skipTemplate, skipClone, skipPostCreation, restrictMerge, config);

logInfo(`Repository '${repoName}' creation process completed.  🍻`);
