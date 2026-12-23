// claude-guard.ts — the command guard's footprint in Claude Code's user settings
// (~/.claude/settings.json), and the machine-local file that switches it off.
//
// The guard is a PreToolUse hook on the Bash tool whose command runs the engine by absolute
// path. The step that installs it owns exactly one thing in that file: the hook entries whose
// command is `node <path>/tools/guard/engine.ts`, found by that command alone, so a re-run
// replaces instead of duplicating and nothing the user wrote is touched. It also owns the
// attribution suppression it set (see ATTRIBUTION). Both are pure functions over the parsed
// settings here; the step does the file I/O.
//
// On by default: the guard is installed unless the opt-out file exists.
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bashQuote } from "../core/shell-quote.ts";

/** The devenv config directory for machine-local guard files, outside every repository. */
function guardConfigDir(env: NodeJS.ProcessEnv, home: string): string {
  const config = typeof env["XDG_CONFIG_HOME"] === "string" && env["XDG_CONFIG_HOME"].startsWith("/") ? env["XDG_CONFIG_HOME"] : join(home, ".config");
  return join(config, "devenv");
}

/** The opt-out file: a plain, empty file outside every repository. Absent (the default) installs the guard,
 *  present removes only the guard's own entries. The legacy `guard-enabled` file the guard used to need is
 *  never read: it neither enables nor disables anything. */
export function optOutPath(env: NodeJS.ProcessEnv, home: string): string {
  return join(guardConfigDir(env, home), "guard-disabled");
}

export const settingsPath = (home: string): string => join(home, ".claude", "settings.json");

/** Claude Code's managed settings file on Linux. Its hooks survive a project's or the user's `disableAllHooks`,
 *  which the user-level file's hooks do not. It is root-owned, so the step writes it through sudo. The
 *  override exists so tests can point the step at a scratch file. */
export function managedSettingsPath(env: NodeJS.ProcessEnv): string {
  const override = env["DEVENV_CLAUDE_MANAGED_SETTINGS"];
  return typeof override === "string" && override.startsWith("/") ? override : "/etc/claude-code/managed-settings.json";
}

/** The command the hook runs: the engine, by absolute path (a hook's working directory is the project's),
 *  quoted so a root with a space still names one path. The `|| exit 2` suffix makes a `node` that is
 *  missing, too old or fails to start a deny: on hosts that fail open on exit 1 or 127 it would
 *  otherwise let the command through unguarded. */
export const hookCommand = (toolboxRoot: string): string => `node ${bashQuote(join(toolboxRoot, "tools", "guard", "engine.ts"))} || exit 2`;

