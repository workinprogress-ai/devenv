// harness/global-snapshot.ts — vitest global setup: generate the command guard's tier
// snapshot into a temp directory and point DEVENV_TIER_SNAPSHOT at it for the whole run.
// The snapshot is a local, gitignored output, so a clean checkout (CI, a fresh clone) has
// none; the guard suites read this one instead of depending on whatever the developer's
// own bootstrap left behind. It is built over an empty repos root, so it holds the descriptor
// layers only: no suite's snapshot depends on which repos the developer has cloned.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tierSnapshotText } from "../../../lib/domain/tier-snapshot.ts";

let dir: string | undefined;

export function setup(): void {
  dir = mkdtempSync(join(tmpdir(), "devenv-tier-snapshot-"));
  const file = join(dir, "tiers.json");
  const noRepos = join(dir, "repos");
  mkdirSync(noRepos);
  writeFileSync(file, tierSnapshotText(noRepos));
  process.env["DEVENV_TIER_SNAPSHOT"] = file;
}

export function teardown(): void {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
}
