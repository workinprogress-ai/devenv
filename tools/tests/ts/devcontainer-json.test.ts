// Tests for .devcontainer/devcontainer.json: structure, settings and the approved-command allowlist.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generatedAutoApprove, expectedCarrierKeys, flagGuardedEntries } from "../../lib/domain/autoapprove.ts";
import { generatedTierSnapshot, tierSnapshotText } from "../../lib/domain/tier-snapshot.ts";
import { DESCRIPTOR_OUTPUTS, inLockedTree, syncOutput } from "../../lib/domain/descriptor-outputs.ts";
import {
  allCommandDescriptors,
  curatedDescriptors,
  orgDescriptors,
  resolveTier,
} from "../../lib/domain/command-descriptors.ts";

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

// The descriptor-outputs generator, run as a child process (its --check mode is
// read-only; --write is never run against the real tree from a test).
function gen(argv: string[], env: Record<string, string> = {}): { status: number | null; out: string } {
  const r = spawnSync(
    "node",
    [join(ROOT, "tools", "internal", "devenv-generate-descriptor-outputs.ts"), ...argv],
    { encoding: "utf8", env: { ...process.env, ...env } },
  );
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

// The devcontainer.json as plain JSON (full-line // comments dropped).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function devcontainer(expr: (d: any) => unknown): string {
  const raw = readFileSync(join(ROOT, ".devcontainer/devcontainer.json"), "utf8");
  const d = JSON.parse(
    raw.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"),
  );
  const v = expr(d);
  return v === undefined ? "" : String(v);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DC = any;

// ── devcontainer.json ──────────

describe("devcontainer.json", () => {
  it("devcontainer.json parses as JSON once comments are dropped", () => {
    expect(devcontainer((d: DC) => d["name"])).not.toBe("");
  });

  it("no VS Code extension is listed twice", () => {
    const dupes = devcontainer((d: DC) => {
      const exts: string[] = d["customizations"]["vscode"]["extensions"];
      return exts.filter((e, i) => exts.indexOf(e) !== i).sort().join("\n");
    });
    expect(dupes).toBe("");
  });

  it("the base image is pinned to a content digest, not just a moving tag", () => {
    const image = devcontainer((d: DC) => d["image"]);
    expect(image).toMatch(/^mcr\.microsoft\.com\/devcontainers\/base:[a-z0-9.-]+@sha256:[0-9a-f]{64}$/);
  });

  it("every forwarded port is one a configured feature actually serves", () => {
    const unserved = devcontainer((d: DC) =>
      d["forwardPorts"]
        .filter((p: number) => p !== d["features"]["ghcr.io/devcontainers/features/desktop-lite"]["webPort"]
          && p !== d["features"]["ghcr.io/devcontainers/features/desktop-lite"]["vncPort"])
        .join(" "),
    );
    expect(unserved).toBe("");
  });

  it("the desktop is reached in a browser on the documented web port, which is forwarded", () => {
    const forwarded = devcontainer(
      (d: DC) => (d["forwardPorts"] as number[]).includes(d["features"]["ghcr.io/devcontainers/features/desktop-lite"]["webPort"]),
    );
    expect(forwarded).toBe("true");
    expect(readFileSync(join(ROOT, "docs/Dev-container-environment.md"), "utf8"))
      .toContain("localhost:6090");
  });

  it("no script depends on the file command, so nothing needs installing after create", () => {
    const r = spawnSync(
      "grep",
      ["-nE", "\$\(file ", join(ROOT, ".devcontainer/bootstrap.sh"), join(ROOT, "setup"), join(ROOT, ".devcontainer/container-start.sh")],
      { encoding: "utf8" },
    );
    // rc 1 = no match; rc 2 = a path argument does not exist (equally fine —
    // the contract is no match, not "all files exist").
    expect([1, 2]).toContain(r.status);
    expect(devcontainer((d: DC) => "postCreateCommand" in d)).toBe("false");
  });

  it("workspace paths use containerWorkspaceFolder, not a hard-coded folder name", () => {
    const r = spawnSync("grep", ["-n", "/workspaces/", join(ROOT, ".devcontainer/devcontainer.json")], { encoding: "utf8" });
    expect(r.status).toBe(1);
  });

  it("remoteEnv puts the stand-in folder in front of the container's own PATH and drops none of it", () => {
    expect(devcontainer((d: DC) => d["remoteEnv"]["PATH"])).toBe("${containerWorkspaceFolder}/tools/stand-ins:${containerEnv:PATH}");
    expect(devcontainer((d: DC) => "PATH" in d["containerEnv"])).toBe("false");
  });

  it("the container knows its folder on the host, for the restart command after setup", () => {
    expect(devcontainer((d: DC) => d["containerEnv"]["DEVENV_HOST_ROOT"])).toBe("${localWorkspaceFolder}");
  });

  it("terminal auto-approve holds only reviewed, read-only commands (generator ≡ carrier sync)", () => {
    // The allowlist is derived from the descriptor layers + the
    // curated-at-carrier set (shapes the descriptor schema cannot
    // express: the git read grammar regex, coreutils, toolchain info
    // forms). The sync test: the carrier's entries must
    // equal exactly what the generator derives — no drift in either
    // direction. A new tool enters via its descriptor's read-only tier
    // (descriptor PR review is the bar); a new curated-at-carrier entry
    // fails here until CURATED_AT_CARRIER is extended (with the
    // banned-list test still guarding the shapes).
    const actual = devcontainer((d: DC) => {
      const approve = d["customizations"]["vscode"]["settings"]["chat.tools.terminal.autoApprove"];
      return Object.keys(approve).filter((k) => approve[k]).sort().join("\n");
    });
    const expected = expectedCarrierKeys().sort().join("\n");
    expect(actual).toBe(expected);
  });

  it("each --help entry approves exactly '<tool> --help' for one builtin tool, none for the guard's user-only tools", () => {
    const entries = devcontainer((d: DC) => {
      const approve = d["customizations"]["vscode"]["settings"]["chat.tools.terminal.autoApprove"];
      return Object.keys(approve).filter((k) => approve[k] && / --help\$\/$/.test(k)).join("\n");
    }).split("\n");
    const re = (n: string): RegExp | undefined => {
      const e = entries.find((k) => k === `/^${n} --help$/`);
      return e === undefined ? undefined : new RegExp(e.slice(1, e.lastIndexOf("/")));
    };
    for (const c of allCommandDescriptors()) {
      const user = ["devenv-guard-grant", "devenv-guard-unlisted", "devenv-guard-ctl", "devenv-guard-lock"].includes(c.name);
      const r = re(c.name);
      if (user) expect(r, c.name).toBeUndefined();
      else expect(r?.test(`${c.name} --help`), c.name).toBe(true);
    }
    const r = re("issue-get") as RegExp;
    for (const bad of ["issue-get --help --pretty", "issue-get --help; rm -rf x", "issue-get --help && git push", "issue-get", "issue-get -h", "issue-get  --help", "x issue-get --help", "issue-get --help\nrm x", "git-wip --help | sh"]) {
      expect(r.test(bad), bad).toBe(false);
    }
    expect(entries.every((k) => !k.includes("|"))).toBe(true);
  });

  it("a read-only tool that refuses a flag is approved with any arguments except that flag, a newline in an argument included", () => {
    const entries = flagGuardedEntries();
    const lint = entries.find((e) => e.startsWith("/^lint-skills"));
    expect(lint).toBeDefined();
    const re = new RegExp((lint as string).slice(1, (lint as string).lastIndexOf("/")));
    for (const ok of ["lint-skills", "lint-skills /workspaces/ws", "lint-skills --json", "lint-skills --reason x"]) expect(re.test(ok), ok).toBe(true);
    for (const bad of [
      "lint-skills --reset-always-on",
      "lint-skills --reset-always-on --reason x",
      "lint-skills --json --reset-always-on",
      "lint-skills --reset-always-on=1",
      'lint-skills --json "a\nb" --reset-always-on --reason z',
    ]) expect(re.test(bad), bad).toBe(false);
    // The bare name is not approved by any other entry.
    expect(expectedCarrierKeys()).not.toContain("lint-skills");
  });

  it("the generated auto-approve set holds only read-only tiers and never egress", () => {
    // The generation rules asserted at the source: every generated entry
    // must resolve read-only through the tier oracle (in-process — the
    // same resolveTier the CLI calls; 65 CLI spawns ran near the test
    // timeout under full-suite parallel load and flaked once), and no
    // curated egress-bearing command (the curl problem) is present.
    for (const name of generatedAutoApprove()) {
      expect(resolveTier(name)?.tier, `${name} must resolve read-only`).toBe("read-only");
    }
    expect(generatedAutoApprove()).not.toContain("curl");
    expect(generatedAutoApprove()).not.toContain("wget");
  });

  it("no prohibited command or form enters the autoApprove carrier", () => {
    // What keeps a granted call visible: a grant allows a prohibited command, it does not
    // auto-approve it, so the host's approval step still shows each call. That holds only while
    // no prohibited entry or form is a carrier key, exactly or as a prefix, or matched by a
    // carrier regex.
    const keys = expectedCarrierKeys();
    const samples: string[] = [];
    for (const d of [...allCommandDescriptors(), ...curatedDescriptors(), ...orgDescriptors()]) {
      if (d.tier === "prohibited") samples.push(d.name);
      for (const f of d.forms ?? []) {
        if (f.tier === "prohibited") samples.push(`${d.name} ${f.form.split(" ").filter((w) => !w.startsWith("<") && w !== "...").join(" ")}`);
      }
    }
    expect(samples).toContain("az pipelines");
    expect(samples).toContain("git");
    for (const sample of samples) {
      for (const key of keys) {
        const hit = key.startsWith("/") ? new RegExp(key.slice(1, key.lastIndexOf("/"))).test(sample) : sample === key || sample.startsWith(`${key} `);
        expect(hit, `'${sample}' must not be covered by the carrier key ${key}`).toBe(false);
      }
    }
  });

  it("the generated auto-approve set follows org overrides in both directions", () => {
    // The org layer feeds the generator as full replacements: an org-only
    // read-only entry joins the set, and an org override that tightens a
    // lower-layer read-only entry removes it. The fixture runs through
    // the DEVENV_ORG_DESCRIPTORS override — process-local, so it never
    // races the shared tracked org file another test worker reads.
    const scratch = mkdtempSync(join(tmpdir(), "org-autoapprove-"));
    const fixture = join(scratch, "org.yaml");
    writeFileSync(
      fixture,
      [
        "commands:",
        "  - name: helm",
        "    tier: read-only",
        "    note: org fixture — org-only read-only joins",
        "  - name: jq",
        "    tier: mutating",
        "    note: org fixture — tightening a curated read-only",
      ].join("\n"),
    );
    const before = generatedAutoApprove();
    expect(before).not.toContain("helm");
    expect(before).toContain("jq");
    process.env["DEVENV_ORG_DESCRIPTORS"] = fixture;
    try {
      const after = generatedAutoApprove();
      // The org ruling wins the set membership in BOTH directions.
      expect(after).toContain("helm");
      expect(after).not.toContain("jq");
      expect(after.length).toBe(before.length); // +helm, -jq
    } finally {
      delete process.env["DEVENV_ORG_DESCRIPTORS"];
    }
  });

  describe("tier snapshot (tools/guard/tiers.json)", () => {
    const SNAPSHOT = join(ROOT, "tools", "guard", "tiers.json");
    function withEnv(vars: Record<string, string>, fn: () => void): void {
      const prev: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(vars)) {
        prev[k] = process.env[k];
        process.env[k] = v;
      }
      try {
        fn();
      } finally {
        for (const [k, v] of Object.entries(prev)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    }

    // The snapshot is a local output, so a check has to name it.
    const check = (env: Record<string, string>) => gen(["--check", "--only", "tier-snapshot"], env);

    it("is a local output: gitignored after the guard directory is re-included, and the carrier is not", () => {
      const lines = readFileSync(join(ROOT, ".gitignore"), "utf8").split("\n");
      const reinclude = lines.indexOf("!/tools/guard/");
      const ignore = lines.indexOf("/tools/guard/tiers.json");
      expect(reinclude).toBeGreaterThanOrEqual(0);
      expect(ignore).toBeGreaterThan(reinclude);
      const localById = Object.fromEntries(DESCRIPTOR_OUTPUTS.map((o) => [o.id, o.local === true]));
      expect(localById).toEqual({ autoapprove: false, "tier-snapshot": true });
    });

    it("the snapshot this run uses is the generator's own output", () => {
      // The vitest global setup generated it into a temp directory; no suite reads the developer's file.
      const used = process.env["DEVENV_TIER_SNAPSHOT"] ?? "";
      expect(used).not.toBe("");
      expect(used).not.toBe(SNAPSHOT);
      expect(readFileSync(used, "utf8")).toBe(tierSnapshotText());
    });

    it("records a digest of the descriptor layer files, which changes when a layer file changes", () => {
      const digest = generatedTierSnapshot().sourceDigest;
      expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(generatedTierSnapshot().sourceDigest).toBe(digest);
      const scratch = mkdtempSync(join(tmpdir(), "org-digest-"));
      try {
        const fixture = join(scratch, "org.yaml");
        writeFileSync(fixture, "commands: []\n");
        withEnv({ DEVENV_ORG_DESCRIPTORS: fixture }, () => {
          const blank = generatedTierSnapshot().sourceDigest;
          writeFileSync(fixture, "# a comment changes no tier\ncommands: []\n");
          expect(generatedTierSnapshot().sourceDigest).not.toBe(blank);
        });
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("a snapshot built before a layer file changed is stale even when no tier moved", () => {
      const scratch = mkdtempSync(join(tmpdir(), "tier-snapshot-stale-"));
      try {
        const fixture = join(scratch, "org.yaml");
        const file = join(scratch, "tiers.json");
        writeFileSync(fixture, "commands: []\n");
        const env = { DEVENV_ORG_DESCRIPTORS: fixture, DEVENV_TIER_SNAPSHOT: file };
        expect(gen(["--write", "--only", "tier-snapshot"], env).status).toBe(0);
        expect(gen(["--check", "--only", "tier-snapshot"], env).status).toBe(0);
        writeFileSync(fixture, "# comment only\ncommands: []\n");
        const stale = gen(["--check", "--only", "tier-snapshot"], env);
        expect(stale.status).toBe(1);
        expect(stale.out).toContain("stale against the descriptor files");
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("holds one entry per declared name, from the layer that answers for it (no manifests are cloned in the test workspace)", () => {
      const names = new Set([
        ...orgDescriptors().map((d) => d.name),
        ...allCommandDescriptors().map((d) => d.name),
        ...curatedDescriptors().map((d) => d.name),
      ]);
      expect(Object.keys(generatedTierSnapshot().commands).sort()).toEqual([...names].sort());
    });

    it("carries what a resolver needs: tier, route, license, egress, read-only forms and value flags", () => {
      const c = generatedTierSnapshot().commands;
      expect(c["git"]?.tier).toBe("prohibited");
      expect(c["git"]?.layer).toBe("curated");
      expect(c["git"]?.route).toBeUndefined();
      expect(c["gh"]?.route).toContain("wrappers");
      expect(c["git"]?.["read-only-forms"]).toContain("log");
      expect(c["git"]?.valueFlags).toContain("-c");
      expect(c["repo-commit"]?.["restricted-to"]).toEqual(["devenv-commit", "devenv-open-pr", "devenv-delegate"]);
      expect(c["curl"]?.egress).toBe(true);
      expect(c["kube-pod-scale"]?.layer).toBe("builtin");
      // Absent fields are absent, not null or empty.
      expect(Object.keys(c["jq"] ?? {})).toEqual(["tier", "layer"]);
    });

    it("applies the resolver's layer precedence: org over builtin over curated", () => {
      const scratch = mkdtempSync(join(tmpdir(), "org-snapshot-"));
      const fixture = join(scratch, "org.yaml");
      writeFileSync(
        fixture,
        [
          "commands:",
          "  - name: jq",
          "    tier: mutating",
          "  - name: kube-pod-scale",
          "    tier: prohibited",
          "    route: org-scaler",
          "  - name: cloudctl",
          "    tier: prohibited",
          "    route: cloud-wrapper",
        ].join("\n"),
      );
      try {
        withEnv({ DEVENV_ORG_DESCRIPTORS: fixture }, () => {
          const c = generatedTierSnapshot().commands;
          expect(c["jq"]).toEqual({ tier: "mutating", layer: "org" }); // org over curated
          expect(c["kube-pod-scale"]).toEqual({ tier: "prohibited", layer: "org", route: "org-scaler" }); // org over builtin
          expect(c["cloudctl"]?.layer).toBe("org"); // org-only
          expect(c["git"]?.layer).toBe("curated"); // untouched
        });
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("--check passes on a current snapshot and fails, naming the one command, on a stale or missing one", () => {
      const scratch = mkdtempSync(join(tmpdir(), "tier-snapshot-"));
      try {
        const fresh = join(scratch, "fresh.json");
        writeFileSync(fresh, tierSnapshotText());
        const ok = check({ DEVENV_TIER_SNAPSHOT: fresh });
        expect(ok.status, ok.out).toBe(0);
        expect(ok.out).toContain("in sync");
        expect(ok.out).toContain("tier-snapshot:");

        const stale = join(scratch, "stale.json");
        writeFileSync(stale, tierSnapshotText().replace('"tier": "prohibited"', '"tier": "read-only"'));
        const drifted = check({ DEVENV_TIER_SNAPSHOT: stale });
        expect(drifted.status).toBe(1);
        expect(drifted.out).toContain("[tier-snapshot] the tier snapshot is missing, or stale against the descriptor files");
        expect(drifted.out).toContain("node tools/internal/devenv-generate-descriptor-outputs.ts --write");

        const missing = check({ DEVENV_TIER_SNAPSHOT: join(scratch, "absent.json") });
        expect(missing.status).toBe(1);
        expect(missing.out).toContain("the tier snapshot is missing, or stale against the descriptor files");
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("a descriptor file that cannot be read stops the generator with exit 6, never a partial snapshot", () => {
      const scratch = mkdtempSync(join(tmpdir(), "tier-snapshot-broken-"));
      try {
        const broken = join(scratch, "org.yaml");
        writeFileSync(broken, "commands: [ not yaml");
        const r = check({ DEVENV_ORG_DESCRIPTORS: broken, DEVENV_TIER_SNAPSHOT: join(scratch, "x.json") });
        expect(r.status).toBe(6);
        expect(r.out).toContain("unparseable");
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });
  });

  describe("descriptor outputs registry (one generator, every output)", () => {
    const output = (id: string) => {
      const o = DESCRIPTOR_OUTPUTS.find((x) => x.id === id);
      if (o === undefined) throw new Error(`no output ${id}`);
      return o;
    };
    const DC = join(ROOT, ".devcontainer", "devcontainer.json");

    it("registers the autoApprove carrier and the tier snapshot, and nothing is hand-listed elsewhere", () => {
      expect(DESCRIPTOR_OUTPUTS.map((o) => o.id)).toEqual(["autoapprove", "tier-snapshot"]);
    });

    it("every registered output is written with the toolbox lock open, devcontainer.json included", () => {
      for (const o of DESCRIPTOR_OUTPUTS) expect(inLockedTree(o.relPath), o.relPath).toBe(true);
      expect(inLockedTree(".runtime/guard/x.json")).toBe(false);
      expect(inLockedTree("tools-extra/x")).toBe(false);
    });

    it("an output already in sync is never written (a rewritten watched file prompts a container rebuild)", () => {
      const scratch = mkdtempSync(join(tmpdir(), "outputs-nowrite-"));
      try {
        const copy = join(scratch, "devcontainer.json");
        writeFileSync(copy, readFileSync(DC, "utf8"));
        utimesSync(copy, 1000, 1000); // an mtime no write could leave behind
        const r = syncOutput(output("autoapprove"), true, copy);
        expect(r).toEqual({ id: "autoapprove", drift: [], written: false });
        expect(statSync(copy).mtimeMs).toBe(1000 * 1000);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("drift is judged on the content that matters: a missing entry is written back, a formatting-only change is left alone", () => {
      const scratch = mkdtempSync(join(tmpdir(), "outputs-drift-"));
      try {
        const copy = join(scratch, "devcontainer.json");
        const original = readFileSync(DC, "utf8");
        const line = /^(\s*)"jq": true,?$/m;
        expect(original).toMatch(line);

        // Formatting only: same keys, extra spaces before an entry.
        writeFileSync(copy, original.replace(line, (m) => `   ${m}`));
        const formatted = syncOutput(output("autoapprove"), true, copy);
        expect(formatted.drift).toEqual([]);
        expect(formatted.written).toBe(false);

        // A missing entry is reported, and --write restores it.
        writeFileSync(copy, original.replace(new RegExp(line.source + "\\n", "m"), ""));
        const check = syncOutput(output("autoapprove"), false, copy);
        expect(check.drift.join("\n")).toContain("missing from the autoApprove carrier: jq");
        expect(check.written).toBe(false);
        const fixed = syncOutput(output("autoapprove"), true, copy);
        expect(fixed.written).toBe(true);
        expect(syncOutput(output("autoapprove"), false, copy).drift).toEqual([]);
        expect(readFileSync(copy, "utf8")).toContain('"jq": true');
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("a missing snapshot is created by --write and then left alone", () => {
      const scratch = mkdtempSync(join(tmpdir(), "outputs-snapshot-"));
      try {
        const path = join(scratch, "tiers.json");
        const first = syncOutput(output("tier-snapshot"), true, path);
        expect(first.written).toBe(true);
        expect(readFileSync(path, "utf8")).toBe(tierSnapshotText());
        utimesSync(path, 1000, 1000);
        const second = syncOutput(output("tier-snapshot"), true, path);
        expect(second.written).toBe(false);
        expect(statSync(path).mtimeMs).toBe(1000 * 1000);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("--only limits a run to one output and names it in the command to run", () => {
      const scratch = mkdtempSync(join(tmpdir(), "outputs-only-"));
      try {
        const stale = join(scratch, "stale.json");
        writeFileSync(stale, "{}\n");
        const env = { DEVENV_TIER_SNAPSHOT: stale };
        // A plain --check skips the local snapshot: a clean checkout has none.
        const all = gen(["--check"], env);
        expect(all.status, all.out).toBe(0);
        expect(all.out).toContain("skipped local: tier-snapshot");
        const snapshotOnly = gen(["--check", "--only", "tier-snapshot"], env);
        expect(snapshotOnly.status).toBe(1);
        expect(snapshotOnly.out).toContain("--write --only tier-snapshot");
        const carrierOnly = gen(["--check", "--only", "autoapprove"], env);
        expect(carrierOnly.status, carrierOnly.out).toBe(0);
        expect(carrierOnly.out).not.toContain("tier-snapshot");
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("a plain --check passes on a checkout with no snapshot at all", () => {
      const r = gen(["--check"], { DEVENV_TIER_SNAPSHOT: join(tmpdir(), "devenv-no-such-dir", "tiers.json") });
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("skipped local: tier-snapshot");
    });

    it("the guard-snapshot setup step writes the snapshot, leaves a current one alone, and stops on an unreadable layer", () => {
      const scratch = mkdtempSync(join(tmpdir(), "guard-snapshot-step-"));
      try {
        const file = join(scratch, "tiers.json");
        const step = (env: Record<string, string>) =>
          spawnSync("node", [join(ROOT, "tools", "ts", "setup-steps", "guard-snapshot.ts")], {
            encoding: "utf8",
            env: { ...process.env, DEVENV_TIER_SNAPSHOT: file, ...env },
          });
        const first = step({});
        expect(first.status, first.stderr).toBe(0);
        expect(first.stdout).toContain("guard-snapshot: wrote tools/guard/tiers.json");
        expect(readFileSync(file, "utf8")).toBe(tierSnapshotText());
        utimesSync(file, 1000, 1000);
        const second = step({});
        expect(second.status).toBe(0);
        expect(second.stdout).toContain("unchanged");
        expect(statSync(file).mtimeMs).toBe(1000 * 1000);
        const broken = join(scratch, "org.yaml");
        writeFileSync(broken, "commands: [ not yaml");
        const bad = step({ DEVENV_ORG_DESCRIPTORS: broken });
        expect(bad.status).toBe(1);
        expect(bad.stderr).toContain("a descriptor layer cannot be read");
        expect(statSync(file).mtimeMs).toBe(1000 * 1000);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("misuse exits 2: no mode, both modes, an unknown output", () => {
      expect(gen([]).status).toBe(2);
      expect(gen(["--check", "--write"]).status).toBe(2);
      const unknown = gen(["--check", "--only", "nope"]);
      expect(unknown.status).toBe(2);
      expect(unknown.out).toContain("autoapprove, tier-snapshot");
    });
  });

  it("the k9s carrier exclusion is the pending org ruling, not a default", () => {
    // k9s is curated read-only (the census-gap loop's first live entry) —
    // the generation rules WOULD auto-allow it, but the org has not ruled
    // on interactive TUI entries in the carrier. The exclusion keeps it
    // prompt-gated; this test pins the deferral so a future regeneration
    // cannot silently flip it. Ruling k9s in = remove the exclusion AND
    // this test together.
    expect(generatedAutoApprove()).not.toContain("k9s");
  });

  it("terminal auto-approve does not include test runners, repo cloning or environment dumps", () => {
    const banned = ["bats", "run-tests", "bash run-tests", "git-repo", "env", "printenv", "docker inspect", "docker logs", "find", "awk", "sort", "ps", "git branch", "dotnet build", "dotnet restore"];
    const present = devcontainer((d: DC) => {
      const approve = d["customizations"]["vscode"]["settings"]["chat.tools.terminal.autoApprove"];
      return Object.keys(approve).filter((k) => banned.includes(k)).join(" ");
    });
    expect(present).toBe("");
  });

  it("the git inspection approval admits only fixed read forms, and quoting, continuations and output flags cannot get through", () => {
    const re = devcontainer((d: DC) => {
      const approve = d["customizations"]["vscode"]["settings"]["chat.tools.terminal.autoApprove"];
      const keys = Object.keys(approve).filter((k) => approve[k]);
      return keys.filter((k) => k.startsWith("/^git "))[0]!.slice(1, -1);
    });
    const ok = [
      "git diff", "git diff --stat HEAD~1", "git diff --name-only HEAD..origin/master",
      "git show HEAD:tools/x.sh", "git log --oneline -n 5", "git log -5 --stat",
      "git diff-tree --name-only -r HEAD", "git diff HEAD -- docs/Forking.md",
      "git log --max-count=3 origin/master", "git diff HEAD..origin/master",
      "git diff HEAD~3..HEAD -- ./tools/x.sh", "git show origin/master:docs/a..b.md",
    ];
    for (const c of ok) {
      const r = spawnSync("python3", ["-c", "import re,sys; sys.exit(0 if re.fullmatch(sys.argv[1], sys.argv[2]) else 1)", re, c], { encoding: "utf8" });
      expect(r.status, `should be approved: ${c}`).toBe(0);
    }
    const bad = [
      "git diff --output=/tmp/x", "git diff --output /tmp/x", "git log -p --output=x",
      "git show --output x HEAD", "git diff --out''put=q.txt", 'git diff --ou"tput"=x',
      "git diff --ext-diff", "git show --textconv HEAD:f", "git diff \\\n--output=/tmp/x",
      "git diff\n--output=/tmp/x", "git diff; rm -rf x", "git diff && touch x",
      "git diff $(touch x)", "git diff `touch x`", "git diff | tee x", "git diff > x",
      "git diff --no-index /etc/passwd /dev/null", "git branch -D x",
      "git symbolic-ref HEAD refs/heads/x", "git -c core.pager=x diff",
      "git diff ../../etc/hostname ../../etc/hosts", "git diff -- ../../etc/hostname ../../etc/hosts",
      "git diff ..", "git diff a/../../b c", "git diff ../a ../b", "git log -p -- docs/../../x",
    ];
    for (const c of bad) {
      const r = spawnSync("python3", ["-c", "import re,sys; sys.exit(0 if re.fullmatch(sys.argv[1], sys.argv[2]) else 1)", re, c], { encoding: "utf8" });
      expect(r.status, `must not be approved: ${c}`).not.toBe(0);
    }
  });
});
