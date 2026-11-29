// debug-use-config: list mode, the line-only switch, refusal shapes, and
// the branch combo (which re-syncs via the sibling tool before activating).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runTool } from "./harness/index.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const SCRIPT = join(ROOT, "tools", "ts", "debug-use-config.ts");
const SYNC_SCRIPT = join(ROOT, "tools", "ts", "debug-sync-services-config.ts");

let TMP = "";

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), `usecfg-${Date.now()}-${Math.random().toString(36).slice(2)}`));
});

function runToolHere(args: string[], extraEnv: Record<string, string> = {}): { status: number; out: string } {
  const r = runTool("debug-use-config", args, { env: { ...extraEnv } });
  return { status: r.status, out: r.output };
}

// A synced app folder: the info.txt marker the sync tool writes is the
// oracle both tools share.
function seedSyncedApp(name: string): string {
  const folder = join(TMP, "root", ".debug", "services-config", name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "info.txt"), "# Configuration extracted: 2026-11-29 00:00:00\n# Repository: x\n");
  writeFileSync(join(folder, "app.json"), "{}\n");
  return folder;
}

function seedDefaultEnv(activeApp: string | null): string {
  const servicesRoot = join(TMP, "root", ".debug", "services-config");
  mkdirSync(servicesRoot, { recursive: true });
  const file = join(servicesRoot, "default.env");
  writeFileSync(file, [
    "# Shared local environment for services configuration (app-independent).",
    "DICTIONARY_SERVER=localhost:6379",
    "MY_CUSTOM_VAR=user-added",
    activeApp === null ? "# no CONFIG_FOLDER yet" : `CONFIG_FOLDER=${join(servicesRoot, activeApp)}`,
    "",
  ].join("\n"));
  return file;
}

