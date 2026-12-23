// guard-canary.ts — the offline contract check of the guard script: run the real engine
// against a snapshot of its own and see that it answers as a hook must. It needs no host and no
// descriptors, so it can run at every install and every diagnosis.
//
// A canary that only shows the script starts would pass a guard that allows everything; so the
// check also needs a command that must be refused, an ordinary one that must pass, input it must
// refuse, and a missing snapshot, which must refuse everything.
//
// It speaks the dialect of the lane it checks: Claude's snake_case payload and nested deny, or the
// Copilot CLI's camelCase payload and flat deny. A guard that answers a Copilot call in Claude's form
// would refuse it and still not be understood, so the form of the deny is part of the contract.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { diskTempBase } from "../core/temp-dir.ts";

export interface CanaryResult {
  ok: boolean;
  problems: string[];
}

const CANARY_COMMAND = "guard-canary-prohibited";

/** Run the engine directly, or, when `hookCommand` is given, the exact command a host would run, through bash. */
function call(engine: string, input: string, env: NodeJS.ProcessEnv, hookCommand?: string): { status: number | null; stdout: string; stderr: string } {
  const r = hookCommand === undefined ? spawnSync(process.execPath, [engine], { input, encoding: "utf8", env, timeout: 15_000 }) : spawnSync("bash", ["-c", hookCommand], { input, encoding: "utf8", env, timeout: 15_000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export type Lane = "claude" | "copilot";

const payloads: Record<Lane, (command: string) => string> = {
  claude: (command) => JSON.stringify({ session_id: "canary", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }),
  copilot: (command) => JSON.stringify({ sessionId: "canary", timestamp: 0, cwd: "/", toolName: "bash", toolArgs: JSON.stringify({ command }) }),
};

/** The deny decision a lane's host reads, or null when stdout does not carry one. */
function denyDecisionOf(lane: Lane, stdout: string): string | null {
  try {
    const body = JSON.parse(stdout) as Record<string, unknown>;
    const decision = lane === "claude" ? (body["hookSpecificOutput"] as Record<string, unknown> | undefined)?.["permissionDecision"] : body["permissionDecision"];
    return typeof decision === "string" ? decision : null;
  } catch {
    return null;
  }
}

/** Run the engine at `enginePath` through the contract, in `lane`'s dialect. With `hookCommand`, every
 *  call goes through that command line in bash, so quoting and the fail-closed suffix are exercised as installed. */
export function runOfflineCanary(enginePath: string, lane: Lane = "claude", hookCommand?: string): CanaryResult {
  const payload = payloads[lane];
  const dir = mkdtempSync(join(diskTempBase(), "guard-canary-"));
  const problems: string[] = [];
  try {
    const snapshot = join(dir, "tiers.json");
    writeFileSync(snapshot, JSON.stringify({ schema: 1, commands: { [CANARY_COMMAND]: { tier: "prohibited", layer: "builtin", route: "the canary route" } } }));
    // The config home is the canary's own and empty, so the user's unlisted-command setting (a missing file means
    // allow) never decides whether the ordinary command is let through.
    const base = { ...process.env, XDG_STATE_HOME: join(dir, "state"), XDG_CONFIG_HOME: join(dir, "config"), DEVENV_GUARD_OBSERVE_LOG: join(dir, "observe.jsonl") };
    const env = { ...base, DEVENV_TIER_SNAPSHOT: snapshot };

    const denied = call(enginePath, payload(`${CANARY_COMMAND} x`), env, hookCommand);
    if (denied.status !== 2) problems.push(`a command that must be refused ended with exit ${String(denied.status)}, expected 2`);
    else if (!denied.stderr.includes(CANARY_COMMAND)) problems.push("the refusal did not name the command on stderr");
    else if (denyDecisionOf(lane, denied.stdout) !== "deny") problems.push(`the refusal wrote no deny decision on stdout in the form the ${lane} lane reads`);

    const allowed = call(enginePath, payload("ls"), env, hookCommand);
    if (allowed.status !== 0 || allowed.stdout !== "") problems.push(`an ordinary command ended with exit ${String(allowed.status)} and ${allowed.stdout === "" ? "no" : "some"} output, expected exit 0 and none`);

    const junk = call(enginePath, "this is not json", env, hookCommand);
    if (junk.status !== 2) problems.push(`input that is not JSON ended with exit ${String(junk.status)}, expected 2`);

    const noSnapshot = call(enginePath, payload("ls"), { ...base, DEVENV_TIER_SNAPSHOT: join(dir, "absent.json") }, hookCommand);
    if (noSnapshot.status !== 2) problems.push(`a missing snapshot ended with exit ${String(noSnapshot.status)}, expected 2 (every command refused)`);
  } catch (e) {
    problems.push(`the canary could not run: ${(e as Error).message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { ok: problems.length === 0, problems };
}
