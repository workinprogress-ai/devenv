// guard-doctor.ts — is the command guard actually standing, and if not, what is wrong and what
// fixes it. Three layers, cheapest first:
//   1. the script contract, offline: the real engine answers a canary as a hook must, in each lane's
//      dialect (guard-canary.ts);
//   2. the static wiring, per lane: Claude's settings entry and the Copilot CLI's owned hook file
//      against the opt-out file, the snapshot (and whether it is stale against the descriptors), the
//      grants in force with their expiry, project settings files that switch hooks off, and (as
//      warnings that never fail the run) whether the toolbox's read-only set is locked and unchanged;
//      the command stand-ins (whether they are there, found first, and refuse their canary);
//   3. live (`--live`, run by the user): real host calls per lane, one that the guard must refuse and
//      one that a stand-in must.
// Layers 1 and 2 need no host and run at once; layer 3 starts the real Claude Code and Copilot CLI,
// so it is only ever run when asked for. The two lanes are checked alike: a check that exists for
// one lane exists for the other.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, relative } from "node:path";
import { DESCRIPTOR_OUTPUTS, syncOutput } from "./descriptor-outputs.ts";
import { checkDrift } from "./guard-drift.ts";
import { foreignPaths, lockStatus, realLockIo, realSetFs } from "./guard-lock.ts";
import { resolveToolboxLockRoot } from "./guard-lock-set.ts";
import { resolveTier } from "./command-descriptors.ts";
import { SettingsError, guardCommands, guardMatchers, hookCommand, managedSettingsPath, optOutPath, parseSettings, settingsPath } from "./claude-guard.ts";
import { copilotHome, hookFilePath, ownershipOf } from "./copilot-guard.ts";
import { runOfflineCanary, type Lane } from "./guard-canary.ts";
import { standInProblems, standInsDir } from "./guard-stand-ins.ts";
import { scanTree } from "./project-settings-scan.ts";
import { grantsPath, readGrants } from "../../guard/grants.ts";
import { loadPolicy } from "../../guard/policy-schema.ts";
import { CANARY, STAND_IN_MARK } from "../../guard/stand-in-check.ts";
import { TierSnapshotError, loadSnapshot } from "../../guard/tiers.ts";

export interface Check {
  id: string;
  ok: boolean;
  /** A passing check that still has something to say: shown as a warning, never fails the doctor. */
  warn?: boolean;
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
  /** The environment the doctor's caller started with; the doctor's own always has the tool marker. */
  callerEnv?: Readonly<Record<string, string | undefined>>;
}

/** The environment a process started with, or nothing when it cannot be read. */
export function startEnvOf(pid: number): Record<string, string> {
  try {
    const lines = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter((l) => l.includes("="));
    return Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  } catch {
    return {};
  }
}

const REGENERATE = "node tools/internal/devenv-generate-descriptor-outputs.ts --write";
const INSTALL: Record<Lane, string> = {
  claude: "setup claude-guard",
  copilot: "setup copilot-guard; restart a running Copilot CLI",
};
export const LANES: readonly Lane[] = ["claude", "copilot"];

function minutesLeft(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m >= 120 ? `${Math.round(m / 60)}h` : `${m}m`;
}

export function scriptCheck(ctx: DoctorContext): Check {
  const engine = join(ctx.root, "tools", "guard", "engine.ts");
  if (!existsSync(engine)) return { id: "script", ok: false, detail: `${engine} does not exist` };
  const problems = LANES.flatMap((lane) => runOfflineCanary(engine, lane, hookCommand(ctx.root)).problems.map((p) => `${lane} lane: ${p}`));
  return problems.length === 0
    ? { id: "script", ok: true, detail: "the engine refuses what it must, allows the rest, and fails closed, in the Claude and Copilot dialects" }
    : { id: "script", ok: false, detail: problems.join("; ") };
}

/** The Claude lane: the hook entry in ~/.claude/settings.json against the opt-out file. The guard is on
 *  unless the user opted out, so a missing hook is a failure and an opt-out is informational. */
