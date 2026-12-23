// harness/temp-root.ts — vitest global setup: one temp root per run, on disk, removed when the run ends.
//
// Suites and the tools they spawn create hundreds of temp directories, and a worker that ends does not run the exit
// handlers that would remove them. TMPDIR points all of them at one directory under /var/tmp (not /tmp, which is held
// in memory in the dev container), so the end of the run removes everything at once. Each run has its own root, so two
// runs never remove each other's files. The path is short because a socket's path is limited to about 100 characters.
//
// A test that builds a child environment without TMPDIR still writes to /tmp. The teardown finds those by comparing
// /tmp with its state at the start, and fails the run.
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { diskTempBase, removeTree } from "../../../lib/core/temp-dir.ts";

const SHARED_TMP = "/tmp";

/** Prefixes the tools use; the names a run leaves in its own root are added to them. */
const TOOL_PREFIXES = ["devenv-", "repo-commit-", "gh-", "fork-"];

/** A temp name without its random part: "kubeguard-Ab3dE9" is "kubeguard-". */
export function stemOf(name: string): string | null {
  const m = /^(.*[-._])[A-Za-z0-9]{6,}$/.exec(name);
  // mktemp's own default, "tmp.", says nothing about who made it.
  return m?.[1] === undefined || m[1] === "tmp." ? null : m[1];
}

/** The entries that appeared in the shared /tmp during the run and carry one of the suite's own prefixes. */
export function strayEntries(before: readonly string[], after: readonly string[], runNames: readonly string[]): string[] {
  const known = new Set(before);
  const stems = new Set([...TOOL_PREFIXES, ...runNames.map(stemOf).filter((s) => s !== null)]);
  return after.filter((name) => !known.has(name) && [...stems].some((stem) => name.startsWith(stem)));
}

const list = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

let root: string | undefined;
let before: string[] = [];

export function setup(): void {
  before = list(SHARED_TMP);
  // The caller's TMPDIR is not used: it can lie inside a git repository, which fixtures would then discover.
  root = mkdtempSync(join(diskTempBase({}), "dvt-"));
  process.env["TMPDIR"] = root;
}

export function teardown(): void {
  if (root === undefined) return;
  const stray = strayEntries(before, list(SHARED_TMP), list(root));
  removeTree(root);
  if (stray.length > 0) {
    throw new Error(
      `the run left ${stray.length} temp entries in ${SHARED_TMP}: ${stray.slice(0, 10).join(", ")}. ` +
        "Either a test started a tool without TMPDIR in its environment, or something else in this container created them meanwhile (another checkout's suite, a tool run by hand); rerun once that finishes.",
    );
  }
}
