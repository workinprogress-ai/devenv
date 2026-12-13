// config-templates.ts — the debug family's repo-name template resolution.
//
// The debug-* tools derive per-app repo names from devenv.config's [debug]
// section (fork customization, never hardcoded in tools): {app} is the
// placeholder. An absent section or key falls back to the literals below,
// so a bare fork works unchanged.
//
// Resolution inputs: DEVENV_ROOT (set by every devenv shell) or the
// self-root locates devenv.config; the app name is the runtime input.
// No globbing anywhere — the app is always known, so the answer is a
// single derived name, never a search.
import { configGet } from "../../core/config.ts";
import { selfRoot } from "../../core/self-root.ts";
import { join } from "node:path";

/** The fallback literals — today's org practice, fork-overridable. */
export const DEFAULT_GITOPS_REPO_TEMPLATE = "gitops.{app}";
export const DEFAULT_CONFIG_REPO_TEMPLATE = "config.{app}.services";

/** The master-list filename inside the gitops repo (the tool's contract,
 * fixed — the repo NAME is org practice, the FILE is not). */
export const DEBUG_PORTS_FILENAME = "debug-ports.yaml";

/** Read a template key with the documented fallback: absent OR empty
 * (present-but-blank) both yield the default — configGet returns "" for a
 * present-but-empty key, which the `??` alone would not catch. */
function templateOr(file: string, key: string, fallback: string): string {
  const value = configGet(file, "debug", key) ?? "";
  return value.trim() === "" ? fallback : value;
}

function devenvConfigFile(): string {
  return join(process.env["DEVENV_ROOT"] ?? selfRoot(import.meta.url), "devenv.config");
}

/** The configured config-repo template (raw, `{app}` intact) — callers
 * that derive the app from a synced repository name match against this. */
export function configRepoTemplate(): string {
  return templateOr(devenvConfigFile(), "config_repo_template", DEFAULT_CONFIG_REPO_TEMPLATE);
}

/** The configured gitops-repo template (raw, `{app}` intact). */
export function gitopsRepoTemplate(): string {
  return templateOr(devenvConfigFile(), "gitops_repo_template", DEFAULT_GITOPS_REPO_TEMPLATE);
}

function substitute(template: string, app: string): string {
  if (!/^[a-z0-9-]+$/.test(app)) {
    throw new Error(`invalid app name '${app}' (lowercase letters, digits, dashes only)`);
  }
  const repo = template.replaceAll("{app}", app);
  if (repo.includes("{")) {
    throw new Error(`template '${template}' carries an unknown placeholder after substitution`);
  }
  return repo;
}

/** The gitops repo name for an app (e.g. reqord → gitops.reqord by
 * default; a fork's [debug] gitops_repo_template governs). */
export function gitopsRepoFor(app: string): string {
  return substitute(gitopsRepoTemplate(), app);
}

/** The per-app services config repo name (the sync tool's clone target). */
export function configRepoFor(app: string): string {
  return substitute(configRepoTemplate(), app);
}

/** The master-list filename, for callers joining the full path. */
export function debugPortsFilename(): string {
  return DEBUG_PORTS_FILENAME;
}
