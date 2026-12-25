#!/usr/bin/env node
// devenv-guard-lock — the user locks and unlocks the toolbox's read-only trees, and the updaters run a
// command with them open. Needs a terminal and a typed word to unlock; the guard refuses every agent call to it.
// The logic is in lib/domain/guard-lock-ctl.ts.
import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { fileURLToPath } from "node:url";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { selfRoot } from "../lib/core/self-root.ts";
import { realLockIo, realSetFs } from "../lib/domain/guard-lock.ts";
import { resolveToolboxLockRoot } from "../lib/domain/guard-lock-set.ts";
import { USAGE, realTerminal, runGuardLock } from "../lib/domain/guard-lock-ctl.ts";

assertNodeFloor();

let sub: string | undefined;
let positionals: string[] = [];
let force = false;
let repo: string | undefined;
try {
  const cli = toolCli({
    name: "devenv-guard-lock",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      force: { type: "boolean" },
      repo: { type: "string" },
    },
  });
  if (cli.common.help) {
    console.log(`${USAGE}\n\nOptions:\n${usageCommonFlags({ noDryRun: true, noDevenv: true })}`);
    process.exit(0);
  }
  const v = cli.values as Record<string, unknown>;
  force = v["force"] === true;
  repo = typeof v["repo"] === "string" ? v["repo"] : undefined;
  [sub, ...positionals] = cli.positionals;
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

const child = { current: null as ReturnType<typeof spawn> | null };
// SIGHUP too: Node resets it to the default action at start, so nohup does not keep a closing terminal from ending this
// process, which would leave the set open and the writer lock held.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const) {
  process.on(signal, () => {
    if (child.current !== null) child.current.kill(signal);
    // Still waiting for the writer lock: there is nothing to forward to.
    else process.exit(128 + osConstants.signals[signal]);
  });
}

process.exit(
  await runGuardLock(
    sub,
    positionals,
    { force, repo },
    {
      ...realTerminal(),
      out: (t) => process.stdout.write(t),
      err: (t) => process.stderr.write(t),
      root: resolveToolboxLockRoot(process.env, selfRoot(fileURLToPath(import.meta.url)), realSetFs),
      lockIo: realLockIo(),
      run: (command, args) =>
        new Promise<number>((resolve) => {
          const c = spawn(command, [...args], { stdio: "inherit" });
          child.current = c;
          c.on("error", (e) => {
            console.error(`devenv-guard-lock: cannot run ${command}: ${e.message}`);
            resolve(127);
          });
          c.on("exit", (code, signal) => resolve(code ?? 128 + (signal === null ? 0 : osConstants.signals[signal])));
        }),
    },
  ),
);
