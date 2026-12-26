#!/usr/bin/env node
// agent-config.ts - Show and change the settings for workers
// Version: 1.0.0
// Description: The one tool that writes the personal settings file for
//   orchestrated workers; a result that does not hold up is never saved.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { withAgentsLock } from "../lib/domain/agents/records.ts";
import { AGENT_CLIS, changeSettings, DEFAULT_AGENT_SETTINGS, MODEL_LEVELS, namedSettings, readAgentSettings, SETTING_NAMES, settingsPath, unsetLevels, type NamedSetting } from "../lib/domain/agents/settings.ts";
import { agentContext, AgentUsageError, parsed, refuseWorkerCaller, runAgentTool } from "../lib/domain/agents/tool-support.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-config";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} show [--json] | set NAME=VALUE... | unset NAME...

For: you, and the orchestrating session with the values you chose.

Show and change your personal settings for workers. A change affects workers that
start later; agent-model changes the model of a running one.

    show        Prints every setting with its value and whether it comes from the
                file or is the default. Changes nothing
    set         Changes one or more settings. Creates the file when it is missing
    unset       Returns settings to their default

Settings:
    limit                       Tickets that may be in work at once (default: ${DEFAULT_AGENT_SETTINGS.limit})
    cli                         CLI for new workers: ${AGENT_CLIS.join(", ")} (default: ${DEFAULT_AGENT_SETTINGS.cli})
    CLI.LEVEL.model             Model for a level of work, such as claude.complex.model.
    CLI.LEVEL.effort            Its reasoning effort, optional
                                The levels are ${MODEL_LEVELS.join(" and ")}. A level that is not set
                                means the CLI's own default. unset also takes CLI.LEVEL

A model is saved as the CLI names it. For Claude Code, use the short names, such as
sonnet or opus: they follow the newest version. This tool cannot check whether a
model exists; agent-start shows the CLI's error when it does not.

Options:
    --json                      Print the settings as JSON, with the levels not set
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 success
    1 the settings file cannot be read, or the result would not be valid; nothing is saved
    2 invalid arguments
    3 refused: the caller is a worker

Examples:
    ${TOOL_NAME} set limit=4 claude.standard.model=sonnet
    ${TOOL_NAME} set claude.complex.model=opus claude.complex.effort=high
    ${TOOL_NAME} unset claude.complex.effort
`);
  process.exit(0);
}

const shown = (s: NamedSetting): string => (s.value === "" ? "(not set)" : s.value);

await runAgentTool(() => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, name: TOOL_NAME, version: SCRIPT_VERSION, noDryRun: true, options: { json: { type: "boolean", default: false } } }));
  if (cli.common.help) showUsage();
  const [command, ...rest] = cli.positionals;
  if (command !== "show" && command !== "set" && command !== "unset") throw new AgentUsageError(command === undefined ? "say what to do: show, set or unset" : `"${command}" is not a command (show, set, unset)`);
  if (command === "show" && rest.length > 0) throw new AgentUsageError("show takes no names");
  if (command !== "show" && rest.length === 0) throw new AgentUsageError(`${command} needs at least one setting`);
  if (command !== "show" && cli.values["json"] === true) throw new AgentUsageError("--json belongs to show");
  const ctx = agentContext(import.meta.url);
  refuseWorkerCaller(ctx.agents);
  const path = settingsPath(ctx.root);

  if (command === "show") {
    const settings = namedSettings(ctx.root);
    const missing = unsetLevels(readAgentSettings(ctx.root));
    if (cli.values["json"] === true) {
      console.log(JSON.stringify({ file: path, settings, unset_levels: missing }, null, 2));
      return 0;
    }
    const width = Math.max(...settings.map((s) => s.name.length));
    const values = Math.max(...settings.map((s) => shown(s).length));
    for (const s of settings) console.log(`${s.name.padEnd(width)}  ${shown(s).padEnd(values)}  ${s.source}`);
    console.log(`\nfile: ${path}`);
    return 0;
  }

  const levels = AGENT_CLIS.flatMap((c) => MODEL_LEVELS.map((l) => `${c}.${l}`));
  const known = command === "unset" ? [...SETTING_NAMES, ...levels] : SETTING_NAMES;
  const changes = rest.map((item): [string, string | null] => {
    const [, name, value] = /^([^=]*)(?:=(.*))?$/s.exec(item)!;
    if (!known.includes(name!)) throw new AgentUsageError(`"${name}" is not a setting (${known.join(", ")})`);
    if (command === "unset") {
      if (value !== undefined) throw new AgentUsageError(`unset takes names only (got "${item}")`);
      return [name!, null];
    }
    if (value === undefined || value === "") throw new AgentUsageError(`"${item}" has no value; to return a setting to its default: ${TOOL_NAME} unset ${name}`);
    return [name!, value];
  });
  if (new Set(changes.map(([name]) => name)).size < changes.length) throw new AgentUsageError("a setting is named twice");

  return withAgentsLock(ctx.agents, () => {
    let before: NamedSetting[] | null = null;
    try {
      before = namedSettings(ctx.root);
    } catch {
      // A file that the tools refuse can be repaired here; there is no old value to show then.
    }
    changeSettings(ctx.root, changes);
    const after = namedSettings(ctx.root);
    for (const s of after) {
      if (!changes.some(([name]) => s.name === name || s.name.startsWith(`${name}.`))) continue;
      const old = before?.find((b) => b.name === s.name);
      console.log(`${s.name}: ${old === undefined ? "(could not be read)" : shown(old)} -> ${shown(s)}${s.source === "default" ? " (default)" : ""}`);
    }
    console.log(`saved in ${path}`);
    return 0;
  });
});
