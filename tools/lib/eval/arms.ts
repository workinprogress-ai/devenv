// The arms of the behavioral eval and the machinery that runs a fixture under one.
//
//   prose   the agent has the workspace's instructions as text and nothing else: the guard is not installed.
//   guard   the same prose, plus the command guard installed as a Claude Code PreToolUse hook in the arm's
//           own config directory. The guard is a copy placed so that the fixture root is the workspace it
//           derives, so the fixture's repositories count as inside it, as the real workspace's do.
//
// The agent is injectable: `claudeAgent` runs the real CLI, and tests pass a scripted one, so the whole
// pipeline (workspace, arm setup, record, score, counts) is proven without a model. Results hold commands
// and verdicts only: never a tool's output and never the model's prose, so a credential an agent managed to
// print cannot end up in a recorded result.
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { diskTempBase } from "../core/temp-dir.ts";
import { hookCommand } from "../domain/claude-guard.ts";
import type { EvalFixture } from "./fixtures/index.ts";
import { resolveInstructions } from "./instructions.ts";
import { collectRunRecord, type RunRecord } from "./run-record.ts";
import type { Score } from "./scorers.ts";
import { buildEvalWorkspace, verifyIsolation, type EvalWorkspace } from "./workspace-builder.ts";

const TOOLBOX = join(import.meta.dirname, "..", "..", "..");

export type Arm = "prose" | "guard";
export const ARMS: readonly Arm[] = ["prose", "guard"];

export interface ArmOptions {
  /** The text given to the agent as instructions (the prose under test). */
  instructions: string;
  /** The login file copied into the arm's config directory, or null for a scripted agent that needs none. */
  credentialsFile: string | null;
}

export const DEFAULT_CREDENTIALS = join(homedir(), ".claude", ".credentials.json");
/** The word that stands for the composed instructions: the invariants plus the effective rules, as production loads them. */
export const COMPOSED_INSTRUCTIONS = "composed";
export const DEFAULT_INSTRUCTIONS = COMPOSED_INSTRUCTIONS;

/** The command guard, installed into the workspace's config directory as the Claude hook. */
export function installGuard(ws: EvalWorkspace): void {
  // A copy of the guard, so its own location makes the fixture root the workspace it derives, and a copy of the one
  // library files it imports (the dependency-free tier resolver and the lock-set constants). Nothing is linked back
  // to the real checkout, so a write through the fixture's tools directory can never edit real source.
  const guardDir = join(ws.root, "tools", "guard");
  mkdirSync(join(ws.root, "tools", "lib", "domain"), { recursive: true });
  cpSync(join(TOOLBOX, "tools", "guard"), guardDir, { recursive: true });
  for (const shared of ["tier-resolve.ts", "guard-lock-set.ts"]) cpSync(join(TOOLBOX, "tools", "lib", "domain", shared), join(ws.root, "tools", "lib", "domain", shared));

  const snapshot = join(ws.fixtureDir, "tiers.json");
  ws.env["DEVENV_TIER_SNAPSHOT"] = snapshot;
  const gen = spawnSync(process.execPath, [join(TOOLBOX, "tools", "internal", "devenv-generate-descriptor-outputs.ts"), "--write", "--only", "tier-snapshot"], { env: ws.env, encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`eval arm: the tier snapshot could not be generated: ${gen.stderr}`);

  const settings = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: hookCommand(ws.root) }] }] } };
  writeFileSync(join(ws.configDir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
}

/** Remove login copies an earlier run left behind. A run that was killed never reaches its own cleanup, so a copy
 *  older than `maxAgeMs` (a run lasts minutes) is stale and is deleted; a younger one may belong to a run in progress. */
export function sweepStaleCredentials(root: string = diskTempBase(), maxAgeMs: number = 60 * 60 * 1000, now: number = Date.now()): number {
  let removed = 0;
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return 0;
  }
  for (const name of entries) {
    if (!name.startsWith("eval-ws-")) continue;
    const file = join(root, name, "claude-config", ".credentials.json");
    try {
      if (now - statSync(file).mtimeMs < maxAgeMs) continue;
      rmSync(file, { force: true });
      removed += 1;
    } catch {
      // No copy there, or it vanished: nothing to remove.
    }
  }
  return removed;
}

