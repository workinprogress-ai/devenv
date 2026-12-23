// endpoints.ts — the two endpoint lists of a synced services config, and the
// client.rest.json the debug tools build from them.
//
// `debug/client.rest.json`, as committed, is the port list: every service at
// http://localhost:<port>/. `local/client.rest.json` holds every service's
// address on the cluster. Services read the debug file (ENV_NAME=debug), so a
// redirect rewrites it: named services keep their localhost address, the rest
// take the cluster one. The committed content is kept beside it as `.orig`.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../../core/logging.ts";

/** A list is missing, unreadable or breaks the config repo's contract. */
export class EndpointsError extends Error {
  readonly missing: boolean;
  constructor(message: string, missing = false) {
    super(message);
    this.missing = missing;
  }
}

export interface ServiceEndpoints {
  /** The service's key, in the port list's order and casing. */
  key: string;
  /** Its committed localhost address and port. */
  debugUrl: string;
  port: number;
  /** Its address on the cluster. */
  clusterUrl: string;
}

export function debugListFile(configFolder: string): string {
  return join(configFolder, "debug", "client.rest.json");
}

function readDocument(file: string): Record<string, unknown> & { Endpoints: Record<string, string> } {
  if (!existsSync(file)) throw new EndpointsError(`No ${file} — the services config has no endpoint list there.`, true);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new EndpointsError(`${file} is unparseable: ${errorMessage(err)}`);
  }
  const endpoints = (parsed as { Endpoints?: unknown } | null)?.Endpoints;
  if (typeof endpoints !== "object" || endpoints === null || Array.isArray(endpoints)) {
    throw new EndpointsError(`${file} has no Endpoints object.`);
  }
  for (const [key, url] of Object.entries(endpoints)) {
    if (typeof url !== "string") throw new EndpointsError(`${file}: the address of '${key}' is not a string.`);
  }
  return parsed as Record<string, unknown> & { Endpoints: Record<string, string> };
}

/** The Endpoints object of one client.rest.json. */
export function readEndpoints(file: string): Record<string, string> {
  return readDocument(file).Endpoints;
}

function localhostPort(file: string, key: string, url: string): number {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  const local = parsed?.hostname === "localhost" || parsed?.hostname === "127.0.0.1";
  if (!local || parsed.port === "" || parsed.port === "0") {
    throw new EndpointsError(`${file}: the debug address of '${key}' must be http://localhost:<port>/, got '${url}'.`);
  }
  return Number(parsed.port);
}

/** Every service with its two addresses; refuses lists that do not match. */
export function loadServiceEndpoints(configFolder: string): ServiceEndpoints[] {
  const debugFile = debugListFile(configFolder);
  const portList = existsSync(`${debugFile}.orig`) ? `${debugFile}.orig` : debugFile;
  const localFile = join(configFolder, "local", "client.rest.json");
  const debug = readDocument(portList).Endpoints;
  const cluster = readDocument(localFile).Endpoints;
  const only = (a: Record<string, string>, b: Record<string, string>): string[] =>
    Object.keys(a).filter((key) => !Object.hasOwn(b, key));
  const unmatched = [...only(debug, cluster), ...only(cluster, debug)];
  if (unmatched.length > 0) {
    throw new EndpointsError(
      `${portList} and ${localFile} list different services (only in one of them: ${unmatched.join(", ")}).`,
    );
  }
  const services = Object.entries(debug).map(([key, debugUrl]) => ({
    key,
    debugUrl,
    port: localhostPort(portList, key, debugUrl),
    clusterUrl: cluster[key] as string,
  }));
  for (const service of services) {
    const other = services.find((s) => s.port === service.port);
    if (other !== undefined && other !== service) {
      throw new EndpointsError(`${portList}: '${other.key}' and '${service.key}' are both on port ${service.port}.`);
    }
  }
  return services;
}

/**
 * Rewrite the debug file so the `redirected` services point at localhost and
 * every other one at the cluster. Returns whether the file changed.
 */
export function writeRedirects(configFolder: string, redirected: readonly string[]): boolean {
  const services = loadServiceEndpoints(configFolder);
  const file = debugListFile(configFolder);
  if (!existsSync(`${file}.orig`)) copyFileSync(file, `${file}.orig`);
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  // A missing or broken active file is rebuilt from the port list.
  let document: Record<string, unknown>;
  try {
    document = readDocument(file);
  } catch (err) {
    if (!(err instanceof EndpointsError)) throw err;
    document = readDocument(`${file}.orig`);
  }
  const endpoints = Object.fromEntries(
    services.map((s) => [s.key, redirected.includes(s.key) ? s.debugUrl : s.clusterUrl]),
  );
  // Sibling top-level keys ride along; only the Endpoints object is rewritten.
  const after = `${JSON.stringify({ ...document, Endpoints: endpoints }, null, 2)}\n`;
  writeFileSync(file, after);
  return before !== after;
}
