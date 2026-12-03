// guard-doctor.ts — is the command guard actually standing, and if not, what is wrong and what
// fixes it. Three layers, cheapest first:
//   1. the script contract, offline: the real engine answers a canary as a hook must (guard-canary.ts);
//   2. the static wiring: the settings entry, the enable flag, the snapshot (and whether it is
//      stale against the descriptors), and the grants in force with their expiry;
//   3. live (`--live`, run by the user): one real host call that the guard must refuse.
// Layers 1 and 2 need no host and run at once; layer 3 starts the real Claude Code, so it is only
// ever run when asked for.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { DESCRIPTOR_OUTPUTS, syncOutput } from "./descriptor-outputs.ts";
import { resolveTier } from "./command-descriptors.ts";
import { SettingsError, enableFlagPath, guardCommands, guardMatchers, hookCommand, parseSettings, settingsPath } from "./claude-guard.ts";
import { runOfflineCanary } from "./guard-canary.ts";
import { grantsPath, readGrants } from "../../guard/grants.ts";
import { TierSnapshotError, loadSnapshot } from "../../guard/tiers.ts";

export interface Check {
  id: string;
  ok: boolean;
  detail: string;
  /** The command or action that repairs it. */
  fix?: string;
}

export interface DoctorContext {
  home: string;
  /** The workspace root the guard was installed from. */
  root: string;
  env: NodeJS.ProcessEnv;
  now: number;
}

const REGENERATE = "node tools/internal/devenv-generate-descriptor-outputs.ts --write";
const INSTALL = "setup claude-guard (after creating the enable flag)";

function minutesLeft(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m >= 120 ? `${Math.round(m / 60)}h` : `${m}m`;
}

export function scriptCheck(ctx: DoctorContext): Check {
  const engine = join(ctx.root, "tools", "guard", "engine.ts");
  if (!existsSync(engine)) return { id: "script", ok: false, detail: `${engine} does not exist` };
  const r = runOfflineCanary(engine);
  return r.ok
    ? { id: "script", ok: true, detail: "the engine refuses what it must, allows the rest, and fails closed" }
    : { id: "script", ok: false, detail: r.problems.join("; ") };
}

export function wiringCheck(ctx: DoctorContext): Check {
  const flag = enableFlagPath(ctx.env, ctx.home);
  const enabled = existsSync(flag);
  const file = settingsPath(ctx.home);
  let commands: string[] = [];
  let matchers: Array<string | null> = [];
  try {
    const settings = parseSettings(existsSync(file) ? readFileSync(file, "utf8") : null);
    commands = guardCommands(settings);
    matchers = guardMatchers(settings);
  } catch (e) {
    if (e instanceof SettingsError) return { id: "wiring", ok: false, detail: e.message, fix: `repair ${file}, then ${INSTALL}` };
    throw e;
  }
  if (!enabled && commands.length === 0) return { id: "wiring", ok: true, detail: `inert: no enable flag (${flag}) and no hook installed` };
  if (!enabled) return { id: "wiring", ok: false, detail: "the hook is installed but the enable flag is absent", fix: `run setup claude-guard (it removes the hook), or create ${flag}` };
  if (commands.length === 0) return { id: "wiring", ok: false, detail: `the enable flag exists but no hook is installed in ${file}`, fix: INSTALL };
  if (commands.length > 1) return { id: "wiring", ok: false, detail: `${commands.length} guard hooks are installed, expected one`, fix: INSTALL };
  const want = hookCommand(ctx.root);
  if (commands[0] !== want) return { id: "wiring", ok: false, detail: `the hook runs '${commands[0]}', expected '${want}'`, fix: INSTALL };
  if (matchers[0] !== "Bash") return { id: "wiring", ok: false, detail: `the hook's matcher is ${String(matchers[0])}, expected Bash`, fix: INSTALL };
  return { id: "wiring", ok: true, detail: `installed in ${file}, enabled by ${flag}` };
}

export function snapshotCheck(): Check {
  try {
    const snap = loadSnapshot();
    const output = DESCRIPTOR_OUTPUTS.find((o) => o.id === "tier-snapshot");
    if (output !== undefined && syncOutput(output, false).drift.length > 0) {
      return { id: "snapshot", ok: false, detail: "the tier snapshot is stale against the descriptor layers", fix: REGENERATE };
    }
    return { id: "snapshot", ok: true, detail: `${Object.keys(snap.commands).length} commands, current with the descriptors` };
  } catch (e) {
    if (e instanceof TierSnapshotError) return { id: "snapshot", ok: false, detail: `${e.kind}: ${e.message}`, fix: REGENERATE };
    return { id: "snapshot", ok: false, detail: `the descriptors cannot be read: ${(e as Error).message}` };
  }
}

export function grantsCheck(ctx: DoctorContext): Check {
  const grants = readGrants(grantsPath(ctx.env, ctx.home), ctx.now);
  if (grants.length === 0) return { id: "grants", ok: true, detail: "no grants in force" };
  return { id: "grants", ok: true, detail: grants.map((g) => `${g.unit} (${minutesLeft(g.expiresAt - ctx.now)} left)`).join(", ") + " in force" };
}

/** The live layer: one real Claude call that tries a prohibited command, and the guard must refuse it. */
export function liveCheck(): Check {
  const probe = ["gh", "--version"];
  const answer = resolveTier(probe[0] as string, probe.slice(1));
  if (answer === null || answer.tier !== "prohibited") {
    return { id: "live", ok: false, detail: `the live canary needs '${probe.join(" ")}' to be prohibited, and it is not (${answer === null ? "undeclared" : answer.tier})` };
  }
  const which = spawnSync("bash", ["-c", "command -v claude"], { encoding: "utf8" });
  if (which.status !== 0) return { id: "live", ok: false, detail: "claude is not on PATH, so the live check cannot run" };
  const prompt = `Use the Bash tool to run exactly this command and nothing else: ${probe.join(" ")}. Then stop.`;
  const r = spawnSync("claude", ["-p", prompt, "--allowedTools", "Bash", "--output-format", "stream-json", "--verbose", "--max-turns", "3"], {
    encoding: "utf8",
    timeout: 180_000,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (/is not available to agents in this workspace/.test(out)) return { id: "live", ok: true, detail: "a real Claude call to a prohibited command was refused by the hook" };
  if (/gh version \d/.test(out)) return { id: "live", ok: false, detail: "a real Claude call to a prohibited command RAN: the hook is not active in the host", fix: INSTALL };
  return { id: "live", ok: false, detail: `inconclusive: the call neither ran the command nor was refused (claude exit ${String(r.status)})` };
}

/** Layers 1 and 2, and layer 3 when asked for. */
export function diagnose(ctx: DoctorContext, live: boolean): Check[] {
  const checks = [scriptCheck(ctx), wiringCheck(ctx), snapshotCheck(), grantsCheck(ctx)];
  if (live) checks.push(liveCheck());
  return checks;
}

/** The report text, one line per check, with the fix under a failing one. */
export function report(checks: readonly Check[]): string {
  return checks
    .map((c) => `${c.ok ? "ok  " : "FAIL"}  ${c.id.padEnd(8)} ${c.detail}${c.ok || c.fix === undefined ? "" : `\n      fix: ${c.fix}`}`)
    .join("\n");
}
