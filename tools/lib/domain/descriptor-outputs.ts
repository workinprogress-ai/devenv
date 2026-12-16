// descriptor-outputs.ts — the files generated from the caution-vocabulary
// descriptor layers, as one registry. Each output names its file, renders the
// file's full text, and says what counts as drift; one generator
// (tools/internal/devenv-generate-descriptor-outputs.ts) checks and writes all
// of them from the same source of truth, so a new generated file is a new
// registry entry, not a new tool. An output is written only when it drifted —
// a file whose content is already acceptable is never touched, because
// rewriting a watched file (devcontainer.json) prompts a container rebuild
// even when the bytes are identical.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CURATED_AT_CARRIER,
  currentAutoApproveKeys,
  expectedCarrierKeys,
  generatedAutoApprove,
  renderAutoApproveBlock,
} from "./autoapprove.ts";
import { generatedTierSnapshot, tierSnapshotText } from "./tier-snapshot.ts";
import { realSetFs, writeToolboxSync } from "./guard-lock.ts";
import { ROOT_LOCKED_DIRS, resolveToolboxLockRoot } from "./guard-lock-set.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export interface DescriptorOutput {
  id: string;
  /** Repo-relative path, for messages. */
  relPath: string;
  /** Absolute path; environment overrides are read at call time. */
  path(): string;
  /** The file's full text as it should be, given its current text (null when
   *  absent). Throws when it cannot be produced. */
  render(current: string | null): string;
  /** Drift lines for --check; empty when the file is acceptable as it is. */
  drift(current: string | null, rendered: string): string[];
  /** One-line summary of an in-sync output. */
  summary(): string;
  /** A local output is generated on each machine and never committed: `--write` and
   *  bootstrap write it, and a plain `--check` skips it (a clean checkout has none).
   *  Naming it with `--only` checks it, which is how a stale one is found. */
  local?: true;
}

const autoapprove: DescriptorOutput = {
  id: "autoapprove",
  relPath: ".devcontainer/devcontainer.json",
  path: () => join(ROOT, ".devcontainer", "devcontainer.json"),
  render(current) {
    if (current === null) throw new Error("devcontainer.json not found");
    return renderAutoApproveBlock(current);
  },
  // Drift is the key set, not the formatting: a file whose entries are right
  // is acceptable as it is and is never rewritten.
  drift(current) {
    if (current === null) return [".devcontainer/devcontainer.json is missing"];
    const expected = expectedCarrierKeys();
    const have = currentAutoApproveKeys(current);
    const missing = expected.filter((k) => !have.includes(k));
    const extra = have.filter((k) => !expected.includes(k));
    return [
      ...(missing.length > 0 ? [`missing from the autoApprove carrier: ${missing.join(", ")}`] : []),
      ...(extra.length > 0 ? [`in the carrier but not derivable from descriptors: ${extra.join(", ")}`] : []),
    ];
  },
  summary: () =>
    `autoapprove: ${expectedCarrierKeys().length} entries (${generatedAutoApprove().length} generated + ${CURATED_AT_CARRIER.length} curated-at-carrier)`,
};

const tierSnapshot: DescriptorOutput = {
  id: "tier-snapshot",
  relPath: "tools/guard/tiers.json",
  local: true,
  // DEVENV_TIER_SNAPSHOT redirects the file (the DEVENV_ORG_DESCRIPTORS
  // precedent): the test seam that lets --check run against a fixture copy.
  path: () => {
    const override = process.env["DEVENV_TIER_SNAPSHOT"];
    return override !== undefined && override !== "" ? override : join(ROOT, "tools", "guard", "tiers.json");
  },
  render: () => tierSnapshotText(),
  drift(current, rendered) {
    return current === rendered ? [] : ["the tier snapshot is missing, or stale against the descriptor files"];
  },
  summary: () => `tier-snapshot: ${Object.keys(generatedTierSnapshot().commands).length} commands`,
};

/** Every generated output, in the order they are checked and written. */
export const DESCRIPTOR_OUTPUTS: readonly DescriptorOutput[] = [autoapprove, tierSnapshot];

export interface OutputSync {
  id: string;
  /** Drift found before any write; empty when the output was in sync. */
  drift: string[];
  /** True when the file was (re)written. */
  written: boolean;
}

/** True when a repo-relative path sits in a tree the toolbox lock makes read-only (tools/ or a locked root folder). */
export function inLockedTree(relPath: string): boolean {
  const top = relPath.split("/")[0] ?? "";
  return top === "tools" || ROOT_LOCKED_DIRS.includes(top);
}

/** Check one output, and with `write` bring it in sync. A file that is not
 *  drifted is never written. `pathOverride` lets a test run on a copy. */
export function syncOutput(o: DescriptorOutput, write: boolean, pathOverride?: string): OutputSync {
  const path = pathOverride ?? o.path();
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  const rendered = o.render(current);
  const drift = o.drift(current, rendered);
  if (write && drift.length > 0) {
    const put = (): void => {
      if (o.local === true) {
        // A local output is read by the guard on every command, and several tools can refresh it
        // at once: write beside it and rename, so a reader never sees half a file.
        const part = `${path}.${process.pid}.part`;
        writeFileSync(part, rendered);
        renameSync(part, path);
      } else {
        writeFileSync(path, rendered);
      }
    };
    // An output inside the toolbox's read-only trees is written with them open, whichever tool asks.
    if (pathOverride === undefined && inLockedTree(o.relPath)) {
      writeToolboxSync(resolveToolboxLockRoot(process.env, ROOT, realSetFs), undefined, put);
    } else {
      put();
    }
    return { id: o.id, drift, written: true };
  }
  return { id: o.id, drift, written: false };
}
