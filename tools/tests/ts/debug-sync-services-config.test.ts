// debug-sync-services-config.test.ts — a fresh sync ends with every service
// pointing at the cluster; a config repo whose endpoint lists break the
// contract is refused and nothing is replaced. The "config repo" is a local
// git fixture cloned by path.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool } from "./harness/index.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const CLUSTER = { "reqord.audit": "http://cluster.example.invalid/audit/" };
const PORTS = { "reqord.audit": "http://localhost:5501/" };

let TMP = "";

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), "dbgsync-"));
  mkdirSync(join(TMP, "root"), { recursive: true });
});

function configRepo(lists: Record<string, Record<string, string>>): string {
  const repo = join(TMP, "config.reqord.services");
  for (const [env, endpoints] of Object.entries(lists)) {
    mkdirSync(join(repo, env), { recursive: true });
    writeFileSync(join(repo, env, "client.rest.json"), `${JSON.stringify({ Endpoints: endpoints })}\n`);
  }
  const git = (...args: string[]): void => {
    const r = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
    expect(r.status).toBe(0);
  };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "fixture");
  return repo;
}

function sync(repo: string): { status: number; out: string; folder: string } {
  const r = runTool("debug-sync-services-config", ["reqord", "--repo-url", repo], {
    env: { DEVENV_ROOT: join(TMP, "root") },
  });
  return { status: r.status, out: r.output, folder: join(TMP, "root", ".debug", "services-config", "reqord") };
}

const endpointsOf = (file: string): Record<string, string> =>
  (JSON.parse(readFileSync(file, "utf8")) as { Endpoints: Record<string, string> }).Endpoints;

describe("scripts/debug-sync-services-config endpoints", () => {
  it("points the debug list at the cluster and keeps the port list", () => {
    const r = sync(configRepo({ debug: PORTS, local: CLUSTER }));
    expect(r.status).toBe(0);
    const file = join(r.folder, "debug", "client.rest.json");
    expect(endpointsOf(file)).toEqual(CLUSTER);
    expect(endpointsOf(`${file}.orig`)).toEqual(PORTS);
  });

  it("syncs a config repo without a debug list", () => {
    const r = sync(configRepo({ local: CLUSTER }));
    expect(r.status).toBe(0);
    expect(existsSync(join(r.folder, "local", "client.rest.json"))).toBe(true);
  });

  it("refuses lists that do not match, keeping what was there", () => {
    const r = sync(configRepo({ debug: { ...PORTS, "reqord.documents": "http://localhost:5505/" }, local: CLUSTER }));
    expect(r.status).toBe(1);
    expect(r.out).toContain("list different services");
    expect(r.out).toContain("Nothing was replaced");
    expect(existsSync(r.folder)).toBe(false);
  });

  it("keeps an earlier config when a later sync is refused", () => {
    const repo = configRepo({ debug: PORTS, local: CLUSTER });
    const first = sync(repo);
    expect(first.status).toBe(0);
    const marker = join(first.folder, "local", "client.rest.json");
    const before = readFileSync(marker, "utf8");
    writeFileSync(join(repo, "debug", "client.rest.json"), `${JSON.stringify({ Endpoints: {} })}\n`);
    expect(spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "break"]).status).toBe(0);
    const r = sync(repo);
    expect(r.status).toBe(1);
    expect(r.out).toContain("Nothing was replaced");
    expect(readFileSync(marker, "utf8")).toBe(before);
    expect(existsSync(join(first.folder, "debug", "client.rest.json.orig"))).toBe(true);
  });
});
