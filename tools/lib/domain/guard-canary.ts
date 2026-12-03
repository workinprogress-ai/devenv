// guard-canary.ts — the offline contract check of the guard script: run the real engine
// against a snapshot of its own and see that it answers as a hook must. It needs no host and no
// descriptors, so it can run at every install and every diagnosis.
//
// A canary that only shows the script starts would pass a guard that allows everything; so the
// check also needs a command that must be refused, an ordinary one that must pass, input it must
// refuse, and a missing snapshot, which must refuse everything.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface CanaryResult {
  ok: boolean;
  problems: string[];
}

const CANARY_COMMAND = "guard-canary-prohibited";

function call(engine: string, input: string, env: NodeJS.ProcessEnv): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [engine], { input, encoding: "utf8", env, timeout: 15_000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const payload = (command: string): string =>
  JSON.stringify({ session_id: "canary", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

/** Run the engine at `enginePath` through the contract. */
export function runOfflineCanary(enginePath: string): CanaryResult {
  const dir = mkdtempSync(join(tmpdir(), "guard-canary-"));
  const problems: string[] = [];
  try {
    const snapshot = join(dir, "tiers.json");
    writeFileSync(snapshot, JSON.stringify({ schema: 1, commands: { [CANARY_COMMAND]: { tier: "prohibited", layer: "builtin", route: "the canary route" } } }));
    const base = { ...process.env, XDG_STATE_HOME: join(dir, "state"), DEVENV_GUARD_OBSERVE_LOG: join(dir, "observe.jsonl") };
    const env = { ...base, DEVENV_TIER_SNAPSHOT: snapshot };

    const denied = call(enginePath, payload(`${CANARY_COMMAND} x`), env);
    if (denied.status !== 2) problems.push(`a command that must be refused ended with exit ${String(denied.status)}, expected 2`);
    else if (!denied.stderr.includes(CANARY_COMMAND)) problems.push("the refusal did not name the command on stderr");
    else if (!denied.stdout.includes('"permissionDecision":"deny"')) problems.push("the refusal wrote no deny decision on stdout");

    const allowed = call(enginePath, payload("ls"), env);
    if (allowed.status !== 0 || allowed.stdout !== "") problems.push(`an ordinary command ended with exit ${String(allowed.status)} and ${allowed.stdout === "" ? "no" : "some"} output, expected exit 0 and none`);

    const junk = call(enginePath, "this is not json", env);
    if (junk.status !== 2) problems.push(`input that is not JSON ended with exit ${String(junk.status)}, expected 2`);

    const noSnapshot = call(enginePath, payload("ls"), { ...base, DEVENV_TIER_SNAPSHOT: join(dir, "absent.json") });
    if (noSnapshot.status !== 2) problems.push(`a missing snapshot ended with exit ${String(noSnapshot.status)}, expected 2 (every command refused)`);
  } catch (e) {
    problems.push(`the canary could not run: ${(e as Error).message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { ok: problems.length === 0, problems };
}
