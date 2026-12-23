// debug-point-services.test.ts — black-box suite for the config-level
// service-redirect tool: set semantics (argv = complete redirect set), reset,
// status, the two endpoint lists and their refusals.
//
// Fixture vocabulary (mirrors debug-use-config.test.ts conventions):
// - DEVENV_ROOT points at a temp root; the tool resolves
//   .debug/services-config/ + devenv.config from it.
// - seedSyncedApp(): a synced app folder — info.txt marker (the sync tool's
//   oracle), local/client.rest.json with the cluster addresses and
//   debug/client.rest.json as the sync tool leaves it (on the cluster, the
//   committed port list kept as .orig).
// - seedDefaultEnv(): the shared switch file with CONFIG_FOLDER.
// - seedDevenvConfig(): optional [debug] section with custom templates.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runTool } from "./harness/index.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const SCRIPT = join(ROOT, "tools", "ts", "debug-point-services.ts");

let TMP = "";

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), `dbgpts-${Date.now()}-${Math.random().toString(36).slice(2)}`));
});

function runToolHere(args: string[], extraEnv: Record<string, string> = {}): { status: number; out: string } {
  // DEVENV_ROOT defaults to the fixture root — without it the tool falls
  // back to the real devenv root and reads the real (stale) .debug state.
  const r = runTool("debug-point-services", args, { env: { DEVENV_ROOT: join(TMP, "root"), ...extraEnv } });
  return { status: r.status, out: r.output };
}

const CLUSTER: Record<string, string> = {
  "reqord.audit": "http://cluster.example.invalid/services/audit/",
  "reqord.identity": "http://cluster.example.invalid/services/identity/",
  "reqord.projects": "http://cluster.example.invalid/services/projects/",
};

// Fixture ports sit outside the range a local stack really uses, so the probes
// do not depend on the machine's port state.
const PORTS: Record<string, string> = {
  "reqord.audit": "http://localhost:5501/",
  "reqord.identity": "http://localhost:5502/",
  "reqord.projects": "http://localhost:5503/",
};

const listOf = (endpoints: Record<string, string>): string => `${JSON.stringify({ Endpoints: endpoints }, null, 2)}\n`;

function seedSyncedApp(name: string): string {
  const folder = join(TMP, "root", ".debug", "services-config", name);
  mkdirSync(join(folder, "debug"), { recursive: true });
  mkdirSync(join(folder, "local"), { recursive: true });
  writeFileSync(
    join(folder, "info.txt"),
    `# Configuration extracted: 2026-11-30 00:00:00\n# Repository: https://example.invalid/workinprogress-ai/config.${name}.services.git\n`,
  );
  writeFileSync(join(folder, "local", "client.rest.json"), listOf(CLUSTER));
  writeFileSync(join(folder, "debug", "client.rest.json"), listOf(CLUSTER));
  writeFileSync(join(folder, "debug", "client.rest.json.orig"), listOf(PORTS));
  return folder;
}

function seedDefaultEnv(activeApp: string | null): string {
  const servicesRoot = join(TMP, "root", ".debug", "services-config");
  mkdirSync(servicesRoot, { recursive: true });
  const file = join(servicesRoot, "default.env");
  writeFileSync(file, [
    "# Shared local environment for services configuration (app-independent).",
    activeApp === null ? "# no CONFIG_FOLDER yet" : `CONFIG_FOLDER=${join(servicesRoot, activeApp)}`,
    "",
  ].join("\n"));
  return file;
}

function seedDevenvConfig(section?: string): string {
  mkdirSync(join(TMP, "root"), { recursive: true });
  const file = join(TMP, "root", "devenv.config");
  writeFileSync(file, section === undefined ? "# no debug section\n" : `# config\n${section}`);
  return file;
}