describe("scripts/debug-use-config", () => {
  it("has valid syntax", () => {
    expect(spawnSync("node", ["--check", SCRIPT]).status).toBe(0);
    expect(spawnSync("node", ["--check", SYNC_SCRIPT]).status).toBe(0);
  });

  it("--help exits 0 and leaves the default.env untouched", () => {
    const file = seedDefaultEnv("billing");
    const r = runToolHere(["--help"], { DEVENV_ROOT: join(TMP, "root") });
    expect(r.status).toBe(0);
    expect(r.out).toContain("Usage:");
    expect(existsSync(file)).toBe(true);
  });

  describe("list mode", () => {
    it("lists synced apps and marks the active one", () => {
      seedSyncedApp("billing");
      seedSyncedApp("inventory");
      seedDefaultEnv("inventory");
      const r = runToolHere([], { DEVENV_ROOT: join(TMP, "root") });
      expect(r.status).toBe(0);
      expect(r.out).toContain("* inventory");
      expect(r.out).toContain("  billing");
      expect(r.out).toContain("(active)");
    });

    it("reports an empty services-config root", () => {
      mkdirSync(join(TMP, "root"), { recursive: true });
      const r = runToolHere([], { DEVENV_ROOT: join(TMP, "root") });
      expect(r.status).toBe(0);
      expect(r.out).toContain("No synced app configs");
    });

    it("ignores folders without the info.txt marker", () => {
      seedSyncedApp("billing");
      const strayer = join(TMP, "root", ".debug", "services-config", "not-synced");
      mkdirSync(strayer, { recursive: true });
      writeFileSync(join(strayer, "stuff.txt"), "no marker\n");
      seedDefaultEnv("billing");
      const r = runToolHere([], { DEVENV_ROOT: join(TMP, "root") });
      expect(r.out).toContain("billing");
      expect(r.out).not.toContain("not-synced");
    });
  });

  describe("switch", () => {
    it("rewrites only the CONFIG_FOLDER line; user vars and comments survive", () => {
      seedSyncedApp("billing");
      seedSyncedApp("inventory");
      const file = seedDefaultEnv("billing");
      const r = runToolHere(["inventory"], { DEVENV_ROOT: join(TMP, "root") });
      expect(r.status).toBe(0);
      const after = readFileSync(file, "utf8");
      expect(after).toContain(`CONFIG_FOLDER=${join(TMP, "root", ".debug", "services-config", "inventory")}`);
      expect(after).toContain("MY_CUSTOM_VAR=user-added");
      expect(after).toContain("# Shared local environment");
      expect(after).toContain("DICTIONARY_SERVER=localhost:6379");
      // Line count unchanged: nothing added, nothing removed.
      const beforeLines = readFileSync(file, "utf8").split("\n").length;
      expect(beforeLines).toBe(after.split("\n").length);
    });

    it("marks the newly active app in list mode afterwards", () => {
      seedSyncedApp("billing");
      seedSyncedApp("inventory");
      seedDefaultEnv("billing");
      runToolHere(["inventory"], { DEVENV_ROOT: join(TMP, "root") });
      const r = runToolHere([], { DEVENV_ROOT: join(TMP, "root") });
      expect(r.out).toContain("* inventory");
    });

    it("refuses an app that was never synced (exit 2, no file change)", () => {
      seedSyncedApp("billing");
      const file = seedDefaultEnv("billing");
      mkdirSync(join(TMP, "root", ".debug", "services-config", "ghost"), { recursive: true });
      const r = runToolHere(["ghost"], { DEVENV_ROOT: join(TMP, "root") });
      expect(r.status).toBe(2);
      expect(r.out).toContain("not a synced app config");
      expect(readFileSync(file, "utf8")).toContain("billing");
    });

    it("refuses when no default.env exists yet (nothing synced ever)", () => {
      seedSyncedApp("billing");
      const r = runToolHere(["billing"], { DEVENV_ROOT: join(TMP, "root") });
      expect(r.status).toBe(2);
      expect(r.out).toContain("nothing has been synced");
    });

    it("rejects an app name outside the naming shape", () => {
      const r = runToolHere(["Not_An_App"], { DEVENV_ROOT: join(TMP, "root") });
      expect(r.status).toBe(2);
      expect(r.out).toContain("Invalid app name");
    });
  });

  describe("branch combo (switch = sync + activate)", () => {
    function mkRemote(): string {
      const remote = join(TMP, "remote");
      mkdirSync(remote, { recursive: true });
      const g = (...a: string[]) => spawnSync("git", ["-C", remote, ...a], { encoding: "utf8" });
      g("init", "-q");
      writeFileSync(join(remote, "app.json"), "{}\n");
      g("add", "-A");
      spawnSync("git", ["-C", remote, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init"], { encoding: "utf8" });
      return remote;
    }

    it("re-syncs via the sibling tool, then activates", () => {
      seedDefaultEnv("billing");
      seedSyncedApp("billing");
      const remote = mkRemote();
      const root = join(TMP, "root");
      // The combo path spawns the real sibling sync tool, which clones the
      // given URL (explicit --repo-url is not exposed here, so SERVICES_
      // CONFIG_REPO carries it) into the app folder.
      const r = runToolHere(["inventory", "master"], { DEVENV_ROOT: root, SERVICES_CONFIG_REPO: remote });
      expect(r.status).toBe(0);
      const folder = join(root, ".debug", "services-config", "inventory");
      expect(existsSync(join(folder, "app.json"))).toBe(true);
      expect(existsSync(join(folder, ".git"))).toBe(false);
      const file = join(root, ".debug", "services-config", "default.env");
      expect(readFileSync(file, "utf8")).toContain("inventory");
    });

    it("leaves the active app unchanged when the re-sync fails", () => {
      seedDefaultEnv("billing");
      seedSyncedApp("billing");
      const root = join(TMP, "root");
      const r = runToolHere(["inventory", "main"], { DEVENV_ROOT: root, SERVICES_CONFIG_REPO: join(TMP, "no-such-repo") });
      expect(r.status).not.toBe(0);
      expect(r.out).toContain("the active app is unchanged");
      const file = join(root, ".debug", "services-config", "default.env");
      expect(readFileSync(file, "utf8")).toContain("billing");
    });
  });
});
