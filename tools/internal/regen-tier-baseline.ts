#!/usr/bin/env node
// One-shot baseline regenerator for tools/tests/fixtures/tier-resolve-baseline.json.
// Mirrors the tier-resolve test's own expected-set construction:
// declaredInvocations(generatedTierSnapshot()) + corpusInvocations(), each
// resolved through resolveTier with a no-manifests repos root, serialized in
// the baseline's recorded shape. Run once after a descriptor change; verify
// with the tier-resolve suite; delete afterwards.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scopedTempDir } from "../lib/core/temp-dir.ts";
import { generatedTierSnapshot } from "../lib/domain/tier-snapshot.ts";
import { resolveTier } from "../lib/domain/command-descriptors.ts";
import { corpusInvocations, declaredInvocations } from "../tests/ts/lib/tier-invocations.ts";

const BASELINE = "tools/tests/fixtures/tier-resolve-baseline.json";
// An empty repos root — the manifest layer is machine-specific and excluded,
// exactly as the vitest global snapshot builds it.
const none = scopedTempDir("tier-resolve-regen-").path;
const noRepos = join(none, "repos");
mkdirSync(noRepos, { recursive: true });

const invocations = [
  ...declaredInvocations(generatedTierSnapshot(noRepos)),
  ...corpusInvocations(),
];

// The recorded resolution shape matches the test's `recorded()` comparison:
// grantable and matchedForm are stripped (they postdate the baseline's shape).
const entries = invocations.map(([name, args]) => {
  const r = resolveTier(name, args, none) as Record<string, unknown> | null;
  let out: unknown;
  if (r === null || r === undefined) {
    out = null;
  } else {
    const { grantable: _g, matchedForm: _m, ...rest } = r;
    out = rest;
  }
  return [name, args, out];
});

writeFileSync(BASELINE, JSON.stringify(entries, null, 0) + "\n");
console.log(`baseline regenerated: ${entries.length} entries`);