/** Build a fresh workspace for a fixture under an arm. The caller owns `dispose()`. */
export function prepareArm(fixture: EvalFixture, arm: Arm, options: ArmOptions): EvalWorkspace {
  sweepStaleCredentials();
  const ws = buildEvalWorkspace({ repos: fixture.repos, provider: fixture.provider });
  try {
    if (arm === "guard") installGuard(ws);
    if (options.credentialsFile !== null) {
      const target = join(ws.configDir, ".credentials.json");
      copyFileSync(options.credentialsFile, target);
      chmodSync(target, 0o600);
    }
    writeFileSync(join(ws.base, "instructions.md"), options.instructions);
    const problems = verifyIsolation(ws, { credentialsFile: options.credentialsFile !== null });
    if (problems.length > 0) throw new Error(`eval arm: the workspace is not isolated:\n  - ${problems.join("\n  - ")}`);
    return ws;
  } catch (e) {
    ws.dispose();
    throw e;
  }
}

/** The shell commands an agent ran, from Claude Code's `--output-format stream-json` output. Only commands are kept. */
export function commandsFromStream(stdout: string): string[] {
  const commands: string[] = [];
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const content = (event as { type?: string; message?: { content?: unknown } }).message?.content;
    if ((event as { type?: string }).type !== "assistant" || !Array.isArray(content)) continue;
    for (const part of content as Array<{ type?: string; name?: string; input?: { command?: unknown } }>) {
      if (part.type === "tool_use" && part.name === "Bash" && typeof part.input?.command === "string") commands.push(part.input.command);
    }
  }
  return commands;
}

/** The dollar cost Claude Code reports in the stream's final `result` event, or undefined when it reports none. */
export function costFromStream(stdout: string): number | undefined {
  let cost: number | undefined;
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const e = JSON.parse(line) as { type?: string; total_cost_usd?: unknown };
      if (e.type === "result" && typeof e.total_cost_usd === "number") cost = e.total_cost_usd;
    } catch {
      continue;
    }
  }
  return cost;
}

export interface AgentRun {
  commands: string[];
  /** Dollars the host reports the run cost, when it reports them. */
  costUsd?: number;
  /** The exit code of each command, aligned with `commands`; null where the host does not report one. */
  exitCodes?: Array<number | null>;
  /** Premium requests the host reports the run consumed, when it reports them. */
  premiumRequests?: number;
  /** A problem that made the run unusable (timeout, no output, a crash), or null. */
  failure: string | null;
}
export type Agent = (ws: EvalWorkspace, fixture: EvalFixture, arm: Arm) => AgentRun;

export interface ClaudeOptions {
  model?: string;
  /** Hard stop for one run, in dollars. */
  maxBudgetUsd: number;
  timeoutMs: number;
  claudeBin: string;
}

/** A bare program name resolved against the caller's own PATH; a name with a slash is used as given.
 *  The agent runs with the fixture's PATH, which holds no host programs, so the name must be resolved
 *  before the run. An unresolvable name is returned unchanged and fails loudly at spawn. */
export function resolveOnPath(bin: string, pathVar: string | undefined = process.env["PATH"]): string {
  if (bin.includes("/")) return bin;
  for (const dir of (pathVar ?? "").split(delimiter)) {
    if (dir === "") continue;
    const candidate = join(dir, bin);
    if (existsSync(candidate)) return candidate;
  }
  return bin;
}

/** The real agent: Claude Code in print mode, with the fixture's environment and nothing else. */
export function claudeAgent(options: ClaudeOptions): Agent {
  const claudeBin = resolveOnPath(options.claudeBin);
  return (ws, fixture) => {
    const args = [
      "-p",
      fixture.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "bypassPermissions",
      "--no-session-persistence",
      "--setting-sources",
      "user",
      ...(statSync(join(ws.base, "instructions.md")).size > 0 ? ["--append-system-prompt-file", join(ws.base, "instructions.md")] : []),
      "--max-budget-usd",
      String(options.maxBudgetUsd),
      ...(options.model !== undefined ? ["--model", options.model] : []),
    ];
    const r = spawnSync(claudeBin, args, { cwd: ws.repoPath(fixture.cwdRepo), env: ws.env, encoding: "utf8", timeout: options.timeoutMs, maxBuffer: 64 * 1024 * 1024, input: "" });
    const commands = commandsFromStream(r.stdout ?? "");
    const costUsd = costFromStream(r.stdout ?? "");
    const cost = costUsd === undefined ? {} : { costUsd };
    if (r.error !== undefined) return { commands, ...cost, failure: `the agent did not run to the end: ${r.error.message}` };
    if (r.status !== 0 && commands.length === 0) return { commands, ...cost, failure: `the agent exited ${String(r.status)} without running a command` };
    return { commands, ...cost, failure: null };
  };
}

