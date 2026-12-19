// debug-point-services.test.ts — black-box suite for the config-level
// service-redirect tool: set semantics (argv = complete redirect set),
// snapshot reset, refusal ladder, status, template fallbacks, and the
// DEBUG_PORTS_FILE override.
//
// Fixture vocabulary (mirrors debug-use-config.test.ts conventions):
// - DEVENV_ROOT points at a temp root; the tool resolves
//   .debug/services-config/ + devenv.config + repos/ from it.
// - seedSyncedApp(): a synced app folder — info.txt marker (the sync
//   tool's oracle), debug/client.rest.json with the baseline endpoints,
//   and per-service debug jsons.
// - seedDefaultEnv(): the shared switch file with CONFIG_FOLDER.
// - seedGitopsRepo(): a fake gitops.<app> clone carrying
//   debug-ports.yaml (the master list).
// - seedDevenvConfig(): optional [debug] section with custom templates.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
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

const BASELINE_ENDPOINTS: Record<string, string> = {
  "reqord.audit": "http://internal.local.reqord.dev:8081/services/service-reqord-audit/",
  "reqord.identity": "http://internal.local.reqord.dev:8081/services/service-reqord-identity/",
  "reqord.projects": "http://internal.local.reqord.dev:8081/services/service-reqord-projects/",
};

// Fixture ports deliberately collide with nothing on a dev box running the
// local stack: the 5501+ range is outside the master-list/debug defaults
// (the real master list owns 5001+; the fixture must not depend on the
// machine's port state — review finding C10).
const FIXTURE_PORTS: Record<string, number> = {
  "reqord.audit": 5501,
  "reqord.identity": 5502,
  "reqord.projects": 5503,
};

