// mongo-uri-config.ts — keep a MongoDB connection string off the command line.
//
// A URI passed as `--uri=...` is visible to every local user in `ps`. The
// MongoDB database tools read the same value from a `--config` YAML file, so
// the URI is written to a private (0600) temp file for the duration of one run.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scopedTempDir } from "./temp-dir.ts";

/** Writes `uri` to a private config file and returns its path plus a cleanup function. */
export function writeMongoUriConfig(uri: string): { path: string; cleanup: () => void } {
  // A credential: kept in the memory-backed temp directory, and removed on an interrupt too.
  const temp = scopedTempDir("mongo-uri-", tmpdir(), { signals: true });
  const path = join(temp.path, "config.yaml");
  // A JSON string is a valid YAML double-quoted scalar, so any URI is escaped safely.
  writeFileSync(path, `uri: ${JSON.stringify(uri)}\n`, { mode: 0o600 });
  return { path, cleanup: temp.cleanup };
}
