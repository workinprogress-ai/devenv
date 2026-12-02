// tier-snapshot-refresh: the exit hook the repo tools run so a clone or update brings the local
// tier snapshot in line. The file is redirected with DEVENV_TIER_SNAPSHOT; nothing shared is touched.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refreshTierSnapshot } from "../../lib/domain/tier-snapshot-refresh.ts";

const KEYS = ["DEVENV_TIER_SNAPSHOT", "DEVENV_NO_SNAPSHOT_REFRESH"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

function withStaleFile(fn: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "tier-refresh-"));
  try {
    const file = join(dir, "tiers.json");
    writeFileSync(file, "stale\n");
    process.env["DEVENV_TIER_SNAPSHOT"] = file;
    fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("refreshTierSnapshot", () => {
  it("rewrites a stale snapshot file", () => {
    withStaleFile((file) => {
      delete process.env["DEVENV_NO_SNAPSHOT_REFRESH"];
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      refreshTierSnapshot();
      const written = JSON.parse(readFileSync(file, "utf8")) as { schema: number };
      expect(written.schema).toBe(1);
    });
  });

  it("DEVENV_NO_SNAPSHOT_REFRESH=1 leaves the file alone", () => {
    withStaleFile((file) => {
      process.env["DEVENV_NO_SNAPSHOT_REFRESH"] = "1";
      refreshTierSnapshot();
      expect(readFileSync(file, "utf8")).toBe("stale\n");
    });
  });
});