// The synced app folder: info.txt marker + debug/client.rest.json at the
// baseline + per-service jsons. Returns the folder path.
function seedSyncedApp(name: string): string {
  const folder = join(TMP, "root", ".debug", "services-config", name);
  mkdirSync(join(folder, "debug"), { recursive: true });
  writeFileSync(
    join(folder, "info.txt"),
    `# Configuration extracted: 2026-11-30 00:00:00\n# Repository: https://example.invalid/workinprogress-ai/config.${name}.services.git\n`,
  );
  writeFileSync(
    join(folder, "debug", "client.rest.json"),
    `${JSON.stringify({ Endpoints: { ...BASELINE_ENDPOINTS } }, null, 2)}\n`,
  );
  for (const svc of Object.keys(BASELINE_ENDPOINTS)) {
    writeFileSync(join(folder, "debug", `${svc}.json`), "{}\n");
  }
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

// A fake gitops clone carrying the master list.
function seedGitopsRepo(app: string, ports: Record<string, number> = FIXTURE_PORTS): string {
  const repo = join(TMP, "root", "repos", `gitops.${app}`);
  mkdirSync(repo, { recursive: true });
  const lines = [
    "# Debug ports: the master list",
    "---",
    "ports:",
    ...Object.entries(ports).map(([k, v]) => `  ${k}: ${v}`),
    "",
  ];
  writeFileSync(join(repo, "debug-ports.yaml"), lines.join("\n"));
  return repo;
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

  it("fixture smoke: seeded files exist and parse", () => {
    seedDevenvConfig();
    seedGitopsRepo("reqord");
    const app = seedSyncedApp("reqord");
    seedDefaultEnv("reqord");
    expect(existsSync(join(app, "info.txt"))).toBe(true);
    const parsed = JSON.parse(readFileSync(join(app, "debug", "client.rest.json"), "utf8")) as {
      Endpoints: Record<string, string>;
    };
    expect(Object.keys(parsed.Endpoints)).toEqual(Object.keys(BASELINE_ENDPOINTS));
    expect(existsSync(join(TMP, "root", "repos", "gitops.reqord", "debug-ports.yaml"))).toBe(true);
  });

  // A fully-seeded, ready-to-redirect fixture.
  function ready(): { app: string; file: string } {
    seedDevenvConfig();
    seedGitopsRepo("reqord");
    const app = seedSyncedApp("reqord");
    seedDefaultEnv("reqord");
    return { app, file: join(app, "debug", "client.rest.json") };
  }

  function endpointsOf(file: string): Record<string, string> {
    return (JSON.parse(readFileSync(file, "utf8")) as { Endpoints: Record<string, string> }).Endpoints;
  }

  describe("set semantics", () => {
    it("redirects the named service; everything else stays baseline", () => {
      const { file } = ready();
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(0);
      const e = endpointsOf(file);
      expect(e["reqord.audit"]).toBe("http://localhost:5501/");
      expect(e["reqord.identity"]).toBe(BASELINE_ENDPOINTS["reqord.identity"]);
      expect(e["reqord.projects"]).toBe(BASELINE_ENDPOINTS["reqord.projects"]);
      expect(existsSync(`${file}.orig`)).toBe(true);
    });

    it("accepts repo-path names (service.reqord.audit → reqord.audit)", () => {
      const { file } = ready();
      const r = runToolHere(["service.reqord.audit"]);
      expect(r.status).toBe(0);
      expect(endpointsOf(file)["reqord.audit"]).toBe("http://localhost:5501/");
    });

    it("matches capitalised keys in any casing and keeps baseline URLs lowercase", () => {
      const { file } = ready();
      seedGitopsRepo("reqord", { "reqord.audit": 5501, "Reqord.identity": 5502, "Reqord.projects": 5503 });
      const capitalised = {
        "reqord.audit": BASELINE_ENDPOINTS["reqord.audit"],
        "Reqord.identity": BASELINE_ENDPOINTS["reqord.identity"],
        "Reqord.projects": BASELINE_ENDPOINTS["reqord.projects"],
      };
      for (const name of ["service.reqord.projects", "reqord.projects", "Reqord.projects", "projects"]) {
        writeFileSync(file, `${JSON.stringify({ Endpoints: capitalised }, null, 2)}\n`);
        const r = runToolHere([name]);
        expect(r.status).toBe(0);
        expect(r.out).not.toContain("local edits");
        expect(endpointsOf(file)).toEqual({ ...capitalised, "Reqord.projects": "http://localhost:5503/" });
      }
    });

    it("is idempotent — re-running the same argv is a no-op", () => {
      const { file } = ready();
      runToolHere(["reqord.audit", "reqord.identity"]);
      const after1 = readFileSync(file, "utf8");
      const r = runToolHere(["reqord.audit", "reqord.identity"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("unchanged");
      expect(readFileSync(file, "utf8")).toBe(after1);
    });

    it("argv is the COMPLETE set — dropping a name un-redirects it", () => {
      const { file } = ready();
      runToolHere(["reqord.audit", "reqord.identity"]);
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(0);
      const e = endpointsOf(file);
      expect(e["reqord.audit"]).toBe("http://localhost:5501/");
      expect(e["reqord.identity"]).toBe(BASELINE_ENDPOINTS["reqord.identity"]);
    });

    it("an ambiguous partial name refuses with candidates (exit 2)", () => {
      ready();
      // Both keys contain "reqord" — a bare 'reqord' is ambiguous.
      const r = runToolHere(["reqord"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("ambiguous");
      expect(r.out).toContain("reqord.audit");
    });

    it("a unique partial resolves", () => {
      const { file } = ready();
      const r = runToolHere(["audit"]);
      expect(r.status).toBe(0);
      expect(endpointsOf(file)["reqord.audit"]).toBe("http://localhost:5501/");
    });

    it("an unlisted service refuses, pointing at the master list", () => {
      const { file } = ready();
      // A key present in the synced endpoints file but absent from the
      // master list — the in-endpoints-but-unlisted refusal shape.
      const e = JSON.parse(readFileSync(file, "utf8")) as { Endpoints: Record<string, string> };
      const auditBaseline = BASELINE_ENDPOINTS["reqord.audit"] ?? "";
      e.Endpoints["reqord.specifications"] = auditBaseline.replace("audit", "specifications");
      writeFileSync(file, `${JSON.stringify(e, null, 2)}\n`);
      const r = runToolHere(["reqord.specifications"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("not in the master list");
    });

    it("an unknown service name (nowhere) refuses with the master-list pointer", () => {
      ready();
      const r = runToolHere(["reqord.nothing"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("matches nothing");
    });

    it("prints the debugger-env reminder when redirecting", () => {
      ready();
      const r = runToolHere(["reqord.audit"]);
      expect(r.out).toContain("PORT=5501");
      expect(r.out).toContain("ENV_NAME=debug");
    });
  });

  describe("reset", () => {
    it("restores the byte-identical pre-tool content", () => {
      const { file } = ready();
      const before = readFileSync(file, "utf8");
      runToolHere(["reqord.audit"]);
      expect(readFileSync(file, "utf8")).not.toBe(before);
      const r = runToolHere(["reset"]);
      expect(r.status).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(before);
    });

    it("says nothing-to-reset when no snapshot and no redirects", () => {
      ready();
      const r = runToolHere(["reset"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("Nothing to reset");
    });

    it("warns when snapshotting locally-edited content", () => {
      seedDevenvConfig();
      seedGitopsRepo("reqord");
      const app = seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      const file = join(app, "debug", "client.rest.json");
      // A local edit: an off-baseline URL the tool did not write.
      const edited = { Endpoints: { ...BASELINE_ENDPOINTS, "reqord.audit": "http://edited.example.invalid/" } };
      writeFileSync(file, `${JSON.stringify(edited, null, 2)}\n`);
      const r = runToolHere(["reqord.identity"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("local edits");
    });

    it("refuses extra arguments after reset", () => {
      ready();
      const r = runToolHere(["reset", "reqord.audit"]);
      expect(r.status).toBe(2);
    });
  });

  describe("status", () => {
    it("reports no redirects on the baseline state", () => {
      ready();
      const r = runToolHere(["status"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("No redirects");
    });

    it("reports redirected services with ports and probes", () => {
      ready();
      runToolHere(["reqord.audit"]);
      const r = runToolHere(["status"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("reqord.audit");
      expect(r.out).toContain("localhost:5501");
      expect(r.out).toContain("not listening yet"); // nothing binds 5501 in the fixture
    });
  });

  describe("refusal ladder", () => {
    it("refuses when no default.env exists (nothing synced)", () => {
      seedDevenvConfig();
      seedGitopsRepo("reqord");
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("no app config has been synced");
    });

    it("refuses when CONFIG_FOLDER targets a folder without info.txt (foreign)", () => {
      seedDevenvConfig();
      seedGitopsRepo("reqord");
      const servicesRoot = join(TMP, "root", ".debug", "services-config");
      mkdirSync(join(servicesRoot, "not-synced", "debug"), { recursive: true });
      writeFileSync(join(servicesRoot, "not-synced", "debug", "client.rest.json"), "{}\n");
      writeFileSync(join(servicesRoot, "default.env"), `CONFIG_FOLDER=${join(servicesRoot, "not-synced")}\n`);
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("not a synced app config");
    });

    it("refuses when the gitops clone is missing, pointing at the clone or override", () => {
      seedDevenvConfig();
      // No gitops repo seeded.
      const app = seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      void app;
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("not cloned or list missing");
      expect(r.out).toContain("DEBUG_PORTS_FILE");
    });
  });

  describe("override + templates", () => {
    it("DEBUG_PORTS_FILE overrides the master-list path", () => {
      seedDevenvConfig();
      seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      // No gitops repo seeded — the override alone must carry the run.
      const custom = join(TMP, "ports.yaml");
      writeFileSync(custom, "ports:\n  reqord.audit: 6001\n");
      const r = runToolHere(["reqord.audit"], { DEBUG_PORTS_FILE: custom });
      expect(r.status).toBe(0);
      const file = join(TMP, "root", ".debug", "services-config", "reqord", "debug", "client.rest.json");
      expect(endpointsOf(file)["reqord.audit"]).toBe("http://localhost:6001/");
    });

    it("a custom gitops_repo_template resolves the clone", () => {
      seedDevenvConfig("[debug]\ngitops_repo_template=infra.{app}\n");
      const repo = join(TMP, "root", "repos", "infra.reqord");
      mkdirSync(repo, { recursive: true });
      writeFileSync(join(repo, "debug-ports.yaml"), "ports:\n  reqord.audit: 5501\n");
      seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(0);
      const file = join(TMP, "root", ".debug", "services-config", "reqord", "debug", "client.rest.json");
      expect(endpointsOf(file)["reqord.audit"]).toBe("http://localhost:5501/");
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

  describe("review-round coverage", () => {
    it("--help exits 0", () => {
      const r = runToolHere(["--help"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("Usage:");
    });

    it("the probe reports (listening) when something binds the port", async () => {
      // B1's regression test: bind a real socket on a fixture port, assert
      // the bash /dev/tcp probe sees it.
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(FIXTURE_PORTS["reqord.audit"], "127.0.0.1", resolve));
      try {
        ready();
        runToolHere(["reqord.audit"]);
        const r = runToolHere(["status"]);
        expect(r.status).toBe(0);
        expect(r.out).toContain("(listening)");
      } finally {
        server.close();
      }
    });

    it("Endpoints: null refuses instead of crashing", () => {
      const { file } = ready();
      writeFileSync(file, `{"Endpoints": null}\n`);
      const r = runToolHere(["status"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("no Endpoints object");
    });

    it("Endpoints as an array refuses", () => {
      const { file } = ready();
      writeFileSync(file, `{"Endpoints": []}\n`);
      const r = runToolHere(["status"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("no Endpoints object");
    });

    it("unparseable client.rest.json refuses with the file named", () => {
      const { file } = ready();
      writeFileSync(file, "not json at all\n");
      const r = runToolHere(["status"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("unparseable");
      expect(r.out).toContain("client.rest.json");
    });

    it("a non-integer port in the master list refuses at load", () => {
      seedDevenvConfig();
      seedGitopsRepo("reqord", { "reqord.audit": Number.NaN } as Record<string, number>);
      seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("expected an integer");
    });

    it("an out-of-range port in the master list refuses at load (injection sink closed)", () => {
      seedDevenvConfig();
      // A hostile string value — js-yaml yields it raw; validation must
      // refuse before any shell interpolation.
      seedGitopsRepo("reqord", { "reqord.audit": 70000 });
      seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("expected an integer");
    });

    it("a master-list key absent from the synced file refuses (no lying success)", () => {
      seedDevenvConfig();
      seedGitopsRepo("reqord", { ...FIXTURE_PORTS, "reqord.specifications": 5504 });
      const app = seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      void app;
      const r = runToolHere(["reqord.specifications"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("Not in the synced endpoints file");
    });

    it("sibling top-level keys survive the rewrite", () => {
      const { file } = ready();
      writeFileSync(file, `${JSON.stringify({ Endpoints: { ...BASELINE_ENDPOINTS }, Version: 3 }, null, 2)}\n`);
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(0);
      const after = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      expect(after["Version"]).toBe(3);
    });

    it("status works without the gitops clone (report, not gated)", () => {
      seedDevenvConfig();
      // No gitops repo seeded at all.
      seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      const r = runToolHere(["status"]);
      expect(r.status).toBe(0);
      expect(r.out).toContain("No redirects");
    });

    it("reset works without the gitops clone (snapshot, not gated)", () => {
      seedDevenvConfig();
      // No gitops repo — but the snapshot was taken under DEBUG_PORTS_FILE
      // in a prior run; restore must not need the clone.
      const custom = join(TMP, "ports.yaml");
      writeFileSync(custom, `ports:\n  reqord.audit: ${FIXTURE_PORTS["reqord.audit"]}\n`);
      const app = seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      const file = join(app, "debug", "client.rest.json");
      const before = readFileSync(file, "utf8");
      runToolHere(["reqord.audit"], { DEBUG_PORTS_FILE: custom });
      expect(readFileSync(file, "utf8")).not.toBe(before);
      const r = runToolHere(["reset"]);
      expect(r.status).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(before);
    });

    it("status refuses extra service arguments", () => {
      ready();
      const r = runToolHere(["status", "reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("'status' takes no service arguments");
    });

    it("an empty template value falls back to the default (C6)", () => {
      seedDevenvConfig("[debug]\nconfig_repo_template=\ngitops_repo_template=\n");
      seedGitopsRepo("reqord");
      seedSyncedApp("reqord");
      seedDefaultEnv("reqord");
      // The info.txt URL is the default shape, so the default fallback
      // template must derive 'reqord' — the empty values must not break it.
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(0);
      const file = join(TMP, "root", ".debug", "services-config", "reqord", "debug", "client.rest.json");
      expect(endpointsOf(file)["reqord.audit"]).toBe(`http://localhost:${FIXTURE_PORTS["reqord.audit"]}/`);
    });

    it("a synced repo that fits no template refuses (C4: never guess the app)", () => {
      seedDevenvConfig();
      seedGitopsRepo("reqord");
      const app = seedSyncedApp("reqord");
      // Rewrite the info.txt repository to a non-matching shape.
      writeFileSync(join(app, "info.txt"), "# Configuration extracted: 2026-11-30 00:00:00\n# Repository: https://example.invalid/workinprogress-ai/other-repo.git\n");
      seedDefaultEnv("reqord");
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(2);
      expect(r.out).toContain("does not match the [debug] config_repo_template");
    });

    it("a custom config_repo_template derives the app from a matching repo name", () => {
      seedDevenvConfig("[debug]\nconfig_repo_template=conf.{app}\n");
      seedGitopsRepo("reqord");
      const app = seedSyncedApp("reqord");
      writeFileSync(join(app, "info.txt"), "# Configuration extracted: 2026-11-30 00:00:00\n# Repository: https://example.invalid/workinprogress-ai/conf.reqord.git\n");
      seedDefaultEnv("reqord");
      const r = runToolHere(["reqord.audit"]);
      expect(r.status).toBe(0);
      const file = join(app, "debug", "client.rest.json");
      expect(endpointsOf(file)["reqord.audit"]).toBe(`http://localhost:${FIXTURE_PORTS["reqord.audit"]}/`);
    });
  });
});
