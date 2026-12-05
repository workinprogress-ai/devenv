// The snapshot against an invalid descriptor entry. The reader fails a lookup of a name whose entry
// is invalid and never lets a lower layer answer; a snapshot has no way to carry that failure, so the
// generator must refuse to build over one, or the guard would be handed a weaker ruling than the
// reader gives. Org fixtures live under a temp file named by DEVENV_ORG_DESCRIPTORS, process-local.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invalidDescriptorEntries, resolveTier } from "../../lib/domain/command-descriptors.ts";
import { generatedTierSnapshot } from "../../lib/domain/tier-snapshot.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const GENERATOR = join(REPO, "tools", "internal", "devenv-generate-descriptor-outputs.ts");
const scratch = mkdtempSync(join(tmpdir(), "tier-snapshot-invalid-"));
const empty = join(scratch, "repos");
mkdirSync(empty);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const saved = process.env["DEVENV_ORG_DESCRIPTORS"];
afterEach(() => {
  if (saved === undefined) delete process.env["DEVENV_ORG_DESCRIPTORS"];
  else process.env["DEVENV_ORG_DESCRIPTORS"] = saved;
});

function org(yaml: string): string {
  const file = join(scratch, `org-${Math.random().toString(36).slice(2)}.yaml`);
  writeFileSync(file, yaml);
  process.env["DEVENV_ORG_DESCRIPTORS"] = file;
  return file;
}

describe("tier-snapshot: an invalid descriptor entry", () => {
  it("builds when every entry is valid", () => {
    org("commands:\n  - { name: acme-deploy, tier: prohibited, route: use the pipeline }\n");
    expect(invalidDescriptorEntries()).toEqual([]);
    expect(generatedTierSnapshot(empty).commands["acme-deploy"]).toMatchObject({ layer: "org", tier: "prohibited" });
  });

  it("refuses to build when an org entry that overrides a lower layer's name is invalid, as the reader does", () => {
    // `git` is declared by the curated layer; the reader never lets it answer for a broken org override.
    const file = org("commands:\n  - { name: git, tier: bogus }\n");
    expect(() => resolveTier("git", ["commit"])).toThrow(/entry 'git'.*is invalid/);
    expect(() => generatedTierSnapshot(empty)).toThrow(/the org entry 'git' in .* is invalid \(tier 'bogus'/);
    expect(invalidDescriptorEntries()).toEqual([expect.objectContaining({ layer: "org", name: "git", path: file })]);
  });

  it("refuses to build for an invalid entry of a name no lower layer declares", () => {
    org("commands:\n  - { name: acme-only, tier: restricted }\n");
    expect(() => generatedTierSnapshot(empty)).toThrow(/the org entry 'acme-only'.*restricted requires/);
  });

  it("names every invalid entry, not only the first", () => {
    org("commands:\n  - { name: a, tier: bogus }\n  - { name: b, tier: also-bogus }\n");
    expect(() => generatedTierSnapshot(empty)).toThrow(/'a'.*'b'/s);
  });

  it("the generator exits non-zero, says what to fix, and writes no snapshot", () => {
    const dir = mkdtempSync(join(scratch, "gen-"));
    mkdirSync(join(dir, "root", "repos"), { recursive: true });
    const snapshot = join(dir, "tiers.json");
    const bad = org("commands:\n  - { name: git, tier: bogus }\n");
    const r = spawnSync(process.execPath, [GENERATOR, "--write", "--only", "tier-snapshot"], {
      encoding: "utf8",
      env: { ...process.env, DEVENV_ORG_DESCRIPTORS: bad, DEVENV_TIER_SNAPSHOT: snapshot, DEVENV_ROOT: join(dir, "root"), DEVENV_TOOLBOX_ROOT: REPO },
    });
    expect(r.status).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).toMatch(/entry 'git'.*is invalid/);
    expect(existsSync(snapshot)).toBe(false);
  });
});

describe("tier-snapshot: the setup steps over an invalid descriptor entry", () => {
  const steps = join(REPO, "tools", "ts", "setup-steps");

  /** A temp home with the enable flag set, a bad org entry, and no real home touched. */
  function world(): NodeJS.ProcessEnv {
    const dir = mkdtempSync(join(scratch, "step-"));
    const home = join(dir, "home");
    mkdirSync(join(dir, "root", "repos"), { recursive: true });
    mkdirSync(join(home, ".config", "devenv"), { recursive: true });
    writeFileSync(join(home, ".config", "devenv", "guard-enabled"), "");
    const bad = org("commands:\n  - { name: zz-unrelated, tier: bogus }\n");
    return {
      ...process.env,
      HOME: home,
      COPILOT_HOME: join(dir, "copilot-home"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_STATE_HOME: join(dir, "state"),
      DEVENV_TOOLBOX_ROOT: REPO,
      DEVENV_ROOT: join(dir, "root"),
      DEVENV_TIER_SNAPSHOT: join(dir, "tiers.json"),
      DEVENV_ORG_DESCRIPTORS: bad,
    };
  }
  const step = (name: string, env: NodeJS.ProcessEnv): { status: number | null; out: string } => {
    const r = spawnSync(process.execPath, [join(steps, `${name}.ts`)], { encoding: "utf8", env });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };

  for (const name of ["claude-guard", "copilot-guard"]) {
    it(`${name} stops with the entry named, not a stack trace, and writes nothing`, () => {
      const env = world();
      const r = step(name, env);
      expect(r.status).toBe(1);
      expect(r.out).toContain(`${name}:`);
      expect(r.out).toMatch(/entry 'zz-unrelated'.*is invalid/);
      expect(r.out).not.toMatch(/\n\s+at /);
      expect(existsSync(join(env["HOME"] as string, ".claude"))).toBe(false);
      expect(existsSync(join(env["COPILOT_HOME"] as string, "hooks"))).toBe(false);
    });
  }

  it("guard-snapshot says a descriptor entry is the problem, not that the write failed", () => {
    const r = step("guard-snapshot", world());
    expect(r.status).toBe(1);
    expect(r.out).toContain("a descriptor layer cannot be read");
    expect(r.out).toMatch(/entry 'zz-unrelated'/);
  });
});

