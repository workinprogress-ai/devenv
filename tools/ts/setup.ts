#!/usr/bin/env node
// setup.ts — the setup orchestrator: first-run provisioning AND the convergent
// post-update setup runner, as one non-interactive TypeScript tool.
//
// Handoff contract (from the slim bootstrap): every step is idempotent,
// individually callable, and strictly non-interactive; `--all` runs them in
// the bootstrap order. Fork bootstraps and CI run this unattended.
//
// One registry, two lanes plus the two lock steps that bracket them (every step
// is a TS module under tools/ts/setup-steps/):
//   PROVISION_STEPS — the configure-half steps (credentials, shell files,
//     integrations, package sources).
//   INSTALL_STEPS — the post-node install stage (system packages,
//     toolchains, node globals, repo deps).
// The provider token resolution each credential-needing step uses lives in
// setup-steps/provider-seam.ts (env-allowlist + provider token impl — the
// provider credential store stays the single secret source).
//
// Degraded path: when node itself is absent the slim bootstrap prints the
// manual recovery instructions — this tool never runs in that world.

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logInfo, logError } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { diskTempBase } from "../lib/core/temp-dir.ts";
import { realSetFs, writeToolbox } from "../lib/domain/guard-lock.ts";
import { enclosingToolboxRoot, resolveToolboxLockRoot } from "../lib/domain/guard-lock-set.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { ensureStateParent } from "../lib/domain/runtime-layout.ts";

assertNodeFloor();

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOLS = dirname(HERE);
const ROOT = dirname(TOOLS);
// Test seam (same contract as DEVENV_TOOLBOX_ROOT below): tests stub the
// step modules by pointing this at a fixture directory — the orchestrator
// keeps its registry (--list, ordering, dispatch) and merely loads step
// bodies from the override. Unset means the real tools/ts/setup-steps/.
const STEP_MODULES_DIR = process.env.DEVENV_SETUP_STEPS_DIR || join(HERE, "setup-steps");

/** The toolbox root the steps operate on. Defaults to this checkout (the
 * bootstrap resolves toolbox_root from its own location the same way).
 * DEVENV_TOOLBOX_ROOT overrides it for tests and cross-checkout runs; the
 * bootstrap never sets it. */
const toolboxRoot = process.env.DEVENV_TOOLBOX_ROOT || ROOT;

/** The running environment that holds this checkout when it is a nested clone
 * (<running>/repos/<name>) and no DEVENV_TOOLBOX_ROOT names the target; null
 * otherwise. Provisioning writes shared home state (~/.devenvrc, ~/.bashrc, the
 * host integrations), so a nested clone must never be the default target: the
 * clone has no host seed files, and the last writer wins. */
function nestedCloneHost(): string | null {
  if ((process.env.DEVENV_TOOLBOX_ROOT ?? "") !== "") return null;
  return enclosingToolboxRoot(realSetFs.realpath(ROOT), realSetFs);
}

/** Version pins for the install steps. Single home: .devcontainer/tool-versions.bash
 * (sourced by the shell lanes too); this constant must stay equal to its
 * NODE_VERSION export — the setup-consistency test enforces the pair. */
export const NODE_VERSION = "24.18.0";

/** A setup step: every step is a TS module under tools/ts/setup-steps/
 * (executed by runModuleStep); `kind` tags the lane for --list display and
 * ordering only. */
interface StepImpl {
  kind: "provision" | "install";
  name: string;
  description: string;
  module: string;
}

export type Step = StepImpl;
export type ProvisionStep = StepImpl;
export type InstallStep = StepImpl;

