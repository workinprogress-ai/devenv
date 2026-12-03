// sanctioned-commit.ts — the marker a sanctioned commit wrapper puts in its own environment so the
// AI-host commit gate (tools/git-hooks/ai-host-gate.sh) lets its git calls through. The gate refuses
// a commit made inside an AI-host session unless this variable is `1`; a wrapper that runs git hooks
// calls markSanctionedCommit() once at startup, and every git child it spawns inherits the marker.
//
// Accident prevention, not a boundary: the marker is an environment variable, so anything able to
// set it could set it. What it separates is a commit made on purpose through a reviewed wrapper from
// one made by a script or tool the command guard could not see.

export const SANCTIONED_COMMIT_ENV = "DEVENV_SANCTIONED_COMMIT";

/** Mark this process, and every child it starts, as a sanctioned commit wrapper. */
export function markSanctionedCommit(env: NodeJS.ProcessEnv = process.env): void {
  env[SANCTIONED_COMMIT_ENV] = "1";
}
