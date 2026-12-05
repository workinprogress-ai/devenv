// tier-snapshot.ts — the command guard's tier snapshot (tools/guard/tiers.json).
//
// The resolved descriptor layers as one data file the guard reads without
// importing any TypeScript: one entry per command name, taken from the layer
// that answers for it (org, then builtin, then curated, then the cloned repos'
// manifests — the resolver's own precedence), carrying exactly what a resolver
// needs: the tier, the route and grantable mark (prohibited), the per-form tiers,
// the license (restricted), the egress mark, the read-only forms and the
// value-flag grammar. The manifest layer is the lowest: it never answers for a
// name a higher layer declares. The guard never encodes the layer order; it reads
// only this resolved result. Generated through the
// descriptor-outputs registry (descriptor-outputs.ts), never by hand, and never
// committed: bootstrap and `--write` produce it on each machine.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  allCommandDescriptors,
  descriptorLayerFiles,
  DescriptorReaderError,
  curatedDescriptors,
  invalidDescriptorEntries,
  orgDescriptors,
  type CommandDescriptor,
  type CommandTier,
} from "./command-descriptors.ts";
import { allRepoManifests, manifestFiles, manifestResolverEntry } from "./repo-manifests.ts";
import type { ResolverEntry, ResolverLayer } from "./tier-resolve.ts";

export const TIER_SNAPSHOT_SCHEMA = 1;

export interface TierSnapshotEntry {
  tier: CommandTier;
  /** The layer that answers for this name. */
  layer: ResolverLayer;
  /** Manifest layer only: the repo that declares the command. */
  source?: string;
  route?: string;
  grantable?: boolean;
  forms?: ResolverEntry["forms"];
  "restricted-to"?: string[];
  egress?: true;
  "read-only-forms"?: string[];
  valueFlags?: string[];
}

export interface TierSnapshot {
  schema: number;
  generatedBy: string;
  /** Digest of the descriptor layer files this snapshot was built from. */
  sourceDigest: string;
  commands: Record<string, TierSnapshotEntry>;
}

function snapshotEntry(d: CommandDescriptor, layer: TierSnapshotEntry["layer"]): TierSnapshotEntry {
  return {
    tier: d.tier,
    layer,
    ...(d.route !== undefined ? { route: d.route } : {}),
    ...(d.grantable !== undefined ? { grantable: d.grantable } : {}),
    ...(d.forms !== undefined ? { forms: d.forms.map((f) => ({ ...f })) } : {}),
    ...(d["restricted-to"] !== undefined ? { "restricted-to": [...d["restricted-to"]] } : {}),
    ...(d.egress === true ? { egress: true as const } : {}),
    ...(d["read-only-forms"] !== undefined ? { "read-only-forms": [...d["read-only-forms"]] } : {}),
    ...(d.valueFlags !== undefined ? { valueFlags: [...d.valueFlags] } : {}),
  };
}

/** A digest of everything the snapshot is built from, so a snapshot built from other inputs than
 *  the current ones can be recognized without parsing any YAML: the descriptor layer files'
 *  contents (an absent file counts as empty), every cloned repo's manifest file, and which of
 *  those manifests are valid (that depends on the repo's executables existing, not only on the
 *  manifest text). Named by layer and repo, not by path, so it does not depend on where the
 *  workspace is checked out. */
export function descriptorSourceDigest(reposRootDir?: string): string {
  const hash = createHash("sha256");
  const add = (label: string, content: string): void => {
    hash.update(`${label}\0${content.length}\0${content}\0`);
  };
  const read = (path: string): string => {
    try {
      return readFileSync(path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      return "";
    }
  };
  for (const { layer, path } of descriptorLayerFiles()) add(layer, read(path));
  for (const { repo, path } of manifestFiles(reposRootDir)) add(`manifest:${repo}`, read(path));
  add("valid-manifests", allRepoManifests(reposRootDir).map((m) => m.name).join("\n"));
  return `sha256:${hash.digest("hex")}`;
}

/** The manifest layer: the commands cloned repos declare, one entry per name, from the layer's
 *  point of view the lowest, so it is added after the others and never answers for a name they
 *  declare. A name more than one repo declares is left out, as `command-tier` refuses to pick
 *  between them and answers unknown. */
function manifestEntries(reposRootDir?: string): Map<string, TierSnapshotEntry> {
  const declared = new Map<string, { repo: string; entry: ResolverEntry }[]>();
  for (const m of allRepoManifests(reposRootDir)) {
    for (const exe of m.executables) {
      const list = declared.get(exe.name) ?? [];
      list.push({ repo: m.name, entry: manifestResolverEntry(exe) });
      declared.set(exe.name, list);
    }
  }
  const out = new Map<string, TierSnapshotEntry>();
  for (const [name, list] of declared) {
    const [only] = list;
    if (list.length > 1 || only === undefined) {
      process.stderr.write(
        `tier-snapshot: '${name}' is declared by multiple repos (${list.map((l) => l.repo).sort().join(", ")}) — left out of the snapshot, as command-tier answers unknown for it.\n`,
      );
      continue;
    }
    out.set(name, { ...only.entry, layer: "manifest", source: only.repo } as TierSnapshotEntry);
  }
  return out;
}

/** The resolved layers, one entry per name: organization, built-in and curated, then the commands
 *  the cloned repos' manifests declare. `reposRootDir` names the repos root (default: the
 *  workspace's own). */
export function generatedTierSnapshot(reposRootDir?: string): TierSnapshot {
  // The reader fails a lookup of a name whose entry is invalid, and never lets a lower layer answer
  // for it. A snapshot has no way to say "this name fails", so building one over an invalid entry
  // would hand the guard a weaker ruling than the reader gives (a broken org override of `git` would
  // resolve through the curated entry). It refuses instead; the guard keeps the snapshot it has.
  const invalid = invalidDescriptorEntries();
  if (invalid.length > 0) {
    throw new DescriptorReaderError(
      `the tier snapshot was not built: ${invalid.map((i) => `the ${i.layer} entry '${i.name}' in ${i.path} is invalid (${i.reason})`).join("; ")}. Fix the entry and run the generator again.`,
    );
  }
  const resolved = new Map<string, TierSnapshotEntry>();
  const layers: [CommandDescriptor[], TierSnapshotEntry["layer"]][] = [
    [orgDescriptors(), "org"],
    [allCommandDescriptors(), "builtin"],
    [curatedDescriptors(), "curated"],
  ];
  for (const [descriptors, layer] of layers) {
    for (const d of descriptors) {
      if (!resolved.has(d.name)) resolved.set(d.name, snapshotEntry(d, layer));
    }
  }
  for (const [name, entry] of manifestEntries(reposRootDir)) {
    if (!resolved.has(name)) resolved.set(name, entry);
  }
  const commands: Record<string, TierSnapshotEntry> = {};
  for (const name of [...resolved.keys()].sort()) commands[name] = resolved.get(name) as TierSnapshotEntry;
  return {
    schema: TIER_SNAPSHOT_SCHEMA,
    generatedBy: "node tools/internal/devenv-generate-descriptor-outputs.ts --write",
    sourceDigest: descriptorSourceDigest(reposRootDir),
    commands,
  };
}

/** The snapshot file's exact text — deterministic, so a drift check is a string comparison. */
export function tierSnapshotText(reposRootDir?: string): string {
  return `${JSON.stringify(generatedTierSnapshot(reposRootDir), null, 2)}\n`;
}
