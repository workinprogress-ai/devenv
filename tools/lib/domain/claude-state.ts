// claude-state.ts — keep Claude Code's session history on the workspace volume, which outlives a container rebuild.
// The home directory does not, so ~/.claude/<sub> is a symlink to <toolbox>/.runtime/claude/<sub>.
import { cpSync, lstatSync, mkdirSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** The ~/.claude subfolders that hold sessions and history. */
export const CLAUDE_STATE_DIRS: readonly string[] = ["projects", "file-history", "plans"];

export interface ClaudeStateResult {
  /** Subfolders whose link was created or corrected. */
  linked: string[];
  /** Entries moved from a real ~/.claude/<sub> into the persistent copy, as "<sub>/<entry>". */
  migrated: string[];
  warnings: string[];
}

const kind = (path: string): "none" | "link" | "dir" | "other" => {
  try {
    const st = lstatSync(path);
    return st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : "other";
  } catch {
    return "none";
  }
};

function move(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true });
  }
}

/** Merge the entries of a real directory into the persistent one; an entry already there wins and stays behind. */
function mergeInto(sub: string, from: string, to: string, result: ClaudeStateResult): boolean {
  let clean = true;
  for (const entry of readdirSync(from)) {
    const dest = join(to, entry);
    if (kind(dest) !== "none") {
      result.warnings.push(`${sub}/${entry} left in ${from}: ${dest} already exists and is the one in use`);
      clean = false;
      continue;
    }
    move(join(from, entry), dest);
    result.migrated.push(`${sub}/${entry}`);
  }
  return clean;
}

/** Create .runtime/claude/<sub> and link ~/.claude/<sub> to it; existing session data is merged, never overwritten. */
export function persistClaudeState(root: string, home: string): ClaudeStateResult {
  const result: ClaudeStateResult = { linked: [], migrated: [], warnings: [] };
  const claudeDir = join(home, ".claude");
  mkdirSync(claudeDir, { recursive: true });
  for (const sub of CLAUDE_STATE_DIRS) {
    const target = join(root, ".runtime", "claude", sub);
    const link = join(claudeDir, sub);
    mkdirSync(target, { recursive: true });
    try {
      const state = kind(link);
      if (state === "link") {
        if (readlinkSync(link) === target) continue;
        unlinkSync(link);
      } else if (state === "dir") {
        if (!mergeInto(sub, link, target, result)) continue; // leftovers stay put, so the real directory is kept
        rmdirSync(link);
      } else if (state === "other") {
        result.warnings.push(`${link} is not a directory or a link; left in place`);
        continue;
      }
      symlinkSync(target, link);
      result.linked.push(sub);
    } catch (e) {
      result.warnings.push(`${link} could not be linked to ${target}: ${(e as Error).message}`);
    }
  }
  return result;
}
