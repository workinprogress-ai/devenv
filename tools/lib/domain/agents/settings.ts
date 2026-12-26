// settings.ts — the user's personal settings for orchestrated workers, in
// .runtime/config/agents.json: how many tickets run at once, the default CLI,
// and for each CLI the model and effort of the two levels of work. The file is
// personal and optional; a missing file means the defaults. A file that does not
// hold up is an error that names the field, never a silent fallback: the limit
// is the user's decision alone. agent-config is the only tool that writes it.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./records.ts";

export const AGENT_CLIS = ["claude"] as const;
export type AgentCli = (typeof AGENT_CLIS)[number];

export const MODEL_LEVELS = ["standard", "complex"] as const;
export type ModelLevel = (typeof MODEL_LEVELS)[number];

export interface LevelSettings {
  model: string;
  /** Empty = no effort is passed. */
  effort: string;
}

export interface AgentSettings {
  /** Tickets that may be in work at once, across all runs. */
  limit: number;
  cli: AgentCli;
  /** A level that is not set means the CLI's own default model. */
  levels: Partial<Record<AgentCli, Partial<Record<ModelLevel, LevelSettings>>>>;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = Object.freeze({ limit: 6, cli: "claude", levels: {} });

export class AgentSettingsError extends Error {}

/** The settings file: DEVENV_AGENTS_CONFIG when set (tests, sandboxes), else the one of this checkout. */
export function settingsPath(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env["DEVENV_AGENTS_CONFIG"];
  return override !== undefined && override !== "" ? override : join(root, ".runtime", "config", "agents.json");
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isOneOf = <T extends string>(all: readonly T[], v: unknown): v is T => (all as readonly unknown[]).includes(v);

/** A name that is passed to the CLI as one argument. */
function word(value: unknown, what: string): string {
  if (typeof value !== "string" || !/^[^\s-]\S*$/.test(value)) throw new AgentSettingsError(`${what} must be one word that does not start with a dash`);
  return value;
}

function parseLevels(value: unknown, source: string): AgentSettings["levels"] {
  if (!isObject(value)) throw new AgentSettingsError(`${source}: "levels" must be an object`);
  const out: AgentSettings["levels"] = {};
  for (const [cli, levels] of Object.entries(value)) {
    if (!isOneOf(AGENT_CLIS, cli)) throw new AgentSettingsError(`${source}: "levels" has "${cli}", which is not one of ${AGENT_CLIS.join(", ")}`);
    if (!isObject(levels)) throw new AgentSettingsError(`${source}: "levels.${cli}" must be an object`);
    for (const [level, entry] of Object.entries(levels)) {
      const name = `${cli}.${level}`;
      if (!isOneOf(MODEL_LEVELS, level)) throw new AgentSettingsError(`${source}: "${name}" is not a level (${MODEL_LEVELS.join(", ")})`);
      if (!isObject(entry)) throw new AgentSettingsError(`${source}: "${name}" must be an object`);
      const unknown = Object.keys(entry).find((k) => k !== "model" && k !== "effort");
      if (unknown !== undefined) throw new AgentSettingsError(`${source}: "${name}.${unknown}" is not a known setting (model, effort)`);
      if (entry["model"] === undefined) throw new AgentSettingsError(`${source}: "${name}" needs a model`);
      (out[cli] ??= {})[level] = { model: word(entry["model"], `${source}: "${name}.model"`), effort: entry["effort"] === undefined ? "" : word(entry["effort"], `${source}: "${name}.effort"`) };
    }
  }
  return out;
}

export function parseAgentSettings(text: string, source: string): AgentSettings {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new AgentSettingsError(`${source} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isObject(raw)) throw new AgentSettingsError(`${source} must hold one JSON object`);
  if ("model" in raw || "effort" in raw) {
    const model = typeof raw["model"] === "string" && raw["model"].trim() !== "" ? raw["model"].trim() : "MODEL";
    const effort = typeof raw["effort"] === "string" && raw["effort"].trim() !== "" ? ` claude.standard.effort=${raw["effort"].trim()}` : "";
    throw new AgentSettingsError(`${source}: "model" and "effort" are now set for each level of work. This replaces them: agent-config set claude.standard.model=${model}${effort}`);
  }
  const out: AgentSettings = { ...DEFAULT_AGENT_SETTINGS };
  for (const [key, value] of Object.entries(raw)) {
    if (key === "limit") {
      if (!Number.isInteger(value) || (value as number) < 1) throw new AgentSettingsError(`${source}: "limit" must be a whole number of 1 or more`);
      out.limit = value as number;
    } else if (key === "cli") {
      if (!isOneOf(AGENT_CLIS, value)) throw new AgentSettingsError(`${source}: "cli" must be one of ${AGENT_CLIS.join(", ")}`);
      out.cli = value;
    } else if (key === "levels") {
      out.levels = parseLevels(value, source);
    } else {
      throw new AgentSettingsError(`${source}: "${key}" is not a known setting (limit, cli, levels)`);
    }
  }
  return out;
}

export function readAgentSettings(root: string): AgentSettings {
  const path = settingsPath(root);
  if (!existsSync(path)) return { ...DEFAULT_AGENT_SETTINGS };
  return parseAgentSettings(readFileSync(path, "utf8"), path);
}

// ---------------------------------------------------------------------------
// Settings by name, for agent-config
// ---------------------------------------------------------------------------

/** Every setting by the name agent-config uses, such as claude.standard.model. */
export const SETTING_NAMES: readonly string[] = ["limit", "cli", ...AGENT_CLIS.flatMap((c) => MODEL_LEVELS.flatMap((l) => [`${c}.${l}.model`, `${c}.${l}.effort`]))];

export interface NamedSetting {
  name: string;
  /** Empty when nothing is set and the CLI's own default applies. */
  value: string;
  source: "file" | "default";
}

export function namedSettings(root: string): NamedSetting[] {
  const settings = readAgentSettings(root);
  const path = settingsPath(root);
  const raw: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  return SETTING_NAMES.map((name) => {
    if (name === "limit" || name === "cli") return { name, value: String(settings[name]), source: isObject(raw) && name in raw ? "file" : "default" };
    const [cli, level, field] = name.split(".") as [AgentCli, ModelLevel, keyof LevelSettings];
    const value = settings.levels[cli]?.[level]?.[field] ?? "";
    return { name, value, source: value === "" ? "default" : "file" };
  });
}

/** The levels without a model, as <cli>.<level>. */
export const unsetLevels = (settings: AgentSettings): string[] => AGENT_CLIS.flatMap((c) => MODEL_LEVELS.filter((l) => settings.levels[c]?.[l] === undefined).map((l) => `${c}.${l}`));

/**
 * Set (value) or remove (null) settings in the file, in one step. The whole
 * result is checked with the parser that the tools read it with, and an invalid
 * one is not saved. Changing a level also drops the "model" and "effort" of an
 * old file, which the levels replace.
 */
export function changeSettings(root: string, changes: [name: string, value: string | null][]): void {
  const path = settingsPath(root);
  let raw: unknown = {};
  if (existsSync(path)) {
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      throw new AgentSettingsError(`${path} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!isObject(raw)) throw new AgentSettingsError(`${path} must hold one JSON object`);
  }
  const doc = raw as Record<string, unknown>;
  const child = (o: Record<string, unknown>, key: string): Record<string, unknown> => {
    if (o[key] === undefined) o[key] = {};
    if (!isObject(o[key])) throw new AgentSettingsError(`${path}: "${key}" must be an object`);
    return o[key];
  };
  const put = (o: Record<string, unknown>, key: string, value: unknown): void => {
    if (value === null) delete o[key];
    else o[key] = value;
  };
  for (const [name, value] of changes) {
    if (name === "limit") put(doc, name, value === null ? null : /^\d+$/.test(value) ? Number(value) : value);
    else if (name === "cli") put(doc, name, value);
    else {
      const [cli, level, field] = name.split(".") as [string, string, string?];
      const levels = child(doc, "levels");
      const ofCli = child(levels, cli);
      if (field === undefined) delete ofCli[level];
      else {
        const entry = child(ofCli, level);
        put(entry, field, value);
        if (Object.keys(entry).length === 0) delete ofCli[level];
      }
      if (Object.keys(ofCli).length === 0) delete levels[cli];
      if (Object.keys(levels).length === 0) delete doc["levels"];
      delete doc["model"];
      delete doc["effort"];
    }
  }
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  parseAgentSettings(text, "not saved");
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, text);
}
