// project-settings-scan.ts — find project-level settings files that switch the user's guard hook off,
// on both lanes. Claude Code and the Copilot CLI merge hook lists across scopes, so a project cannot
// remove a user hook by listing others; the one project-level setting measured to remove it is
// `disableAllHooks`. The Copilot CLI also reads `.claude/settings*.json`, so those files matter on both
// lanes. `disabledHooks` is refused when non-empty. The Copilot CLI ignores a repository's copy of it, so
// this refusal is stricter than the measured threat needs; it stays until the owner rules on relaxing it.
// A file that does not parse is refused too: what a host would do with it is not something to bet the
// guard on.
// Pure functions over text, a directory tree, or a git ref; nothing here changes anything.
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export interface SettingsFinding {
  /** Path relative to the scanned root, forward slashes. */
  path: string;
  problem: string;
}

/** A project settings file a host reads, at any depth: `.claude/settings.json` and `settings.local.json`
 *  (both hosts read them), and the Copilot CLI's `.github/copilot/settings.json` and `settings.local.json`. */
const SETTINGS_PATH = /(^|\/)(\.claude|\.github\/copilot)\/settings(\.local)?\.json$/;

const MAX_DEPTH = 8;
const SKIPPED_DIRS = new Set([".git", "node_modules"]);

export function isProjectSettingsPath(path: string): boolean {
  return SETTINGS_PATH.test(path);
}

/** Why this settings text must be refused, or null when it leaves the hooks alone. */
export function judgeSettings(text: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "is not valid JSON";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "is not a JSON object";
  const flag = (parsed as Record<string, unknown>)["disableAllHooks"];
  if (flag !== undefined && flag !== false) return "sets disableAllHooks, which switches off every user-level hook, the command guard included";
  const suppressed = (parsed as Record<string, unknown>)["disabledHooks"];
  const empty = Array.isArray(suppressed) ? suppressed.length === 0 : typeof suppressed === "object" && suppressed !== null && Object.keys(suppressed).length === 0;
  if (suppressed !== undefined && !empty) return "sets disabledHooks, which can suppress individual user-level hooks";
  return null;
}

/** Findings for the settings files in a working tree. Symbolic links are judged as the file they point at is read. */
export function scanTree(root: string): SettingsFinding[] {
  const found: SettingsFinding[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(dir, name);
      const relPath = rel === "" ? name : `${rel}/${name}`;
      let isDir = false;
      try {
        isDir = lstatSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        if (!SKIPPED_DIRS.has(name)) walk(full, relPath, depth + 1);
      } else if (isProjectSettingsPath(relPath)) {
        let problem: string | null;
        try {
          problem = judgeSettings(readFileSync(full, "utf8"));
        } catch {
          problem = "cannot be read";
        }
        if (problem !== null) found.push({ path: relPath, problem });
      }
    }
  };
  if (existsSync(root)) walk(root, "", 0);
  return found;
}

/** Findings for the settings files in the tree a git ref points at, read without checking anything out. */
export function scanRef(repo: string, ref: string): SettingsFinding[] {
  const listed = spawnSync("git", ["-C", repo, "ls-tree", "-r", "--name-only", "-z", ref], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (listed.status !== 0) return [{ path: ref, problem: "cannot be listed" }];
  const found: SettingsFinding[] = [];
  for (const path of (listed.stdout ?? "").split("\0")) {
    if (path === "" || !isProjectSettingsPath(path)) continue;
    const shown = spawnSync("git", ["-C", repo, "show", `${ref}:${path}`], { encoding: "utf8" });
    const problem = shown.status === 0 ? judgeSettings(shown.stdout ?? "") : "cannot be read";
    if (problem !== null) found.push({ path, problem });
  }
  return found;
}