// The provisioning steps, in the historical bootstrap order (the slim chain's
// task list after the TS-side minimum). Each is idempotent in the bridge lib.
const PROVISION_STEPS: ProvisionStep[] = [
  { kind: "provision", name: "credentials", description: "load .setup credentials into the provider credential store", module: "credentials.ts" },
  { kind: "provision", name: "bash-functions", description: "write the shared bash functions file (shell aliases + helpers)", module: "bash-functions.ts" },
  { kind: "provision", name: "env-vars", description: "generate env-vars.sh from .setup configuration", module: "env-vars.ts" },
  { kind: "provision", name: "tool-symlinks", description: "create depth-1 tool entry symlinks", module: "tool-symlinks.ts" },
  { kind: "provision", name: "devenvrc", description: "write the shared ~/.devenvrc", module: "devenvrc.ts" },
  { kind: "provision", name: "bashrc", description: "append devenv sourcing to ~/.bashrc", module: "bashrc.ts" },
  { kind: "provision", name: "git-config", description: "configure git identity and hooks", module: "git-config.ts" },
  { kind: "provision", name: "instructions-compose", description: "compose the invariants and the rule layers into the one instructions file both hosts load", module: "instructions-compose.ts" },
  { kind: "provision", name: "copilot-instructions", description: "install copilot instructions into ~/.copilot", module: "copilot-instructions.ts" },
  { kind: "provision", name: "claude-state", description: "keep Claude Code sessions and history under .runtime/claude so they survive a rebuild", module: "claude-state.ts" },
  { kind: "provision", name: "claude-integration", description: "install Claude Code integration into ~/.claude", module: "claude-integration.ts" },
  { kind: "provision", name: "instructions-links-check", description: "warn when a host instructions link does not resolve to the composed file", module: "instructions-links-check.ts" },
  { kind: "provision", name: "guard-snapshot", description: "write the command guard's tier snapshot from the descriptor layers", module: "guard-snapshot.ts" },
  { kind: "provision", name: "guard-stand-ins", description: "put a stand-in in front of each installed program that has a form prohibited to agents", module: "guard-stand-ins.ts" },
  { kind: "provision", name: "claude-guard", description: "install the command guard hook in ~/.claude/settings.json (removes it when the machine-local opt-out file exists)", module: "claude-guard.ts" },
  { kind: "provision", name: "copilot-guard", description: "install the command guard hook file in the Copilot CLI's hooks directory (removes it when the machine-local opt-out file exists)", module: "copilot-guard.ts" },
  { kind: "provision", name: "knowledge-sync", description: "sync the copilot knowledge side-repo", module: "knowledge-sync.ts" },
  { kind: "provision", name: "engineering-sync", description: "sync the engineering standards side-repo", module: "engineering-sync.ts" },
  { kind: "provision", name: "directories", description: "ensure runtime directories and settings exist", module: "directories.ts" },
  { kind: "provision", name: "docker", description: "configure docker group membership and the nested daemon defaults", module: "docker.ts" },
  { kind: "provision", name: "nuget-sources", description: "configure NuGet package sources", module: "nuget-sources.ts" },
  { kind: "provision", name: "npmrc", description: "configure the user npmrc with provider credentials", module: "npmrc.ts" },
  { kind: "provision", name: "custom-bootstrap", description: "run fork/user custom bootstrap hooks if present", module: "custom-bootstrap.ts" },
  { kind: "provision", name: "cleanup", description: "clean up package caches from the install", module: "cleanup.ts" },
];

// The install-stage steps, in the historical bootstrap order. Ordering
// constraint: `node-globals` must run after `node` is on PATH (the thin
// bootstrap's job); `repo-deps` runs pnpm install with HUSKY=0 (bootstrap
// contexts must not install git hooks). Idempotence lives in each module.
const INSTALL_STEPS: InstallStep[] = [
  { kind: "install", name: "apt-packages", description: "install OS packages (stable set + active provider's apt additions)", module: "apt-packages.ts" },
  { kind: "install", name: "apt-repos", description: "add the specialized package repository and key (Kubernetes)", module: "apt-repos.ts" },
  { kind: "install", name: "apt-packages-extra", description: "install OS packages from the specialized repository", module: "apt-packages-extra.ts" },
  { kind: "install", name: "dotnet", description: "install the .NET SDK channels and dotnet-format", module: "dotnet.ts" },
  { kind: "install", name: "home-ownership", description: "reclaim root-owned home subtrees left by container rebuilds (~/.local, ~/.cache, ~/.config)", module: "home-ownership.ts" },
  { kind: "install", name: "node-globals", description: "install global node packages (pnpm, turbo) onto the active node", module: "node-globals.ts" },
  { kind: "install", name: "copilot-cli", description: "install the Copilot CLI (npm global) when no working copilot command is on the PATH", module: "copilot-cli.ts" },
  { kind: "install", name: "dotnet-tools", description: "install global dotnet tools and the HTTPS dev certificate", module: "dotnet-tools.ts" },
  { kind: "install", name: "repo-deps", description: "install repository dependencies (pnpm install, hooks suppressed)", module: "repo-deps.ts" },
];

// The run is bracketed by the two lock steps, so the order is read in one place: open, the install stage, the
// provisioning steps, lock. File modes live on the bind-mounted checkout and outlive a container, so a rebuilt
// container's first run meets the toolbox as the previous one left it, read-only; opening it first lets every step
// write as on a first create. The steps in between run inside one writer section (see runSteps): a step that writes
// through the lock joins that section, where on its own it would lock the root again for the steps after it. The lock
// step runs after the section, because inside it it would only join and lock nothing. Both run under node: the image
// provides it and the bootstrap puts it on PATH before it starts this tool, so the bash steps before this tool
// (which write nothing under the toolbox) are the only ones that run ahead of the open step. Steps named on the
// command line are bracketed the same way.
const GUARD_OPEN: Step = { kind: "install", name: "guard-open", description: "FIRST: make the toolbox's locked set writable for the run (a rebuilt container inherits the previous read-only modes)", module: "guard-open.ts" };
const GUARD_LOCK: Step = { kind: "provision", name: "guard-lock", description: "LAST: make the toolbox's code and rule trees read-only (skips itself for a clone under repos/)", module: "guard-lock.ts" };