describe("scripts/debug-point-services", () => {
  it("has valid syntax", () => {
    expect(spawnSync("node", ["--check", SCRIPT]).status).toBe(0);
  });

  // A fully-seeded, ready-to-redirect fixture.
  function ready(): { app: string; file: string } {
    seedDevenvConfig();
    const app = seedSyncedApp("reqord");
    seedDefaultEnv("reqord");
    return { app, file: join(app, "debug", "client.rest.json") };
  }

  function endpointsOf(file: string): Record<string, string> {
    return (JSON.parse(readFileSync(file, "utf8")) as { Endpoints: Record<string, string> }).Endpoints;
  }

  describe("set semantics", () => {
    it("redirects the named service; everything else points at the cluster", () => {
      const { file } = ready();
      expect(runToolHere(["reqord.audit"]).status).toBe(0);
      expect(endpointsOf(file)).toEqual({ ...CLUSTER, "reqord.audit": PORTS["reqord.audit"] });
    });

    it.each(["service.reqord.audit", "audit", "Reqord.Audit"])("resolves %s", (name) => {
      const { file } = ready();
      expect(runToolHere([name]).status).toBe(0);
      expect(endpointsOf(file)["reqord.audit"]).toBe(PORTS["reqord.audit"]);
    });

    it("is idempotent — re-running the same argv is a no-op", () => {
      const { file } = ready();
      runToolHere(["reqord.audit", "reqord.identity"]);
      const after = readFileSync(file, "utf8");
      const r = runToolHere(["reqord.audit", "reqord.identity"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("unchanged");
      expect(readFileSync(file, "utf8")).toBe(after);
    });

    it("argv is the COMPLETE set — dropping a name un-redirects it", () => {
      const { file } = ready();
      runToolHere(["reqord.audit", "reqord.identity"]);
      expect(runToolHere(["reqord.audit"]).status).toBe(0);
      expect(endpointsOf(file)["reqord.identity"]).toBe(CLUSTER["reqord.identity"]);
    });

    it("keeps the committed port list when the debug file still holds it", () => {
      const { app, file } = ready();
      writeFileSync(file, listOf(PORTS));
      rmSync(`${file}.orig`);
      expect(runToolHere(["reqord.audit"]).status).toBe(0);
      expect(endpointsOf(file)).toEqual({ ...CLUSTER, "reqord.audit": PORTS["reqord.audit"] });
      expect(endpointsOf(join(app, "debug", "client.rest.json.orig"))).toEqual(PORTS);
    });

    it("refuses an ambiguous partial name with the candidates (exit 2)", () => {
      ready();
      const r = runToolHere(["reqord"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("ambiguous");
      expect(r.out).toContain("reqord.audit");
    });

    it("refuses a name no service has", () => {
      ready();
      const r = runToolHere(["reqord.nothing"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("matches no service");
    });

    it("prints the debugger-env reminder when redirecting", () => {
      ready();
      const r = runToolHere(["reqord.audit"]);
      expect(r.out).toContain("PORT=5501");
      expect(r.out).toContain("ENV_NAME=debug");
    });

    it("keeps sibling top-level keys", () => {
      const { file } = ready();
      writeFileSync(file, `${JSON.stringify({ Endpoints: CLUSTER, Version: 3 })}\n`);
      expect(runToolHere(["reqord.audit"]).status).toBe(0);
      expect((JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)["Version"]).toBe(3);
    });
  });

  describe("reset", () => {
    it("points every service at the cluster again", () => {
      const { file } = ready();
      runToolHere(["reqord.audit"]);
      expect(runToolHere(["reset"]).status).toBe(0);
      expect(endpointsOf(file)).toEqual(CLUSTER);
      expect(endpointsOf(`${file}.orig`)).toEqual(PORTS);
    });

    it("refuses extra arguments", () => {
      ready();
      expect(runToolHere(["reset", "reqord.audit"]).status).toBe(2);
    });
  });

  it("rebuilds a broken active list from the port list", () => {
    const folder = seedSyncedApp("reqord");
    seedDefaultEnv("reqord");
    seedDevenvConfig();
    const file = join(folder, "debug", "client.rest.json");
    writeFileSync(file, "{ broken");
    expect(runToolHere(["reset"]).status).toBe(0);
    expect((JSON.parse(readFileSync(file, "utf8")) as { Endpoints: unknown }).Endpoints).toEqual(CLUSTER);
  });

  it("refuses two services on one port", () => {
    const folder = seedSyncedApp("reqord");
    seedDefaultEnv("reqord");
    seedDevenvConfig();
    writeFileSync(join(folder, "debug", "client.rest.json.orig"), listOf({ ...PORTS, "reqord.identity": PORTS["reqord.audit"]! }));
    const r = runToolHere(["status"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("are both on port 5501");
  });

  describe("status", () => {
    it("shows an address that is neither as custom", () => {
      const folder = seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      seedDevenvConfig();
      writeFileSync(
        join(folder, "debug", "client.rest.json"),
        listOf({ ...CLUSTER, "reqord.audit": "http://elsewhere.invalid/" }),
      );
      expect(runToolHere(["status"]).out).toContain("custom (http://elsewhere.invalid/)");
    });

    it("lists every service's port and where it points", () => {
      ready();
      runToolHere(["reqord.audit"]);
      const r = runToolHere(["status"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("reqord.audit: port 5501 → localhost (not listening yet)");
      expect(r.out).toContain("reqord.identity: port 5502 → cluster");
      expect(r.out).toContain("reqord.projects: port 5503 → cluster");
    });

    it("reports (listening) when something binds the port", async () => {
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(5501, "127.0.0.1", resolve));
      try {
        ready();
        runToolHere(["reqord.audit"]);
        expect(runToolHere(["status"]).out).toContain("(listening)");
      } finally {
        server.close();
      }
    });

    it("refuses extra service arguments", () => {
      ready();
      const r = runToolHere(["status", "reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("'status' takes no service arguments");
    });
  });

  describe("refusal ladder", () => {
    it("refuses when no default.env exists (nothing synced)", () => {
      seedDevenvConfig();
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("no app config has been synced");
    });

    it("refuses when CONFIG_FOLDER targets a folder without info.txt (foreign)", () => {
      seedDevenvConfig();
      const servicesRoot = join(TMP, "root", ".debug", "services-config");
      mkdirSync(join(servicesRoot, "not-synced", "debug"), { recursive: true });
      writeFileSync(join(servicesRoot, "default.env"), `CONFIG_FOLDER=${join(servicesRoot, "not-synced")}\n`);
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("not a synced app config");
    });

    it("refuses without the cluster list", () => {
      const { app } = ready();
      rmSync(join(app, "local", "client.rest.json"));
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("no endpoint list there");
    });

    it.each([
      ["a service only the port list has", { ...PORTS, "reqord.documents": "http://localhost:5505/" }, "list different services"],
      ["a service only the cluster list has", { "reqord.audit": PORTS["reqord.audit"] }, "list different services"],
      ["a debug address on another host", { ...PORTS, "reqord.audit": "http://edited.example.invalid:80/" }, "must be http://localhost:<port>/"],
      ["a debug address without a port", { ...PORTS, "reqord.audit": "http://localhost/" }, "must be http://localhost:<port>/"],
      ["a port that is not a number", { ...PORTS, "reqord.audit": "http://localhost:5501;id/" }, "must be http://localhost:<port>/"],
    ])("refuses %s and leaves the file alone", (_name, ports, needle) => {
      const { file } = ready();
      writeFileSync(`${file}.orig`, listOf(ports as Record<string, string>));
      const before = readFileSync(file, "utf8");
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain(needle);
      expect(readFileSync(file, "utf8")).toBe(before);
    });

    it.each([
      ['{"Endpoints": null}\n', "no Endpoints object"],
      ['{"Endpoints": []}\n', "no Endpoints object"],
      ['{"Endpoints": {"reqord.audit": 1}}\n', "is not a string"],
      ["not json at all\n", "unparseable"],
    ])("refuses the list %s", (text, needle) => {
      const { app } = ready();
      writeFileSync(join(app, "local", "client.rest.json"), text);
      const r = runToolHere(["status"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain(needle);
      expect(r.out).toContain("client.rest.json");
    });
  });

  describe("templates", () => {
    function renamed(repo: string): string {
      const app = seedSyncedApp("reqord");
      writeFileSync(join(app, "info.txt"), `# Repository: https://example.invalid/workinprogress-ai/${repo}.git\n`);
      seedDefaultEnv("reqord");
      return app;
    }

    it("an empty template value falls back to the default", () => {
      seedDevenvConfig("[debug]\nconfig_repo_template=\n");
      renamed("config.reqord.services");
      expect(runToolHere(["reqord.audit"]).status).toBe(0);
    });

    it("refuses a synced repo that fits no template (never guess the app)", () => {
      seedDevenvConfig();
      renamed("other-repo");
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("does not match the [debug] config_repo_template");
    });

    it("derives the app through a custom config_repo_template", () => {
      seedDevenvConfig("[debug]\nconfig_repo_template=conf.{app}\n");
      renamed("conf.reqord");
      expect(runToolHere(["reqord.audit"]).status).toBe(0);
    });
  });

  describe("--help", () => {
    it("exits 0", () => {
      const r = runToolHere(["--help"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("Usage:");
    });
  });

  describe("empty argv", () => {
    it("is a usage refusal, not a secret reset", () => {
      ready();
      const r = runToolHere([]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("No arguments");
    });
  });
});