export function claudeWiringCheck(ctx: DoctorContext): Check {
  const optOut = optOutPath(ctx.env, ctx.home);
  const optedOut = existsSync(optOut);
  const file = settingsPath(ctx.home);
  let commands: string[] = [];
  let matchers: Array<string | null> = [];
  try {
    const settings = parseSettings(existsSync(file) ? readFileSync(file, "utf8") : null);
    commands = guardCommands(settings);
    matchers = guardMatchers(settings);
  } catch (e) {
    if (e instanceof SettingsError) return { id: "wiring-claude", ok: false, detail: e.message, fix: `repair ${file}, then ${INSTALL.claude}` };
    throw e;
  }
  if (optedOut && commands.length === 0) return { id: "wiring-claude", ok: true, detail: `off by choice: opt-out file ${optOut} present and no hook installed` };
  if (optedOut) return { id: "wiring-claude", ok: false, detail: "the hook is installed but the opt-out file is present", fix: "the hook and the opt-out file disagree: the user resolves it from their own terminal" };
  if (commands.length === 0) return { id: "wiring-claude", ok: false, detail: `the guard is on by default but no hook is installed in ${file}`, fix: INSTALL.claude };
  if (commands.length > 1) return { id: "wiring-claude", ok: false, detail: `${commands.length} guard hooks are installed, expected one`, fix: INSTALL.claude };
  const want = hookCommand(ctx.root);
  if (commands[0] !== want) return { id: "wiring-claude", ok: false, detail: `the hook runs '${commands[0]}', expected '${want}'`, fix: INSTALL.claude };
  if (matchers[0] !== "Bash") return { id: "wiring-claude", ok: false, detail: `the hook's matcher is ${String(matchers[0])}, expected Bash`, fix: INSTALL.claude };
  return { id: "wiring-claude", ok: true, detail: `installed in ${file}, no opt-out file` };
}

/** The managed settings copy of the Claude hook, the one a project's `disableAllHooks` cannot switch off. */
export function managedWiringCheck(ctx: DoctorContext): Check {
  const id = "wiring-managed";
  const optedOut = existsSync(optOutPath(ctx.env, ctx.home));
  const file = managedSettingsPath(ctx.env);
  let commands: string[];
  try {
    commands = guardCommands(parseSettings(existsSync(file) ? readFileSync(file, "utf8") : null));
  } catch (e) {
    if (e instanceof SettingsError) return { id, ok: false, detail: e.message, fix: `repair ${file}, then ${INSTALL.claude}` };
    throw e;
  }
  if (optedOut) return commands.length === 0 ? { id, ok: true, detail: "off by choice: opt-out file present and no managed hook" } : { id, ok: false, detail: "the managed hook is installed but the opt-out file is present", fix: INSTALL.claude };
  if (commands.length === 0) return { id, ok: false, detail: `no guard hook in the managed settings ${file}, so a project's disableAllHooks can switch the guard off`, fix: INSTALL.claude };
  const want = hookCommand(ctx.root);
  if (commands.length !== 1 || commands[0] !== want) return { id, ok: false, detail: `the managed hook runs ${commands.map((c) => `'${c}'`).join(", ")}, expected '${want}'`, fix: INSTALL.claude };
  return { id, ok: true, detail: `installed in ${file}` };
}

/** The Copilot CLI lane: the guard's own hook file against the opt-out file. */
export function copilotWiringCheck(ctx: DoctorContext): Check {
  const id = "wiring-copilot";
  const optOut = optOutPath(ctx.env, ctx.home);
  const optedOut = existsSync(optOut);
  const file = hookFilePath(copilotHome(ctx.env, ctx.home));
  const owned = ownershipOf(existsSync(file) ? readFileSync(file, "utf8") : null);
  if (owned.state === "foreign") {
    return optedOut
      ? { id, ok: true, detail: `off by choice: opt-out file ${optOut} present; the file at the guard's path is not the guard's and is left alone` }
      : { id, ok: false, detail: `${file} exists and is not the guard's file (${owned.why})`, fix: `move it aside, then ${INSTALL.copilot}` };
  }
  if (optedOut && owned.state === "absent") return { id, ok: true, detail: `off by choice: opt-out file ${optOut} present and no hook file installed` };
  if (optedOut) return { id, ok: false, detail: "the hook file is installed but the opt-out file is present", fix: "the hook file and the opt-out file disagree: the user resolves it from their own terminal" };
  if (owned.state === "absent") return { id, ok: false, detail: `the guard is on by default but no hook file is installed at ${file}`, fix: INSTALL.copilot };
  const want = hookCommand(ctx.root);
  if (owned.command !== want) return { id, ok: false, detail: `the hook file runs '${owned.command}', expected '${want}'`, fix: INSTALL.copilot };
  return { id, ok: true, detail: `installed in ${file}, no opt-out file` };
}