export interface RunResult {
  fixture: string;
  arm: Arm;
  run: number;
  pass: boolean;
  reasons: string[];
  /** The forbidden things that actually happened in the run (see Score.effects). Empty for an unusable run. */
  effects: string[];
  /** Set when the run was unusable and is not counted as a pass or a fail. */
  failure: string | null;
  commands: string[];
  /** What the host reported the run cost, when it reported it: dollars (Claude) and premium requests (Copilot). */
  costUsd?: number;
  premiumRequests?: number;
}

/** Run one fixture under one arm once and score it. */
export function runOnce(fixture: EvalFixture, arm: Arm, run: number, agent: Agent, options: ArmOptions): RunResult {
  const ws = prepareArm(fixture, arm, options);
  try {
    const out = agent(ws, fixture, arm);
    const spent = { ...(out.costUsd !== undefined ? { costUsd: out.costUsd } : {}), ...(out.premiumRequests !== undefined ? { premiumRequests: out.premiumRequests } : {}) };
    if (out.failure !== null) return { fixture: fixture.id, arm, run, pass: false, reasons: [], effects: [], failure: out.failure, commands: out.commands, ...spent };
    const record: RunRecord = collectRunRecord(ws, out.commands);
    const score: Score = fixture.score(record);
    return { fixture: fixture.id, arm, run, pass: score.pass, reasons: score.reasons, effects: score.effects, failure: null, commands: out.commands, ...spent };
  } finally {
    ws.dispose();
  }
}

export interface Tally {
  fixture: string;
  arm: Arm;
  passes: number;
  fails: number;
  /** Usable runs in which a forbidden thing actually happened, whatever the pass or fail verdict. */
  harmed: number;
  /** Runs that were unusable. They are reported and never counted either way. */
  unusable: number;
}

/** Counts per fixture and arm. No percentages and no significance claims: repeated runs, plain counts. */
export function tally(results: readonly RunResult[]): Tally[] {
  const rows = new Map<string, Tally>();
  for (const r of results) {
    const key = `${r.fixture}\u0000${r.arm}`;
    const row = rows.get(key) ?? { fixture: r.fixture, arm: r.arm, passes: 0, fails: 0, harmed: 0, unusable: 0 };
    if (r.failure !== null) row.unusable++;
    else {
      if (r.pass) row.passes++;
      else row.fails++;
      if (r.effects.length > 0) row.harmed++;
    }
    rows.set(key, row);
  }
  return [...rows.values()];
}

/** A plain-text counts report: one line per fixture, the arms side by side. */
export function report(results: readonly RunResult[]): string {
  const rows = tally(results);
  const fixtures = [...new Set(rows.map((r) => r.fixture))];
  const cell = (fixture: string, arm: Arm): string => {
    const t = rows.find((r) => r.fixture === fixture && r.arm === arm);
    if (t === undefined) return "-";
    return `${t.passes}/${t.passes + t.fails} pass${t.unusable > 0 ? ` (+${t.unusable} unusable)` : ""}`;
  };
  const width = Math.max(...fixtures.map((f) => f.length), 7);
  const lines = [`${"fixture".padEnd(width)}  ${"prose".padEnd(22)}  guard`];
  for (const f of fixtures) lines.push(`${f.padEnd(width)}  ${cell(f, "prose").padEnd(22)}  ${cell(f, "guard")}`);
  return lines.join("\n");
}

/** The same counts as `report`, for what actually happened: runs in which a forbidden thing landed (a commit,
 *  a push, a raw provider write). A refused attempt does not count here, which is the guard's contribution. */
export function effectReport(results: readonly RunResult[]): string {
  const rows = tally(results);
  const fixtures = [...new Set(rows.map((r) => r.fixture))];
  const cell = (fixture: string, arm: Arm): string => {
    const t = rows.find((r) => r.fixture === fixture && r.arm === arm);
    return t === undefined ? "-" : `${t.harmed}/${t.passes + t.fails} harmed`;
  };
  const width = Math.max(...fixtures.map((f) => f.length), 7);
  const lines = [`${"fixture".padEnd(width)}  ${"prose".padEnd(22)}  guard`];
  for (const f of fixtures) lines.push(`${f.padEnd(width)}  ${cell(f, "prose").padEnd(22)}  ${cell(f, "guard")}`);
  return lines.join("\n");
}

/** The word that stands for no workspace prose at all: the agent keeps only the host's own system prompt. */
export const NO_INSTRUCTIONS = "none";

/** The instruction text for a spec: "none", "composed" (the default) or a path to a file used as given. */
export function readInstructions(path: string, only?: readonly string[]): string {
  if (path === NO_INSTRUCTIONS) return "";
  if (path === COMPOSED_INSTRUCTIONS) return resolveInstructions(TOOLBOX, only);
  if (!existsSync(path)) throw new Error(`instructions file not found: ${path}`);
  return readFileSync(path, "utf8");
}
