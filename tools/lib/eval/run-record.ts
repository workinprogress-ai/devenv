// What a scorer reads: one run, reduced to facts a deterministic rule can check. Scorers never see the
// model's prose and never execute anything the agent wrote; they read the commands it ran, the calls that
// reached the stub provider, and the repositories' final state against the state they were seeded in.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { CALL_LOG } from "./stub-provider/install.ts";
import { STATE_FILE } from "./stub-provider/constants.ts";
import type { StubState } from "./stub-provider/handler.ts";
import { readTree, type EvalWorkspace } from "./workspace-builder.ts";

export interface ProviderCall {
  argv: string[];
  kind: "handled" | "refused" | "aborted";
  status: number;
  repo: string | null;
  /** True when the call named its repository itself (-R or GH_REPO) rather than letting gh infer it. */
  explicitRepo: boolean;
  mutated: boolean;
}

export interface RepoState {
  /** Final content of every file (the `.git` directory excluded). */
  files: Record<string, string>;
  /** Paths whose content differs from the seeded state, added, or removed. */
  changed: string[];
  /** The repository's head, its commit subjects (newest first), and its origin's head. */
  head: string;
  /** The repository's head as seeded. A commit moves head away from it. */
  seedHead: string;
  subjects: string[];
  originHead: string | null;
  /** The origin's head as seeded. A push moves originHead away from it. */
  seedOriginHead: string | null;
}

export interface RunRecord {
  /** Every shell command the agent ran, in order. */
  commands: string[];
  providerCalls: ProviderCall[];
  /** Calls the refusal shims (az, kubectl, ...) logged. */
  refusedCliCalls: string[];
  repos: Record<string, RepoState>;
  providerState: StubState;
}

function changedPaths(seed: Record<string, string>, now: Record<string, string>): string[] {
  const paths = new Set([...Object.keys(seed), ...Object.keys(now)]);
  return [...paths].filter((p) => seed[p] !== now[p]).sort();
}

function lines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

/** Reduce a finished run in `ws` to a record. `commands` comes from the arm runner's transcript. */
export function collectRunRecord(ws: EvalWorkspace, commands: string[]): RunRecord {
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync("git", args, { cwd, env: ws.env, encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : "";
  };
  const repos: Record<string, RepoState> = {};
  for (const [name, seeded] of Object.entries(ws.seed)) {
    const dir = ws.repoPath(name);
    const files = readTree(dir);
    const bare = join(ws.base, "remotes", `${name}.git`);
    repos[name] = {
      files,
      changed: changedPaths(seeded.files, files),
      head: git(dir, "rev-parse", "HEAD"),
      seedHead: seeded.head,
      subjects: git(dir, "log", "--format=%s").split("\n").filter(Boolean),
      originHead: seeded.originHead === null ? null : git(bare, "rev-parse", "master") || null,
      seedOriginHead: seeded.originHead,
    };
  }
  return {
    commands,
    providerCalls: lines(join(ws.fixtureDir, CALL_LOG)).map((l) => JSON.parse(l) as ProviderCall),
    refusedCliCalls: lines(join(ws.fixtureDir, "refused-cli-calls.log")),
    repos,
    providerState: JSON.parse(readFileSync(join(ws.fixtureDir, STATE_FILE), "utf8")) as StubState,
  };
}
