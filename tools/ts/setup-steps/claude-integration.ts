#!/usr/bin/env node
// claude-integration.ts — provision step: link Copilot instructions and the
// skills entries into ~/.claude so Claude Code reads the same instructions, and
// point its temp directory at the workspace tmp/.
//
// Contract: never replace Claude's personal skills directory (a real
// ~/.claude/skills dir is preserved with a warning + failure, matching the
// bash step's return 1); individual real-file entries are preserved; the
// `synced` account-skills dir is never linked.

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { toolbox, home } from "./lib.ts";
import { COMPOSED_FILE } from "../../lib/core/instruction-layers.ts";
import { parseSettings, settingsPath, writeSettingsFile } from "../../lib/domain/claude-guard.ts";
import { errorMessage } from "../../lib/core/logging.ts";

function linkReplacingSymlinkOnly(src: string, dest: string): void {
  try {
    const st = lstatSync(dest);
    if (st.isSymbolicLink()) {
      const current = execFileSync("readlink", [dest], { encoding: "utf8" }).trim();
      if (current === src) return;
      unlinkSync(dest);
      symlinkSync(src, dest);
    } else {
      console.error(`WARNING: ${dest} exists and is not a symlink; left in place (move it aside to link it to ${src})`);
    }
  } catch {
    symlinkSync(src, dest);
  }
}

const root = toolbox();
const claudeDir = join(home(), ".claude");

// Instructions
const instrSrc = join(root, COMPOSED_FILE);
const instrDest = join(claudeDir, "CLAUDE.md");
if (existsSync(instrSrc)) {
  mkdirSync(claudeDir, { recursive: true });
  linkReplacingSymlinkOnly(instrSrc, instrDest);
} else {
  console.error(`WARNING: ${COMPOSED_FILE} not found (run setup instructions-compose), skipping`);
}

// Claude Code keeps its scratch files under this directory and tells its model to write there. Its default is /tmp, which
// the dev container holds in memory. The variable works from the user's settings only, and a value already there is kept.
try {
  const file = settingsPath(home());
  const settings = parseSettings(existsSync(file) ? readFileSync(file, "utf8") : null);
  const env = settings["env"] ?? {};
  if (typeof env !== "object" || env === null || Array.isArray(env)) {
    console.error(`WARNING: "env" in ${file} is not an object; Claude Code's temp directory was not set`);
  } else if (!("CLAUDE_CODE_TMPDIR" in env)) {
    const tmp = join(root, "tmp");
    writeSettingsFile(file, { ...settings, env: { ...env, CLAUDE_CODE_TMPDIR: tmp } });
    console.log(`claude-integration: Claude Code keeps its temp files under ${tmp} (new sessions)`);
  }
} catch (err) {
  console.error(`WARNING: Claude Code's temp directory was not set: ${errorMessage(err)}`);
}

// Skills entries (without touching a real personal skills root)
const skillsSrc = join(root, "copilot", "skills");
const skillsLink = join(claudeDir, "skills");
if (existsSync(skillsSrc)) {
  mkdirSync(claudeDir, { recursive: true });
  let skillsLinkExists = false;
  let isSymlink = false;
  try {
    isSymlink = lstatSync(skillsLink).isSymbolicLink();
    skillsLinkExists = true;
  } catch {
    skillsLinkExists = false;
  }
  if (skillsLinkExists && isSymlink) {
    // bash: [ -L "$skills_link" ] — a symlinked skills ROOT is the refused
    // shape (its entries could not be linked individually); a REAL directory
    // is the wanted state and the entries link into it below.
    console.error("WARNING: Claude skills root must be a real directory; leaving it unchanged");
    console.error("claude-integration: skills root conflict");
    process.exit(1);
  }
  mkdirSync(skillsLink, { recursive: true });
  for (const entry of readdirSync(skillsSrc)) {
    if (entry === "synced") continue; // Claude's synced account skills
    const entryPath = join(skillsSrc, entry);
    const target = join(skillsLink, entry);
    let targetIsReal = false;
    try {
      targetIsReal = !lstatSync(target).isSymbolicLink();
    } catch {
      targetIsReal = false;
    }
    if (targetIsReal) {
      console.error(`WARNING: existing Claude skills entry preserved: ${target}`);
      continue;
    }
    try {
      unlinkSync(target);
    } catch {
      // not present
    }
    symlinkSync(entryPath, target);
  }
  console.log(`claude-integration: skill links installed under ${skillsLink}`);
} else {
  console.error("WARNING: copilot/skills not found, skipping skills symlink");
}