const STEPS: Step[] = [GUARD_OPEN, ...INSTALL_STEPS, ...PROVISION_STEPS, GUARD_LOCK];

const SCRIPT_VERSION = "1.0.0";

function showUsage(): never {
  console.log(`Usage: ${basename("setup")} [STEP...] | --all | --list | --skip STEP,...

Setup for a devenv checkout: provisioning (credentials, shell files,
integrations, package sources) plus the post-node install stage (system
packages, toolchains, node globals, repo dependencies). Non-interactive by
contract: every step is idempotent, skippable when already satisfied, and
safe to run unattended (fork bootstraps, CI).

Steps:
${STEPS.map((s) => `    ${s.name.padEnd(20)} ${s.description}`).join("\n")}

Options:
    -h, --help      Show this help message
${usageCommonFlags({ noDryRun: true })}
    --all           Run every step in bootstrap order
    --skip STEP,... Run every step EXCEPT the named ones (use with --all)
    --list          List steps and exit
    --json          Emit step results as JSON (for tooling)

Exit codes:
    0 all requested steps succeeded
    1 a step failed (its output names the cause)
    2 invalid arguments
`);
  process.exit(0);
}

/** Run one TS step module: spawn it so a crash exits this process tree the
 * way a bash step failure does. Stdio: inherited for live output in normal
 * mode; piped under --json so the step's chatter (apt lines, npm progress)
 * cannot corrupt the JSON document on stdout. */
async function runModuleStep(step: StepImpl, quiet: boolean): Promise<void> {
  const modulePath = join(STEP_MODULES_DIR, step.module);
  // Asynchronous, so a signal is handled while the step runs: the writer section relocks the toolbox and exits, and
  // the exit listener stops the step.
  const child = spawn(process.execPath, [modulePath], {
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    // npm, pnpm and dotnet unpack into the temp directory, which must not be the memory-backed /tmp.
    env: { ...process.env, DEVENV_TOOLBOX_ROOT: toolboxRoot, TMPDIR: diskTempBase() },
  });
  const stopChild = (): void => void child.kill("SIGTERM");
  process.once("exit", stopChild);
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  try {
    const status = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (status !== 0) throw new StepFailure(`install step ${step.name} failed (exit ${status ?? "signal"})`, `${stdout}${stderr}`.trim());
  } finally {
    process.removeListener("exit", stopChild);
  }
}

/** A failed step: the message names it, `output` is what the step printed. */
class StepFailure extends Error {
  readonly output: string;
  constructor(message: string, output: string) {
    super(message);
    this.output = output;
  }
}

