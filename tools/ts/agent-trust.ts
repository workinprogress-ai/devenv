#!/usr/bin/env node
// agent-trust.ts - Trust the repos of a run in one step
// Version: 1.0.0
// Description: Lists the repo folders that the worker CLI does not trust yet,
//   and records the user's trust for them after one question.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { bashQuote } from "../lib/core/shell-quote.ts";
import { adapterFor } from "../lib/domain/agents/adapter.ts";
import { canonicalRepo } from "../lib/domain/agents/records.ts";
import { readAgentSettings } from "../lib/domain/agents/settings.ts";
import { agentContext, AgentRefusal, AgentUsageError, askUser, EXIT_REFUSED, parsed, refuseAgentCaller, runAgentTool } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-trust";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} [check] DIR...

For: you, in a terminal. An agent may only run ${TOOL_NAME} check.

Trust repo folders, so that the coding CLI starts workers in them. A CLI runs
code from a repo it works in, such as hooks and settings, so each folder needs
the user's trust once. A rebuild of the container can clear it.

    ${TOOL_NAME} check DIR...     Lists the folders that are not trusted yet, and the
                              command that trusts them. Changes nothing
    ${TOOL_NAME} DIR...           Shows the same folders, asks once, and records the
                              trust in the CLI's own settings. It needs a terminal,
                              and only the user runs it

Trust only repos whose content you know. A folder that is really called "check"
is given as ./check.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 all folders are trusted
    1 the CLI's settings could not be read or written
    2 invalid arguments
    3 check: a folder is not trusted; otherwise: refused, or not confirmed

Examples:
    ${TOOL_NAME} check repos/app repos/web
    ${TOOL_NAME} repos/app repos/web
`);
  process.exit(0);
}

await runAgentTool(() => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, name: TOOL_NAME, version: SCRIPT_VERSION, noDryRun: true, options: {} }));
  if (cli.common.help) showUsage();
  const check = cli.positionals[0] === "check";
  const dirs = cli.positionals.slice(check ? 1 : 0);
  if (dirs.length === 0) throw new AgentUsageError("name at least one repo folder");
  const repos = new Set<string>();
  for (const dir of dirs) {
    const path = resolve(dir);
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new AgentUsageError(`${dir} is not a folder`);
    repos.add(canonicalRepo(path));
  }
  const ctx = agentContext(import.meta.url);
  if (!check) refuseAgentCaller(ctx.agents, "whether a repo is trusted is the user's decision");
  const adapter = adapterFor(readAgentSettings(ctx.root).cli);
  const untrusted = adapter.untrusted([...repos]);
  if (untrusted.length === 0) {
    console.log(repos.size === 1 ? "the folder is trusted" : `all ${repos.size} folders are trusted`);
    return 0;
  }
  console.log(`not trusted by ${adapter.cli} yet:`);
  for (const repo of untrusted) console.log(`  ${repo}`);
  if (check) {
    console.log(`The user trusts them in a terminal with:\n  ${TOOL_NAME} ${untrusted.map(bashQuote).join(" ")}`);
    return EXIT_REFUSED;
  }
  const answer = askUser(`Trust ${untrusted.length === 1 ? "this folder" : `these ${untrusted.length} folders`}? ${adapter.cli} may then run code from ${untrusted.length === 1 ? "it" : "them"}. [y/N] `);
  if (!/^y(es)?$/i.test(answer)) throw new AgentRefusal("nothing was changed");
  adapter.trust(untrusted);
  const left = adapter.untrusted(untrusted);
  if (left.length > 0) throw new Error(`the trust did not stay recorded for ${left.join(", ")}; open \`${adapter.cli}\` once in each of them and accept the trust question instead`);
  console.log(untrusted.length === 1 ? "trusted" : `trusted ${untrusted.length} folders`);
  return 0;
});
