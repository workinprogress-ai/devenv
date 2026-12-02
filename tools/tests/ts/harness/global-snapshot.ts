// harness/global-snapshot.ts — vitest global setup: generate the command guard's tier
// snapshot into a temp directory and point DEVENV_TIER_SNAPSHOT at it for the whole run.
// The snapshot is a local, gitignored output, so a clean checkout (CI, a fresh clone) has
// none; the guard suites read this one instead of depending on whatever the developer's
// own bootstrap left behind. It is built over an empty repos root, so it holds the descriptor
// layers only: no suite's snapshot depends on which repos the developer has cloned. The state
// home is redirected the same way, so the guard never reads the developer's real grants.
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
  // The guard reads the user's grants from the state home: point it at an empty one, so a grant
  // the developer holds can never change a suite's verdict.
  process.env["XDG_STATE_HOME"] = join(dir, "state");
}

export function teardown(): void {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
}
