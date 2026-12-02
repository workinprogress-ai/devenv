// tier-snapshot.ts — the command guard's tier snapshot (tools/guard/tiers.json).
//
// The resolved descriptor layers as one data file the guard reads without
// importing any TypeScript: one entry per command name, taken from the layer
// that answers for it (org, then builtin, then curated — the resolver's own
// precedence), carrying exactly what a resolver needs: the tier, the route
// (prohibited), the license (restricted), the egress mark, the read-only forms
// and the value-flag grammar. Repo manifests are not in it — they are machine
// specific and never override a higher layer. The guard never encodes the layer
// order; it reads only this resolved result. Generated through the
// descriptor-outputs registry (descriptor-outputs.ts), never by hand.
import {
  allCommandDescriptors,
  curatedDescriptors,
  orgDescriptors,
  type CommandDescriptor,
  type CommandTier,
} from "./command-descriptors.ts";

export const TIER_SNAPSHOT_SCHEMA = 1;

export interface TierSnapshotEntry {
  tier: CommandTier;
  /** The layer that answers for this name. */
  layer: "org" | "builtin" | "curated";
  route?: string;
  "restricted-to"?: string[];
  egress?: true;
  "read-only-forms"?: string[];
  valueFlags?: string[];
}

export interface TierSnapshot {
  schema: number;
  generatedBy: string;
  commands: Record<string, TierSnapshotEntry>;
}

function snapshotEntry(d: CommandDescriptor, layer: TierSnapshotEntry["layer"]): TierSnapshotEntry {
  return {
    tier: d.tier,
    layer,
    ...(d.route !== undefined ? { route: d.route } : {}),
    ...(d["restricted-to"] !== undefined ? { "restricted-to": [...d["restricted-to"]] } : {}),
    ...(d.egress === true ? { egress: true as const } : {}),
    ...(d["read-only-forms"] !== undefined ? { "read-only-forms": [...d["read-only-forms"]] } : {}),
    ...(d.valueFlags !== undefined ? { valueFlags: [...d.valueFlags] } : {}),
  };
}

/** The resolved built-in, curated and organization layers, one entry per name. */
export function generatedTierSnapshot(): TierSnapshot {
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
  const commands: Record<string, TierSnapshotEntry> = {};
  for (const name of [...resolved.keys()].sort()) commands[name] = resolved.get(name) as TierSnapshotEntry;
  return {
    schema: TIER_SNAPSHOT_SCHEMA,
    generatedBy: "node tools/internal/devenv-generate-descriptor-outputs.ts --write",
    commands,
  };
}

/** The snapshot file's exact text — deterministic, so a drift check is a string comparison. */
export function tierSnapshotText(): string {
  return `${JSON.stringify(generatedTierSnapshot(), null, 2)}\n`;
}
