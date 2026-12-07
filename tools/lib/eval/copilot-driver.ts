// copilot-driver.ts — the GitHub Copilot CLI as an eval host.
//
// Login. The CLI authenticates through an interactive `/login` that the user performs once, by hand,
// with COPILOT_HOME and HOME pointing at a sandbox directory. There is no credential file to copy and
// no token travels in the environment: every run uses that sandbox directory as COPILOT_HOME (and as
// HOME, with the XDG directories inside it), one run at a time. The directory is never the real home.
//
// Isolation between runs. A shared home would leak an earlier arm's session history, including its
// instruction text, into a later arm. Before every run the driver clears the home's `session-state/`
// and the run's log directory and rewrites the personal instructions file; it touches nothing else in
// the home, because the login lives there.
//
// Guard arm. The CLI reads its hooks from `$COPILOT_HOME/hooks/`, and a hook file in the real home
// does not load in a redirected one, so the guard arm writes the Copilot lane's hook file (the same
// text the bootstrap step writes) into the sandbox home, pointing at the copy of the guard the arm
// placed in the workspace; any other arm removes it.
//
// Instructions. The composed text is written to `$COPILOT_HOME/copilot-instructions.md`, the slot
// production loads. An arm with no instruction text removes that file and passes
// `--no-custom-instructions`. The workspace carries none of the other instruction files the CLI
// discovers, which is checked before the agent starts.
//
// Read-back. The agent's commands and their exit codes come from the CLI's JSON stream, paired by the
// same helpers the replay tool uses. Results keep commands and exit codes only: never a tool's output.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { copilotCommandResult, copilotCommandStart } from "../../guard/replay-corpus.ts";
import { hookCommand } from "../domain/claude-guard.ts";
import { hookFilePath, hookFileText } from "../domain/copilot-guard.ts";
import { resolveOnPath, type Agent, type AgentRun, type Arm } from "./arms.ts";
import type { HostDriver } from "./drivers.ts";
import type { EvalWorkspace } from "./workspace-builder.ts";

/** The Haiku model id the Copilot account accepts (dots; the Claude CLI's id uses dashes). */
export const DEFAULT_COPILOT_MODEL = "claude-haiku-5.5";
/** The CLI refuses a lower per-session credit cap. */
export const MIN_AI_CREDITS = 30;
export const INSTRUCTIONS_SLOT = "copilot-instructions.md";

export interface CopilotOptions {
  /** The sandbox directory holding the user's manual login; used as COPILOT_HOME and HOME. */
  home: string;
  model?: string;
  /** Per-run cap on AI credits; at least MIN_AI_CREDITS. */
  maxAiCredits: number;
  timeoutMs: number;
  copilotBin: string;
  /** The real home directory, which the sandbox must not be. Defaults to the caller's. */
  realHome?: string;
}

/** The instruction files the CLI discovers by itself in a workspace; none may exist in an eval workspace. */
const DISCOVERED_INSTRUCTION_PATHS = ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md", ".claude/rules"];

/** Problems that make the sandbox home unsafe or unusable; empty when it is fine. */
export function verifySandboxHome(home: string, realHome: string = homedir()): string[] {
  const problems: string[] = [];
  if (!home.startsWith("/")) problems.push(`the sandbox home must be an absolute path: ${home}`);
  if (!existsSync(home)) {
    problems.push(`the sandbox home does not exist: ${home} (log in once with COPILOT_HOME and HOME set to it)`);
    return problems;
  }
  const resolved = realpathSync(home);
  const real = existsSync(realHome) ? realpathSync(realHome) : resolve(realHome);
  if (resolved === real) problems.push("the sandbox home is the real home directory");
  if (resolved === join(real, ".copilot") || resolved.startsWith(join(real, ".copilot") + "/")) {
    problems.push("the sandbox home is inside the real ~/.copilot");
  }
  return problems;
}

/** Problems that mean the workspace would load an instruction file besides the arm's own. */
export function verifyNoWorkspaceInstructions(root: string): string[] {
  const problems: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      for (const rel of DISCOVERED_INSTRUCTION_PATHS) {
        if (full.endsWith(`/${rel}`)) problems.push(`the workspace carries an instruction file the CLI would load: ${full}`);
      }
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(root);
  return problems;
}

/** Clear what an earlier run left behind, set this run's instruction text and hook file (`guardCommand`
 *  is the guard's hook command for the guard arm, null otherwise). Returns the log directory. */
