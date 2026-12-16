// The runtime layout is prepared while the toolbox is open: root-level runtime directories exist before the root is
// locked, and the machine-local files that used to live under .devcontainer/ move to .runtime/ exactly once. Every
// run uses a temp root; nothing real is touched.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rmrf, tmpDir } from "./harness/index.ts";
import { ROOT_RUNTIME_DIRS } from "../../lib/domain/guard-lock-set.ts";
import { ensureRuntimeDirs, legacyMoves, migrateLegacyFiles } from "../../lib/domain/runtime-layout.ts";

let root = "";
beforeEach(() => {
  root = tmpDir("runtime-layout");
});
afterEach(() => {
  if (existsSync(join(root, ".devcontainer"))) chmodSync(join(root, ".devcontainer"), 0o755);
  rmrf(root);
});

const put = (rel: string, text = rel): void => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};

describe("ensureRuntimeDirs", () => {
  it("creates every runtime directory except .git", () => {
    const created = ensureRuntimeDirs(root);
    expect(created).toEqual(ROOT_RUNTIME_DIRS.filter((n) => n !== ".git"));
    for (const name of created) expect(existsSync(join(root, name))).toBe(true);
    expect(existsSync(join(root, ".git"))).toBe(false);
  });

  it("leaves existing directories and their content alone, and a second run creates nothing", () => {
    put(".setup/provider_org.txt", "acme");
    expect(ensureRuntimeDirs(root)).not.toContain(".setup");
    expect(readFileSync(join(root, ".setup", "provider_org.txt"), "utf8")).toBe("acme");
    expect(ensureRuntimeDirs(root)).toEqual([]);
  });
});

describe("migrateLegacyFiles", () => {
  beforeEach(() => mkdirSync(join(root, ".devcontainer"), { recursive: true }));

  it("names the four legacy files and their new homes", () => {
    expect(legacyMoves(root).map((m) => [m.from, m.to])).toEqual([
      [".devcontainer/install-extras/config/dns-mapping.cfg", ".runtime/config/dns-mapping.cfg"],
      [".devcontainer/user-custom-startup.sh", ".runtime/user-custom/user-custom-startup.sh"],
      [".devcontainer/user-custom-bootstrap.sh", ".runtime/user-custom/user-custom-bootstrap.sh"],
      [".devcontainer/user-custom-scripts", ".runtime/user-custom/user-custom-scripts"],
    ]);
  });

  it("moves each old file when the new location is absent", () => {
    for (const m of legacyMoves(root)) put(m.from, `old ${m.from}`);
    const r = migrateLegacyFiles(root);
    expect(r.warnings).toEqual([]);
    expect(r.moved).toHaveLength(4);
    for (const m of legacyMoves(root)) {
      expect(existsSync(join(root, m.from))).toBe(false);
      expect(readFileSync(join(root, m.to), "utf8")).toBe(`old ${m.from}`);
    }
  });

  it("moves a directory such as user-custom-scripts with its content", () => {
    put(".devcontainer/user-custom-scripts/a.sh", "echo a");
    migrateLegacyFiles(root);
    expect(readFileSync(join(root, ".runtime", "user-custom", "user-custom-scripts", "a.sh"), "utf8")).toBe("echo a");
    expect(existsSync(join(root, ".devcontainer", "user-custom-scripts"))).toBe(false);
  });

  it("is a no-op when there is nothing to move, and on a second run", () => {
    expect(migrateLegacyFiles(root)).toEqual({ moved: [], warnings: [] });
    put(".devcontainer/user-custom-startup.sh");
    expect(migrateLegacyFiles(root).moved).toHaveLength(1);
    expect(migrateLegacyFiles(root)).toEqual({ moved: [], warnings: [] });
  });

  it("keeps the new file and leaves the old one when both exist", () => {
    put(".devcontainer/user-custom-startup.sh", "old");
    put(".runtime/user-custom/user-custom-startup.sh", "new");
    const r = migrateLegacyFiles(root);
    expect(r.moved).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("already exists");
    expect(readFileSync(join(root, ".runtime", "user-custom", "user-custom-startup.sh"), "utf8")).toBe("new");
    expect(readFileSync(join(root, ".devcontainer", "user-custom-startup.sh"), "utf8")).toBe("old");
  });

  it("reports a move that cannot happen instead of throwing", () => {
    put(".devcontainer/user-custom-startup.sh", "old");
    chmodSync(join(root, ".devcontainer"), 0o555);
    const r = migrateLegacyFiles(root);
    expect(r.moved).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("could not be moved");
  });
});