const OWN_COMMAND = /^node (?:'(?:[^']|'\\'')*\/tools\/guard\/engine\.ts'|[^\s']*\/tools\/guard\/engine\.ts) \|\| exit 2$/;

/** True when a hook command is the guard's. */
export const isGuardCommand = (command: unknown): boolean => typeof command === "string" && OWN_COMMAND.test(command.trim());

/** Commit and pull request attribution is switched off at the source: an empty string hides each. */
export const ATTRIBUTION = { commit: "", pr: "" } as const;

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Parse the settings file's text: absent is an empty object; anything else must be a JSON object. */
export function parseSettings(text: string | null): Obj {
  if (text === null || text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new SettingsError(`settings.json is not valid JSON (${(e as Error).message}); left untouched`);
  }
  if (!isObj(parsed)) throw new SettingsError("settings.json is not a JSON object; left untouched");
  return parsed;
}

/** The PreToolUse matcher groups, checked to be the shape the step can edit. */
function preToolUse(settings: Obj): unknown[] | null {
  const hooks = settings["hooks"];
  if (hooks === undefined) return null;
  if (!isObj(hooks)) throw new SettingsError("settings.json 'hooks' is not an object; left untouched");
  const list = hooks["PreToolUse"];
  if (list === undefined) return null;
  if (!Array.isArray(list)) throw new SettingsError("settings.json hooks.PreToolUse is not a list; left untouched");
  return list;
}

/** The guard's hook commands found in the settings, in order. */
export function guardCommands(settings: Obj): string[] {
  const out: string[] = [];
  for (const group of preToolUse(settings) ?? []) {
    if (!isObj(group) || !Array.isArray(group["hooks"])) continue;
    for (const h of group["hooks"] as unknown[]) if (isObj(h) && isGuardCommand(h["command"])) out.push((h["command"] as string).trim());
  }
  return out;
}

/** The matchers of the groups that hold a guard entry. */
export function guardMatchers(settings: Obj): Array<string | null> {
  const out: Array<string | null> = [];
  for (const group of preToolUse(settings) ?? []) {
    if (!isObj(group) || !Array.isArray(group["hooks"])) continue;
    if ((group["hooks"] as unknown[]).some((h) => isObj(h) && isGuardCommand(h["command"]))) out.push(typeof group["matcher"] === "string" ? group["matcher"] : null);
  }
  return out;
}

function withoutGuard(settings: Obj): Obj {
  const next = clone(settings);
  const list = preToolUse(next);
  if (list === null) return next;
  const kept: unknown[] = [];
  for (const group of list) {
    if (isObj(group) && Array.isArray(group["hooks"])) {
      const hooks = (group["hooks"] as unknown[]).filter((h) => !(isObj(h) && isGuardCommand(h["command"])));
      if (hooks.length === (group["hooks"] as unknown[]).length) kept.push(group);
      else if (hooks.length > 0) kept.push({ ...group, hooks });
    } else kept.push(group);
  }
  const hooks = next["hooks"] as Obj;
  if (kept.length > 0) hooks["PreToolUse"] = kept;
  else delete hooks["PreToolUse"];
  if (Object.keys(hooks).length === 0) delete next["hooks"];
  return next;
}

/** The same value with every object's keys sorted, so two settings are equal whatever order their keys came in. */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
}

const isSuppressed = (a: unknown): boolean => isObj(a) && Object.keys(a).sort().join() === "commit,pr" && a["commit"] === "" && a["pr"] === "";

/** The settings with the guard installed: one Bash hook group holding the engine command, and
 *  attribution suppressed when the user has not set it (`attribution: false` leaves it alone, as the
 *  managed file does). Everything else is carried unchanged. */
export function installGuard(settings: Obj, command: string, options: { attribution?: boolean } = {}): { settings: Obj; changed: boolean } {
  const next = withoutGuard(settings);
  const hooks = isObj(next["hooks"]) ? (next["hooks"] as Obj) : {};
  const list = Array.isArray(hooks["PreToolUse"]) ? (hooks["PreToolUse"] as unknown[]) : [];
  hooks["PreToolUse"] = [...list, { matcher: "Bash", hooks: [{ type: "command", command }] }];
  next["hooks"] = hooks;
  if (options.attribution !== false && next["attribution"] === undefined) next["attribution"] = { ...ATTRIBUTION };
  return { settings: next, changed: canon(next) !== canon(settings) };
}

/** The settings without the guard's entries, and without the attribution suppression when it is exactly ours. */
export function removeGuard(settings: Obj, options: { attribution?: boolean } = {}): { settings: Obj; changed: boolean } {
  const next = withoutGuard(settings);
  if (options.attribution !== false && isSuppressed(next["attribution"])) delete next["attribution"];
  return { settings: next, changed: canon(next) !== canon(settings) };
}

/** The text to write back. */
export const settingsText = (settings: Obj): string => `${JSON.stringify(settings, null, 2)}\n`;

/** Write a user settings file beside itself and rename; one that is a link is written through, never replaced. */
export function writeSettingsFile(file: string, settings: Obj): void {
  const target = existsSync(file) ? realpathSync(file) : file;
  mkdirSync(dirname(target), { recursive: true });
  const part = `${target}.${process.pid}.part`;
  // An existing file keeps its permission bits (a settings file is often 0600); a new one is written as usual.
  const mode = existsSync(target) ? statSync(target).mode & 0o7777 : undefined;
  writeFileSync(part, settingsText(settings), mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(part, mode);
  renameSync(part, target);
}
