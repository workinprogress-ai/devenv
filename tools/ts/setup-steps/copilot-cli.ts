#!/usr/bin/env node
// copilot-cli.ts — install step: the GitHub Copilot CLI (npm package @github/copilot) onto the
// active node, when no working `copilot` command is already on the PATH.
//
// Ordering contract: runs after node-globals, so `npm install -g` lands in the active node's
// global bin.
//
// Idempotent and non-destructive: a `copilot` that already answers --version is left exactly as
// it is (whatever its source or version), so a session never loses a working command. The
// install runs only when the command is absent or broken, and the step fails if the command
// still does not answer --version afterwards.

import { execFileSync } from "node:child_process";

// COPILOT_CLI_VERSION from tool-versions.bash (the setup consistency test pins this constant to
// the bash export).
const COPILOT_CLI_VERSION = "1.0.120";

function versionLine(): string | null {
  try {
    const out = execFileSync("copilot", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n")[0]?.trim() || null;
  } catch {
    return null;
  }
}

const present = versionLine();
if (present) {
  console.log(`copilot-cli: already present (${present}), left as is`);
  process.exit(0);
}

execFileSync("npm", ["install", "-g", `@github/copilot@${COPILOT_CLI_VERSION}`], {
  stdio: "inherit",
  env: { ...process.env, CI: "1" },
});

const installed = versionLine();
if (!installed) {
  console.error("copilot-cli: installed @github/copilot but `copilot --version` still fails");
  process.exit(1);
}
console.log(`copilot-cli: installed (${installed})`);