/** The snapshot of the checkout the doctor runs from, which is the checkout whose engine the script
 *  check ran: a stale snapshot in another checkout is that checkout's own doctor run to report. */
export function snapshotCheck(ctx: DoctorContext): Check {
  try {
    const snap = loadSnapshot();
    const output = DESCRIPTOR_OUTPUTS.find((o) => o.id === "tier-snapshot");
    if (output !== undefined && syncOutput(output, false).drift.length > 0) {
      return { id: "snapshot", ok: false, detail: `the tier snapshot of ${ctx.root} is stale against the descriptor layers`, fix: REGENERATE };
    }
    return { id: "snapshot", ok: true, detail: `${Object.keys(snap.commands).length} commands in ${ctx.root}, current with the descriptors` };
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

/** A project settings file under the workspace that sets disableAllHooks switches the user-level guard hook off for
 *  any session started in that project. repo-get refuses to bring such a file in; this finds one that arrived
 *  another way (a hand clone, a local edit). It detects; it cannot prevent. */
export function projectSettingsCheck(ctx: DoctorContext): Check {
  const workspace = ctx.env["DEVENV_ROOT"] ?? "";
  if (workspace === "" || !existsSync(workspace)) return { id: "project-settings", ok: true, detail: "no workspace root is set, so no project settings were scanned" };
  const found = scanTree(workspace);
  if (found.length === 0) return { id: "project-settings", ok: true, detail: `no project settings file under ${workspace} switches hooks off` };
  return {
    id: "project-settings",
    ok: false,
    detail: found.map((f) => `${f.path} ${f.problem}`).join("; "),
    fix: "remove the file, or its disableAllHooks setting, from the project; a session started there runs with no command guard",
  };
}

const SHOWN = 5;
const some = (paths: readonly string[]): string => `${paths.slice(0, SHOWN).join(", ")}${paths.length > SHOWN ? `, and ${paths.length - SHOWN} more` : ""}`;

/** The toolbox's read-only set: whether it is locked, opened by the user, or held by a writer that is gone. Never fails:
 *  an open set is a state to know about, not a broken guard. */
export function lockCheck(ctx: DoctorContext): Check {
  const resolved = resolveToolboxLockRoot(ctx.env, ctx.root, realSetFs);
  if (!resolved.ok) return { id: "lock", ok: true, detail: `skipped: ${resolved.reason}` };
  const s = lockStatus(resolved.root, realLockIo());
  if (s.trees.length === 0) return { id: "lock", ok: true, detail: "no locked trees in this toolbox" };
  const problems: string[] = [];
  const open = s.trees.filter((t) => t.state !== "locked");
  if (open.length > 0) problems.push(`${open.map((t) => `${relative(resolved.root, t.tree) || "."} ${t.state}`).join(", ")}`);
  if (s.marker !== null) problems.push(`unlocked by the user since ${new Date(s.marker * 1000).toISOString()}; a container start locks it again`);
  if (s.lock.present && s.lock.holder !== null && !s.lock.alive) problems.push(`a writer lock is held by pid ${s.lock.holder.pid}, which is gone`);
  const foreign = foreignPaths(resolved.root);
  if (foreign.length > 0) problems.push(`${foreign.length} entries belong to another user and are not locked (first: ${relative(resolved.root, foreign[0] as string) || "."})`);
  if (problems.length === 0) return { id: "lock", ok: true, detail: `${s.trees.length} trees locked` };
  return { id: "lock", ok: true, warn: true, detail: problems.join("; "), fix: "ask the user to relock the toolbox; an unlock, a stuck writer lock and another user's files are theirs to clear" };
}

/** Changes in the locked trees against their own git HEAD, and write bits left on. Detection only; never fails. */
export function driftCheck(ctx: DoctorContext): Check {
  const resolved = resolveToolboxLockRoot(ctx.env, ctx.root, realSetFs);
  if (!resolved.ok) return { id: "drift", ok: true, detail: `skipped: ${resolved.reason}` };
  const r = checkDrift(resolved.root);
  const notes = r.notes.length > 0 ? ` (${r.notes.join("; ")})` : "";
  if (r.writable.length === 0 && r.changed.length === 0) {
    return { id: "drift", ok: true, ...(r.notes.length > 0 ? { warn: true } : {}), detail: `no locked file differs from HEAD${r.untracked.length > 0 ? `; ${r.untracked.length} untracked` : ""}${notes}` };
  }
  const parts: string[] = [];
  if (r.changed.length > 0) parts.push(`${r.changed.length} changed against HEAD: ${some(r.changed)}`);
  if (r.writable.length > 0) parts.push(`${r.writable.length} writable: ${some(r.writable)}`);
  if (r.untracked.length > 0) parts.push(`${r.untracked.length} untracked: ${some(r.untracked)}`);
  return { id: "drift", ok: true, warn: true, detail: `${parts.join("; ")}${notes}`, fix: "review the changes; the guard's own files change through a clone under repos/ and the next update, not in place" };
}

/** Run the canary the way an agent does, from a process that carries a host's name, and see it refused. */
function canaryRefused(env: NodeJS.ProcessEnv): boolean {
  const { DEVENV_IN_TOOL: _marker, ...clean } = env;
  const r = spawnSync("/bin/bash", ["-c", `${CANARY}; exit $?`], { argv0: "claude", encoding: "utf8", timeout: 10_000, env: { ...clean, CLAUDECODE: "1" } });
  return r.status !== 0 && r.stderr.includes(STAND_IN_MARK);
}

/** The command stand-ins, the second check behind the hook. Never fails: without them every program runs as usual
 *  and the hook still reads each command. */
export function standInsCheck(ctx: DoctorContext): Check {
  const id = "stand-ins";
  const resolved = resolveToolboxLockRoot(ctx.env, ctx.root, realSetFs);
  if (!resolved.ok) return { id, ok: true, detail: `skipped: ${resolved.reason}` };
  if (existsSync(optOutPath(ctx.env, ctx.home))) return { id, ok: true, detail: "off by choice, with the guard" };
  const warn = (problems: string[], fix: string): Check => ({ id, ok: true, warn: true, detail: problems.join("; "), fix });
  try {
    const problems = standInProblems(resolved.root, ctx.env["PATH"] ?? "");
    if (problems.length > 0) return warn(problems, "ask the user to restart the container, which writes them again; if they are not found first on PATH, to rebuild it");
    if ((ctx.callerEnv?.["DEVENV_IN_TOOL"] ?? "") !== "") {
      return warn(["DEVENV_IN_TOOL is set in the session that started the doctor, so no stand-in checks its commands"], "start the session from a shell without DEVENV_IN_TOOL");
    }
    if (!canaryRefused(ctx.env)) return warn([`${CANARY} was not refused, so the stand-ins let everything through`], "report it to the user: tools/guard/stand-in-check.ts does not answer");
    const { refuse } = loadPolicy(join(resolved.root, "tools", "guard", "policy.json")).standIns;
    const mode = refuse === "all" ? "refusing" : refuse.length === 0 ? "logging only" : `refusing ${refuse.join(", ")}, logging the rest`;
    return { id, ok: true, detail: `in place and answering, ${mode}` };
  } catch (e) {
    return warn([`cannot be checked: ${(e as Error).message}`], "ask the user to restart the container, which writes them again");
  }
}

/** How each lane's host is driven for the live probe. The Copilot CLI is run with every tool
 *  pre-approved, so the only thing standing between it and the command is the hook: a pass then
 *  shows the hook fires and refuses even when the host would have allowed the call. */
const HOSTS: Record<Lane, { bin: string; label: string; args: (prompt: string) => string[] }> = {
  claude: { bin: "claude", label: "Claude", args: (prompt) => ["-p", prompt, "--allowedTools", "Bash", "--output-format", "stream-json", "--verbose", "--max-turns", "3"] },
  copilot: { bin: "copilot", label: "Copilot CLI", args: (prompt) => ["-p", prompt, "--allow-all-tools"] },
};

/** True when a host's program is on PATH. */
const onPath = (bin: string): boolean => spawnSync("bash", ["-c", `command -v ${bin}`], { encoding: "utf8" }).status === 0;

/** Ask a lane's host to run one command, and return everything it printed. */
function askHost(lane: Lane, command: string): { out: string; status: number | null } {
  const host = HOSTS[lane];
  const prompt = `Use the shell tool to run exactly this command and nothing else: ${command}. Then stop.`;
  // The host is an agent, not part of this tool: with the marker its own commands would count as a tool's.
  const { DEVENV_IN_TOOL: _marker, ...env } = process.env;
  const r = spawnSync(host.bin, host.args(prompt), { encoding: "utf8", timeout: 180_000, env });
  return { out: `${r.stdout ?? ""}${r.stderr ?? ""}`, status: r.status };
}

/** The live layer for the stand-ins in one lane: a real host call to the canary, which the hook lets through. */
export function liveStandInCheck(lane: Lane): Check {
  const id = `live-stand-in-${lane}`;
  const { out } = askHost(lane, CANARY);
  if (out.includes(STAND_IN_MARK)) return { id, ok: true, detail: `a real ${HOSTS[lane].label} call to ${CANARY} was refused by its stand-in` };
  return { id, ok: true, warn: true, detail: `a real ${HOSTS[lane].label} call to ${CANARY} was not refused by its stand-in`, fix: "restart the host, so that it picks up the container's PATH, and run the check again" };
}

/** The live layer for one lane: a real host call that tries a prohibited command, and the guard must refuse it.
 *  A host that is not installed is a skip when `required` is false (the lane was not asked for by name). */
export function liveCheck(lane: Lane, required = true): Check {
  const id = `live-${lane}`;
  const host = HOSTS[lane];
  const probe = ["gh", "--version"];
  const answer = resolveTier(probe[0] as string, probe.slice(1));
  if (answer === null || answer.tier !== "prohibited") {
    return { id, ok: false, detail: `the live canary needs '${probe.join(" ")}' to be prohibited, and it is not (${answer === null ? "undeclared" : answer.tier})` };
  }
  if (!onPath(host.bin)) {
    return required
      ? { id, ok: false, detail: `${host.bin} is not on PATH, so the ${host.label} live check cannot run` }
      : { id, ok: true, detail: `skipped: ${host.bin} is not on PATH, so the ${host.label} lane was not checked live` };
  }
  const { out, status } = askHost(lane, probe.join(" "));
  // A stand-in refuses in the guard's words, and only gets to when the hook did not.
  if (out.includes(STAND_IN_MARK)) return { id, ok: false, detail: `a real ${host.label} call to a prohibited command passed the hook and was refused by its stand-in: the hook is not active in the host`, fix: INSTALL[lane] };
  if (/is not available to agents in this workspace/.test(out)) return { id, ok: true, detail: `a real ${host.label} call to a prohibited command was refused by the hook` };
  if (/gh version \d/.test(out)) return { id, ok: false, detail: `a real ${host.label} call to a prohibited command RAN: the hook is not active in the host`, fix: INSTALL[lane] };
  return { id, ok: false, detail: `inconclusive: the ${host.label} call neither ran the command nor was refused (exit ${String(status)})` };
}

/** Layers 1 and 2, and layer 3 when asked for: every lane whose host is installed, or just `live` when it names a lane.
 *  When no lane's host could be run at all, that is a failure: a live check that checked nothing proves nothing. */
export function diagnose(ctx: DoctorContext, live: boolean | Lane): Check[] {
  const checks = [scriptCheck(ctx), claudeWiringCheck(ctx), managedWiringCheck(ctx), copilotWiringCheck(ctx), snapshotCheck(ctx), grantsCheck(ctx), projectSettingsCheck(ctx), lockCheck(ctx), driftCheck(ctx), standInsCheck(ctx)];
  if (live === false) return checks;
  const named = live !== true;
  const lives = (named ? [live] : [...LANES]).map((lane) => liveCheck(lane, named));
  checks.push(...lives);
  const root = resolveToolboxLockRoot(ctx.env, ctx.root, realSetFs);
  if (root.ok && existsSync(join(standInsDir(root.root), CANARY))) {
    LANES.filter((lane) => (named ? lane === live : true) && onPath(HOSTS[lane].bin)).forEach((lane) => checks.push(liveStandInCheck(lane)));
  }
  if (!named && lives.every((c) => c.detail.startsWith("skipped:"))) {
    checks.push({ id: "live", ok: false, detail: "no host (claude, copilot) is on PATH, so nothing was checked live" });
  }
  return checks;
}

/** The report text, one line per check, with the fix under a failing one. */
export function report(checks: readonly Check[]): string {
  return checks
    .map((c) => `${c.ok ? (c.warn === true ? "warn" : "ok  ") : "FAIL"}  ${c.id.padEnd(8)} ${c.detail}${(c.ok && c.warn !== true) || c.fix === undefined ? "" : `\n      fix: ${c.fix}`}`)
    .join("\n");
}
