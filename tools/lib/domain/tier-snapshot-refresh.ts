// tier-snapshot-refresh.ts — bring the local command guard tier snapshot in line after something it
// is built from changed: a repo was cloned or updated (its manifest may have changed) or the
// workspace itself was updated (so may the descriptor layers).
//
// Best effort by design, and importing nothing from the descriptor reader: the tools that call it
// (repo-get, repo-create, repo-update-all, git-update) also run where the workspace's packages are
// not installed yet, so they must never depend on them. The generator runs as a child process
// instead, its stderr passed through so a wait for the writer lock is visible; if it cannot run, the failure is reported and the calling tool carries on, because a
// stale snapshot is found by its digest and fixed by the generator's `--write`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const GENERATOR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "internal", "devenv-generate-descriptor-outputs.ts");
const FIX = "node tools/internal/devenv-generate-descriptor-outputs.ts --write";

/** Refresh the snapshot. DEVENV_NO_SNAPSHOT_REFRESH=1 turns it off: a tool that runs many others
 *  refreshes once at the end, and the test harness never lets a tool rewrite a shared snapshot. */
export function refreshTierSnapshot(): void {
  if (process.env["DEVENV_NO_SNAPSHOT_REFRESH"] === "1") return;
  if (!existsSync(GENERATOR)) return;
  const r = spawnSync(process.execPath, [GENERATOR, "--write", "--only", "tier-snapshot"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (r.status !== 0) {
    // The generator's own messages have already reached the terminal.
    console.error(`tier snapshot not refreshed (${r.error?.message ?? `exit ${String(r.status)}`}); run: ${FIX}`);
  } else if ((r.stdout ?? "").includes("wrote tier-snapshot")) {
    console.error("tier snapshot refreshed");
  }
}
