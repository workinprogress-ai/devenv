#!/usr/bin/env node
// devenv-guard-ctl — the user turns the command guard on or off for this machine. Needs a terminal and
// a typed word to disable; the guard refuses every agent call to it. The logic is in lib/domain/guard-ctl.ts.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { managedSettingsPath, optOutPath, settingsPath } from "../lib/domain/claude-guard.ts";
import { copilotHome, hookFilePath } from "../lib/domain/copilot-guard.ts";
import { USAGE, realTerminal, runGuardCtl } from "../lib/domain/guard-ctl.ts";

assertNodeFloor();

const home = process.env["HOME"] ?? "";
const here = dirname(fileURLToPath(import.meta.url));

let flags: string[];
let positionals: readonly string[];
try {
  const cli = toolCli({
    name: "devenv-guard-ctl",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      enable: { type: "boolean" },
      disable: { type: "boolean" },
      status: { type: "boolean" },
    },
  });
  if (cli.common.help) {
    console.log(`${USAGE}\n\nOptions:\n${usageCommonFlags({ noDryRun: true, noDevenv: true })}`);
    process.exit(0);
  }
  const v = cli.values as Record<string, unknown>;
  flags = ["enable", "disable", "status"].filter((k) => v[k] === true).map((k) => `--${k}`);
  positionals = cli.positionals;
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

const STEPS = ["claude-guard", "copilot-guard"];

process.exit(
  runGuardCtl(flags, positionals, {
    ...realTerminal(),
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    optOutFile: optOutPath(process.env, home),
    legacyFile: join(dirname(optOutPath(process.env, home)), "guard-enabled"),
    exists: (p) => existsSync(p),
    create: (p) => {
      mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
      writeFileSync(p, "", { mode: 0o600 });
    },
    remove: (p) => rmSync(p, { force: true }),
    read: (p) => (existsSync(p) ? readFileSync(p, "utf8") : null),
    claudeSettings: settingsPath(home),
    managedSettings: managedSettingsPath(process.env),
    copilotHook: hookFilePath(copilotHome(process.env, home)),
    runSteps: () =>
      STEPS.filter((s) => spawnSync(process.execPath, [join(here, "setup-steps", `${s}.ts`)], { stdio: "inherit" }).status !== 0),
  }),
);
