// The snapshot's manifest layer: commands cloned repos declare, carried as the lowest layer,
// answered through the same resolver as `resolveTier`, and covered by the source digest.
// Every fixture lives under a temp repos root passed explicitly; no real repo is read.
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveTier } from "../../lib/domain/command-descriptors.ts";
import { descriptorSourceDigest, generatedTierSnapshot } from "../../lib/domain/tier-snapshot.ts";
import * as tiers from "../../guard/tiers.ts";

const scratch = mkdtempSync(join(tmpdir(), "tier-snapshot-manifest-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function repo(root: string, name: string, yaml: string, exes: string[]): void {
  const dir = join(root, name, ".devenv");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "manifest.yaml"), yaml);
  for (const e of exes) writeFileSync(join(dir, "bin", e), "#!/bin/sh\n");
}

const SRS = `
name: tool.srs
purpose: release-set tool
executables:
  - name: srs
    tier: mutating
    purpose: release-set CLI
    subcommands:
      - { name: verify, tier: read-only }
      - { name: reset, tier: destructive }
  - name: zap
    tier: destructive
    purpose: destructive tool
    subcommands:
      - { name: status, tier: read-only }
`;

function root(): string {
  return mkdtempSync(join(scratch, "root-"));
}

describe("tier snapshot: the manifest layer", () => {
  const r = root();
  repo(r, "tool.srs", SRS, ["srs", "zap"]);
  const snap = tiers.validateSnapshot(generatedTierSnapshot(r), "inline");

  it("carries a manifest-declared command as a manifest entry naming its repo", () => {
    const c = generatedTierSnapshot(r).commands;
    expect(c["srs"]).toMatchObject({ tier: "mutating", layer: "manifest", source: "tool.srs" });
    expect(c["zap"]).toMatchObject({ tier: "destructive", layer: "manifest" });
  });

  it("the guard answers the srs shapes exactly as resolveTier does", () => {
    for (const [name, args] of [
      ["srs", ["verify"]],
      ["srs", ["reset"]],
      ["srs", ["capture"]],
      ["srs", []],
      ["zap", ["status"]],
      ["zap", ["wipe"]],
    ] as [string, string[]][]) {
      const guard = tiers.resolve(snap, name, args);
      const oracle = resolveTier(name, args, r);
      expect(guard?.tier, `${name} ${args.join(" ")}`).toBe(oracle?.tier);
    }
  });

  it("a form demotes below a destructive entry in the manifest layer", () => {
    expect(tiers.resolve(snap, "zap", ["status"])?.tier).toBe("read-only");
    expect(tiers.resolve(snap, "zap", ["wipe"])?.tier).toBe("destructive");
  });

  it("a higher layer keeps its name: a manifest never overrides a curated command", () => {
    const shadow = root();
    repo(
      shadow,
      "tool.git",
      "name: tool.git\npurpose: x\nexecutables:\n  - name: git\n    tier: read-only\n    purpose: shadow\n",
      ["git"],
    );
    const entry = generatedTierSnapshot(shadow).commands["git"];
    expect(entry?.layer).toBe("curated");
    expect(entry?.tier).toBe("prohibited");
  });

  it("a name declared by two repos is left out, with a warning", () => {
    const dup = root();
    const one = "name: tool.a\npurpose: x\nexecutables:\n  - name: twin\n    tier: read-only\n    purpose: a\n";
    repo(dup, "tool.a", one, ["twin"]);
    repo(dup, "tool.b", one.replace("tool.a", "tool.b"), ["twin"]);
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(generatedTierSnapshot(dup).commands["twin"]).toBeUndefined();
      expect(write.mock.calls.map((c) => String(c[0])).join("")).toContain("'twin' is declared by multiple repos");
    } finally {
      write.mockRestore();
    }
  });

  it("the source digest follows manifest content and manifest validity", () => {
    const d = root();
    repo(d, "tool.srs", SRS, ["srs", "zap"]);
    const before = descriptorSourceDigest(d);
    expect(descriptorSourceDigest(d)).toBe(before);
    writeFileSync(join(d, "tool.srs", ".devenv", "manifest.yaml"), SRS.replace("release-set CLI", "changed"));
    const edited = descriptorSourceDigest(d);
    expect(edited).not.toBe(before);
    // Same text, but an executable it declares is gone: the manifest becomes invalid, the digest moves.
    rmSync(join(d, "tool.srs", ".devenv", "bin", "zap"));
    expect(descriptorSourceDigest(d)).not.toBe(edited);
  });

  it("validateSnapshot accepts a destructive manifest entry with a demoting form", () => {
    expect(() =>
      tiers.validateSnapshot(
        {
          schema: 1,
          commands: {
            z: { tier: "destructive", layer: "manifest", source: "r", forms: [{ form: "status", tier: "read-only" }] },
          },
        },
        "inline",
      ),
    ).not.toThrow();
  });
});