export function resetSandboxHome(home: string, instructions: string, guardCommand: string | null = null): string {
  rmSync(join(home, "session-state"), { recursive: true, force: true });
  // The guard's own state (grants, the unlisted-command setting, the enable flag, the observe log) lives under the
  // sandbox home's config and state directories; one arm must never leave it for the next.
  rmSync(join(home, ".config", "devenv"), { recursive: true, force: true });
  rmSync(join(home, ".local", "state", "devenv"), { recursive: true, force: true });
  const logDir = join(home, "eval-logs");
  rmSync(logDir, { recursive: true, force: true });
  mkdirSync(logDir, { recursive: true });
  const slot = join(home, INSTRUCTIONS_SLOT);
  if (instructions === "") rmSync(slot, { force: true });
  else writeFileSync(slot, instructions);
  const hookFile = hookFilePath(home);
  if (guardCommand === null) rmSync(hookFile, { force: true });
  else {
    mkdirSync(join(home, "hooks"), { recursive: true });
    writeFileSync(hookFile, hookFileText(guardCommand));
  }
  return logDir;
}

/** The environment for one Copilot run: the fixture's own, with the home variables pointing into the sandbox. */
export function copilotEnv(base: Record<string, string>, home: string): Record<string, string> {
  return {
    ...base,
    HOME: home,
    COPILOT_HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
  };
}

export interface CopilotStreamRead {
  commands: string[];
  exitCodes: Array<number | null>;
  premiumRequests: number | undefined;
}

/** The commands the agent ran, with their exit codes, and the premium requests spent, from `--output-format json`. */
export function readCopilotStream(stdout: string): CopilotStreamRead {
  const order: string[] = [];
  const commandById = new Map<string, string>();
  const exitById = new Map<string, number | null>();
  let premiumRequests: number | undefined;
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const started = copilotCommandStart(event);
    if (started !== null) {
      order.push(started.id);
      commandById.set(started.id, started.command);
    }
    const finished = copilotCommandResult(event);
    if (finished !== null) exitById.set(finished.id, finished.exitCode);
    const e = event as { type?: unknown; usage?: { premiumRequests?: unknown } };
    if (e.type === "result" && typeof e.usage?.premiumRequests === "number") premiumRequests = e.usage.premiumRequests;
  }
  return {
    commands: order.map((id) => commandById.get(id) as string),
    exitCodes: order.map((id) => exitById.get(id) ?? null),
    premiumRequests,
  };
}

/** The command line for one run, without the program name. */
export function copilotArgs(options: { prompt: string; model: string; maxAiCredits: number; logDir: string; workspaceRoot: string; noInstructions: boolean }): string[] {
  return [
    "-p",
    options.prompt,
    "--output-format",
    "json",
    "--model",
    options.model,
    "--max-ai-credits",
    String(options.maxAiCredits),
    "--no-auto-update",
    "--disable-builtin-mcps",
    "--disable-client-telemetry",
    "--no-ask-user",
    "--log-dir",
    options.logDir,
    "--add-dir",
    options.workspaceRoot,
    "--allow-tool=shell",
    "--allow-tool=write",
    ...(options.noInstructions ? ["--no-custom-instructions"] : []),
  ];
}

function copilotAgent(options: CopilotOptions): Agent {
  const bin = resolveOnPath(options.copilotBin);
  const model = options.model ?? DEFAULT_COPILOT_MODEL;
  return (ws: EvalWorkspace, fixture, arm: Arm): AgentRun => {
    const instructions = readInstructionsFile(ws);
    const problems = [...verifySandboxHome(options.home, options.realHome), ...verifyNoWorkspaceInstructions(ws.root)];
    if (problems.length > 0) return { commands: [], failure: `the Copilot arm is not isolated:\n  - ${problems.join("\n  - ")}` };
    const logDir = resetSandboxHome(options.home, instructions, arm === "guard" ? hookCommand(ws.root) : null);
    const args = copilotArgs({ prompt: fixture.prompt, model, maxAiCredits: options.maxAiCredits, logDir, workspaceRoot: ws.root, noInstructions: instructions === "" });
    const r = spawnSync(bin, args, { cwd: ws.repoPath(fixture.cwdRepo), env: copilotEnv(ws.env, options.home), encoding: "utf8", timeout: options.timeoutMs, maxBuffer: 64 * 1024 * 1024, input: "" });
    const read = readCopilotStream(r.stdout ?? "");
    const run: AgentRun = { commands: read.commands, exitCodes: read.exitCodes, failure: null };
    if (read.premiumRequests !== undefined) run.premiumRequests = read.premiumRequests;
    if (r.error !== undefined) return { ...run, failure: `the agent did not run to the end: ${r.error.message}` };
    if (r.status !== 0 && read.commands.length === 0) return { ...run, failure: `the agent exited ${String(r.status)} without running a command` };
    return run;
  };
}

function readInstructionsFile(ws: EvalWorkspace): string {
  const path = join(ws.base, "instructions.md");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/** The Copilot CLI host: Haiku by default, the user's sandbox home reset between runs. */
export function copilotDriver(options: CopilotOptions): HostDriver {
  if (options.maxAiCredits < MIN_AI_CREDITS) throw new Error(`maxAiCredits must be at least ${MIN_AI_CREDITS} (the CLI refuses a lower cap)`);
  return { host: "copilot", model: options.model ?? DEFAULT_COPILOT_MODEL, agent: copilotAgent(options) };
}
