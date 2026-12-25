// settings.ts — the user's personal settings for orchestrated workers, in
// .runtime/config/agents.json: how many tickets run at once, and the default
// CLI, model and reasoning effort. The file is personal and optional; a missing
// file means the defaults. A file that does not hold up is an error that names
// the field, never a silent fallback: the limit is the user's decision alone.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const AGENT_CLIS = ["claude"] as const;
export type AgentCli = (typeof AGENT_CLIS)[number];

export interface AgentSettings {
  /** Tickets that may be in work at once, across all runs. */
  limit: number;
  cli: AgentCli;
  /** Empty = the CLI's own default. */
  model: string;
  /** Empty = no effort is passed. */
  effort: string;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = Object.freeze({ limit: 6, cli: "claude", model: "", effort: "" });

export class AgentSettingsError extends Error {}

export const settingsPath = (root: string): string => join(root, ".runtime", "config", "agents.json");

export function parseAgentSettings(text: string, source: string): AgentSettings {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new AgentSettingsError(`${source} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new AgentSettingsError(`${source} must hold one JSON object`);
  const o = raw as Record<string, unknown>;
  const out: AgentSettings = { ...DEFAULT_AGENT_SETTINGS };
  for (const [key, value] of Object.entries(o)) {
    if (key === "limit") {
      if (!Number.isInteger(value) || (value as number) < 1) throw new AgentSettingsError(`${source}: "limit" must be a whole number of 1 or more`);
      out.limit = value as number;
    } else if (key === "cli") {
      if (typeof value !== "string" || !(AGENT_CLIS as readonly string[]).includes(value)) {
        throw new AgentSettingsError(`${source}: "cli" must be one of ${AGENT_CLIS.join(", ")}`);
      }
      out.cli = value as AgentCli;
    } else if (key === "model" || key === "effort") {
      if (typeof value !== "string") throw new AgentSettingsError(`${source}: "${key}" must be text`);
      out[key] = value.trim();
    } else {
      throw new AgentSettingsError(`${source}: "${key}" is not a known setting (limit, cli, model, effort)`);
    }
  }
  return out;
}

export function readAgentSettings(root: string): AgentSettings {
  const path = settingsPath(root);
  if (!existsSync(path)) return { ...DEFAULT_AGENT_SETTINGS };
  return parseAgentSettings(readFileSync(path, "utf8"), path);
}