async function main(argv: string[]): Promise<number> {
  let all = false;
  let list = false;
  let json = false;
  let skipArg: string | undefined;
  const requested: string[] = [];

  try {
    const cli = toolCli({
      name: "setup",
      version: SCRIPT_VERSION,
      argv,
      noDryRun: true,
      options: {
        all: { type: "boolean", default: false },
        list: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        skip: { type: "string" },
      },
    });
    if (cli.common.help) showUsage();
    all = cli.values["all"] === true;
    list = cli.values["list"] === true;
    json = cli.values["json"] === true;
    skipArg = cli.values["skip"] as string | undefined;
    requested.push(...cli.positionals);
  } catch (err) {
    logError(errorMessage(err));
    return EXIT_MISUSE;
  }

  if (list) {
    for (const s of STEPS) {
      const tag = s.kind === "install" ? " [install]" : "";
      console.log(`${s.name.padEnd(20)} ${s.description}${tag}`);
    }
    return 0;
  }

  const skip = new Set(
    (skipArg ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  );
  const unknownSkips = [...skip].filter((r) => !STEPS.some((s) => s.name === r));
  if (unknownSkips.length > 0) {
    logError(`unknown --skip step(s): ${unknownSkips.join(", ")} — see --list`);
    return EXIT_MISUSE;
  }

  let selected: Step[];
  if (all) {
    selected = STEPS.filter((s) => !skip.has(s.name));
  } else if (requested.length > 0) {
    if (skipArg !== undefined) {
      logError("--skip applies to --all; name explicit steps directly instead");
      return EXIT_MISUSE;
    }
    const unknown = requested.filter((r) => !STEPS.some((s) => s.name === r));
    if (unknown.length > 0) {
      logError(`unknown step(s): ${unknown.join(", ")} — see --list`);
      return EXIT_MISUSE;
    }
    selected = STEPS.filter((s) => requested.includes(s.name));
    // A hand-run step meets the toolbox as it stands: bracket it with the open and lock steps like --all does,
    // unless the caller named one of the lock steps itself.
    if (!selected.some((s) => s === GUARD_OPEN || s === GUARD_LOCK)) selected = [GUARD_OPEN, ...selected, GUARD_LOCK];
  } else {
    logError("nothing to do: pass --all or one or more step names (see --list)");
    return EXIT_MISUSE;
  }

  const host = nestedCloneHost();
  if (host !== null) {
    logError(
      `refusing to provision from ${ROOT}: it is a nested clone under the running environment ${host}. ` +
        `Provisioning rewrites shared home state (~/.devenvrc, ~/.bashrc, host integrations) and must target the running environment: ` +
        `run setup from ${host}, or set DEVENV_TOOLBOX_ROOT to name the target explicitly.`,
    );
    return EXIT_GENERAL_ERROR;
  }

  const results: { step: string; status: string; output?: string }[] = [];
  let failed = false;
  try {
    // Historical bootstrap order: the install stage precedes the configure
    // half (nuget-sources/npmrc need dotnet; repo-deps provides pnpm for the
    // provision lane's cleanup). Execution follows two lane rules, always in
    // STEPS order: every step spawns its module — one process per step, so
    // a crash exits that step's tree exactly as a bash task failure did.
    // Cross-step state travels by file (the .setup seeds), not shell
    // globals: git-config resolves identity from the seeds the credentials
    // step read (the single source of truth).
    const runSteps = async (steps: Step[]): Promise<void> => {
      for (const s of steps) {
        await runModuleStep(s, json);
        logInfo(`[setup] ${s.name}: ${s.description}`);
        results.push({ step: s.name, status: "ok" });
      }
    };
    // The writer lock is taken before anything opens the toolbox, so a busy or stuck lock leaves it closed. The open
    // step therefore runs inside the writer section, except when nothing else needs one.
    const open = selected.filter((s) => s !== GUARD_LOCK);
    if (open.some((s) => s !== GUARD_OPEN)) {
      const lockRoot = resolveToolboxLockRoot(process.env, toolboxRoot, realSetFs);
      // The writer lock keeps its state under .runtime/, which a locked root without it would refuse to create.
      if (lockRoot.ok) ensureStateParent(lockRoot.root);
      await writeToolbox(lockRoot, undefined, () => runSteps(open));
    } else await runSteps(open);
    await runSteps(selected.filter((s) => s === GUARD_LOCK));
  } catch (err) {
    // Attribute the failure to the first step that has not yet been reported
    // ok. bash -e stops at the failing function; install-step failures throw
    // with the step name in the message.
    const failName =
      (err instanceof Error ? err.message.match(/install step (\S+) failed/)?.[1] : undefined) || "";
    const failedIdx = Math.max(
      0,
      selected.findIndex((s) => (failName !== "" ? s.name === failName : !results.some((r) => r.step === s.name))),
    );
    for (let i = 0; i < selected.length; i++) {
      const step: Step = selected[i] as Step;
      if (i < failedIdx) {
        if (!results.some((r) => r.step === step.name)) {
          results.push({ step: step.name, status: "ok" });
        }
      } else if (i === failedIdx) {
        logInfo(`[setup] ${step.name}: ${step.description}`);
        // Surface the step's own output, not the spawn-failure boilerplate.
        const detail = err instanceof StepFailure ? err.output : "";
        logError(`[setup] ${step.name} failed${detail ? `:\n${detail}` : `: ${errorMessage(err)}`}`);
        results.push({ step: step.name, status: "failed", ...(detail ? { output: detail } : {}) });
        failed = true;
      } else if (!results.some((r) => r.step === step.name)) {
        results.push({ step: step.name, status: "skipped" });
      }
    }
    failed = true; // bootstrap order is sequence-meaningful: stop at first failure
  }

  if (json) {
    console.log(JSON.stringify(results, null, 2));
  }

  if (failed) {
    logError("setup incomplete — fix the failing step and re-run (steps are idempotent)");
    return EXIT_GENERAL_ERROR;
  }
  logInfo(`[setup] ${results.length} step(s) completed`);
  return 0;
}

function basename(s: string): string {
  return s.split("/").pop() ?? s;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    logError(errorMessage(err));
    process.exit(EXIT_GENERAL_ERROR);
  },
);
