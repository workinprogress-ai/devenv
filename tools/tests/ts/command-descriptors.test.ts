// Tests for the command-descriptors sidecar: reader vocabulary, the
// ceiling rule and read-only-forms demotion, unknown-name contract, full
// coverage of every depth-1 tools/ executable (merge-blocking on gaps),
// the CLI surface (lookup, effective tier with ARGS, --list, unknown exit),
// and the org layer (cascade order, full-replacement semantics, validation
// isolation, empty-layer equivalence).
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  COMMAND_TIERS,
  allCommandDescriptors,
  commandDescriptor,
  commandTier,
  effectiveTier,
  resolveTier,
  orgDescriptors,
  curatedDescriptors,
  manifestCollisions,
  DescriptorReaderError,
} from "../../lib/domain/command-descriptors.ts";
import { scanCorpus, SHELL_BUILTINS } from "../../lib/policy/guard-inventory.ts";

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const TOOLS = join(ROOT, "tools");

// Depth-1 entries that are not commands. Directories only — every
// depth-1 FILE is a shipped executable and must be declared (the
// both-directions coverage below enforces it; `setup` the file is declared
// as prohibited, not excluded).
const NON_COMMAND_DIRS = new Set([
  "cache",
  "config",
  "custom",
  "fork",
  "git-hooks",
  "guard",
  "internal",
  "lib",
  "node_modules",
  "other",
  "templates",
  "tests",
  "ts",
]);

// Dotfiles are editor or machine-local droppings (the stub directory is gitignored), never commands.
function shippedCommands(): string[] {
  return readdirSync(TOOLS).filter((f) => !NON_COMMAND_DIRS.has(f) && !f.startsWith("."));
}

describe("command-descriptors reader", () => {
  it("resolves declared commands to their tiers", () => {
    expect(commandTier("kube-pod-delete")).toBe("destructive");
    expect(commandTier("kube-list-pods")).toBe("read-only");
    expect(commandTier("terraform-plan")).toBe("read-only");
    expect(commandTier("repo-commit")).toBe("restricted");
    expect(commandTier("repo-scratchpad")).toBe("restricted");
    expect(commandTier("install-extras")).toBe("mutating");
    expect(commandTier("setup")).toBe("prohibited");
    expect(commandTier("git-wip")).toBe("prohibited");
    expect(commandTier("git-repo")).toBe("mutating");
  });

  it("returns null for undeclared names — unknown is never a default tier", () => {
    expect(commandDescriptor("definitely-not-a-command")).toBeNull();
    expect(commandTier("")).toBeNull();
  });

  it("declares only vocabulary tiers", () => {
    for (const c of allCommandDescriptors()) {
      expect(COMMAND_TIERS).toContain(c.tier);
    }
  });

  it("FULL COVERAGE: every depth-1 tools/ executable is declared", () => {
    const declared = new Set(allCommandDescriptors().map((c) => c.name));
    for (const cmd of shippedCommands()) {
      expect(declared.has(cmd), `${cmd} missing from builtin-command-descriptors.yaml`).toBe(true);
    }
  });

  it("NO PHANTOMS: every declaration matches a shipped executable", () => {
    const shipped = new Set(shippedCommands());
    for (const c of allCommandDescriptors()) {
      expect(shipped.has(c.name), `${c.name} declared but not shipped in tools/`).toBe(true);
    }
  });

  it("every builtin tool has a one-line summary", () => {
    const missing = allCommandDescriptors()
      .filter((d) => d.source === "provider" && (typeof d.summary !== "string" || d.summary.trim() === "" || d.summary.includes("\n")))
      .map((d) => d.name);
    expect(missing).toEqual([]);
  });

  it("bare-call is declared only as mutating, and only where the tier is not read-only", () => {
    const declared = allCommandDescriptors().filter((d) => d["bare-call"] !== undefined);
    for (const d of declared) {
      expect(d["bare-call"], d.name).toBe("mutating");
      expect(d.tier, d.name).not.toBe("read-only");
    }
  });

  it("has no duplicate declarations", () => {
    const names = allCommandDescriptors().map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("effective tier (ceiling rule)", () => {
  it("demotes to read-only only on a provider-declared form", () => {
    expect(effectiveTier("issue-create-batch", ["--dry-run", "issues.yaml"])).toBe("read-only");
    expect(effectiveTier("issue-create-batch", ["--create", "issues.yaml"])).toBe("mutating");
  });

  it("never promotes: a read-only form on a read-only command stays read-only", () => {
    expect(effectiveTier("kube-list-pods", ["-n", "services"])).toBe("read-only");
  });

  it("undeclared commands are unknown regardless of args", () => {
    expect(effectiveTier("no-such-command", ["--dry-run"])).toBeNull();
  });

  it("read-only-forms is a flag list; non-flag entries never match bare args", () => {
    // artifact-header formerly carried "--field" + a non-flag form; the
    // flag-presence demotion was unsound with co-present --stamp (round-1
    // F1) — the entry is gone and the ceiling is conservative-correct.
    expect(effectiveTier("artifact-header", ["--field", "doc_id", "plan.md"])).toBe("mutating");
    expect(effectiveTier("artifact-header", ["--stamp", "plan.md"])).toBe("mutating");
  });

  it("prohibited never demotes on flags — a routing wall, not a danger grade", () => {
    expect(effectiveTier("setup", ["devenvrc"])).toBe("prohibited");
    expect(effectiveTier("git-wip", ["some-args"])).toBe("prohibited");
  });

  it("command-vs-caller: restricted requires a license; route belongs on prohibited", () => {
    // A restricted entry without restricted-to is schema-invalid: the
    // entry is skipped (unknown), never silently re-read as anything.
    const restrictedNoLicense = (d: { name: string; tier: string }): boolean => {
      return d.tier === "restricted" && !Array.isArray((d as { "restricted-to"?: string[] })["restricted-to"]);
    };
    // The shipped file's entries all satisfy the model (the reader's
    // isValidDescriptor enforces it; the audit asserts the invariant).
    for (const d of allCommandDescriptors()) {
      expect(restrictedNoLicense(d as unknown as { name: string; tier: string }), `${d.name} restricted without license`).toBe(false);
      if (d.tier !== "prohibited" && d.tier !== "restricted") {
        expect(d.route, `${d.name} route on wrong tier`).toBeUndefined();
        expect(d["restricted-to"], `${d.name} license on wrong tier`).toBeUndefined();
      }
    }
  });

  it("resolveTier carries the license and the route when declared", () => {
    // git-wip is prohibited with no route: the answer carries no route.
    const wip = resolveTier("git-wip", []);
    expect(wip?.tier).toBe("prohibited");
    expect(wip?.route).toBeUndefined();
    // setup likewise.
    const setup = resolveTier("setup", []);
    expect(setup?.tier).toBe("prohibited");
    expect(setup?.license).toBeUndefined();
  });
});

describe("command-tier CLI", () => {
  it("the curated read grammar is verb-honest: mutating verbs never demote (round-8 B1)", () => {
    // gh's mixed-verb families demote only at verb+object grain: view/list
    // are read-only; close/merge/api stay prohibited with their routes.
    expect(resolveTier("gh", ["issue", "view", "42"])?.tier).toBe("read-only");
    expect(resolveTier("gh", ["pr", "list"])?.tier).toBe("read-only");
    expect(resolveTier("gh", ["issue", "close", "42"])?.tier).toBe("prohibited");
    expect(resolveTier("gh", ["pr", "merge", "7"])?.tier).toBe("prohibited");
    expect(resolveTier("gh", ["api", "user"])?.tier).toBe("prohibited");
    // kubectl config is excluded from the grammar (delete-context mutates
    // the kubeconfig; kube-set-context is the wrapper).
    expect(resolveTier("kubectl", ["config", "get-contexts"])?.tier).toBe("prohibited");
    expect(resolveTier("kubectl", ["get", "pods"])?.tier).toBe("read-only");
  });

  it("curated valueFlags: a flag's value never masquerades as the subcommand (round-8 B2)", () => {
    // -n logs consumed the namespace slot; 'delete' is the subcommand —
    // prohibited, NOT demoted by the 'logs' value.
    expect(resolveTier("kubectl", ["-n", "logs", "delete", "pod/x"])?.tier).toBe("prohibited");
    // The same shape with a real read verb still demotes (the value is
    // skipped, 'get' matches).
    expect(resolveTier("kubectl", ["-n", "logs", "get", "pods"])?.tier).toBe("read-only");
    // git -C <dir> push: the dir value must not count as 'status'-like.
    expect(resolveTier("git", ["-C", "status", "push"])?.tier).toBe("prohibited");
    expect(resolveTier("git", ["-C", "some-repo", "status"])?.tier).toBe("read-only");
  });

  it("git global options that take a value never demote a mutation (reader hardening)", () => {
    // Each of these takes a separate value in real git. Before the fix, the
    // value (`log`) was read as the subcommand and demoted the call to
    // read-only while git ran `push`. The twin assertion proves the value is
    // skipped, not the whole form refused.
    for (const flag of [
      "-C",
      "-c",
      "--git-dir",
      "--work-tree",
      "--namespace",
      "--super-prefix",
      "--config-env",
      "--attr-source",
    ]) {
      expect(resolveTier("git", [flag, "log", "push"])?.tier, `${flag} log push`).toBe("prohibited");
      expect(resolveTier("git", [flag, "x", "log"])?.tier, `${flag} x log`).toBe("read-only");
    }
    // The `=` spelling is one argument and never reaches the subcommand slot.
    expect(resolveTier("git", ["--namespace=log", "push"])?.tier).toBe("prohibited");
    expect(resolveTier("git", ["--namespace=log", "log"])?.tier).toBe("read-only");
  });

  it("gh -R <repo> is parsed: the repo value is not a verb word", () => {
    expect(resolveTier("gh", ["-R", "owner/repo", "issue", "view", "5"])?.tier).toBe("read-only");
    expect(resolveTier("gh", ["--repo", "owner/repo", "pr", "list"])?.tier).toBe("read-only");
    expect(resolveTier("gh", ["issue", "view", "-R", "owner/repo", "5"])?.tier).toBe("read-only");
    // A mutating verb with the same flag stays prohibited.
    expect(resolveTier("gh", ["-R", "owner/repo", "issue", "close", "5"])?.tier).toBe("prohibited");
    // A repo value shaped like a read verb never completes a form.
    expect(resolveTier("gh", ["-R", "issue", "close", "view"])?.tier).toBe("prohibited");
  });

  describe("git read forms (curated, closed flag sets)", () => {
    const tier = (...args: string[]) => resolveTier("git", args)?.tier;

    it("declares the reads real sessions use, with and without global options", () => {
      const reads: string[][] = [
        ["ls-tree", "HEAD"],
        ["check-ignore", "-v", "x"],
        ["rev-list", "--count", "HEAD"],
        ["cat-file", "-p", "HEAD"],
        ["for-each-ref", "--format=%(refname)"],
        ["ls-remote", "--tags", "origin"],
        ["grep", "-n", "needle"],
        ["range-diff", "a...b"],
        ["cherry", "-v", "main"],
        ["remote", "get-url", "origin"],
        ["remote"],
        ["remote", "-v"],
        ["stash", "list"],
        ["worktree", "list", "--porcelain"],
        ["reflog", "show", "master"],
        ["config", "--get", "core.hooksPath"],
        ["config", "--global", "--get", "core.editor"],
        ["clean", "-n", "-d"],
        ["clean", "--dry-run"],
        ["apply", "--check", "p.patch"],
        ["apply", "--check", "-v", "p.patch"],
        ["apply", "--cached", "--check", "p.patch"],
        ["branch"],
        ["branch", "--show-current"],
        ["branch", "-a"],
        ["branch", "-r"],
        ["branch", "-r", "--contains", "abc"],
        ["branch", "--contains", "abc", "--format=%(refname)"],
        ["branch", "-a", "--list", "feat/*"],
        ["branch", "--list"],
        ["tag"],
        ["tag", "-l", "v1.*"],
        ["tag", "--sort=-v:refname"],
        ["tag", "--contains", "HEAD"],
        ["hash-object", "file.md"],
        ["hash-object", "--stdin"],
        ["symbolic-ref", "--short", "HEAD"],
        ["symbolic-ref", "HEAD"],
      ];
      for (const r of reads) {
        expect(tier(...r), r.join(" ")).toBe("read-only");
        // A global option before the subcommand changes nothing.
        expect(tier("-C", "somewhere", ...r), `-C somewhere ${r.join(" ")}`).toBe("read-only");
      }
    });

    it("never demotes a write that shares a subcommand with a declared read", () => {
      // Each of these is a real mutation reachable through a subcommand that
      // also has a read form; the closed flag set or the arity refuses it.
      const writes: string[][] = [
        ["branch", "newname"],
        ["branch", "-d", "old"],
        ["branch", "-r", "-d", "origin/x"],
        ["branch", "-a", "newname"],
        ["branch", "-m", "a", "b"],
        ["branch", "-c", "a", "b"],
        ["branch", "--list", "-d", "x"],
        ["branch", "--contains", "abc", "-D", "x"],
        ["remote", "add", "x", "url"],
        ["remote", "-v", "add", "x", "url"],
        ["remote", "remove", "x"],
        ["apply"],
        ["apply", "p.patch"],
        ["apply", "--cached", "p.patch"],
        ["apply", "--index", "p.patch"],
        ["apply", "--check", "--index", "-3", "p.patch"],
        ["config", "core.hooksPath", "/dev/null"],
        ["config", "--add", "a.b", "c"],
        ["config", "--get", "--unset", "a.b"],
        ["clean", "-f"],
        ["clean", "-n", "-f"],
        ["clean", "-fd"],
        ["hash-object", "-w", "file.md"],
        ["hash-object", "--stdin", "-w"],
        ["symbolic-ref", "HEAD", "refs/heads/x"],
        ["symbolic-ref", "--short", "HEAD", "refs/heads/x"],
        ["symbolic-ref", "--delete", "HEAD"],
        ["tag", "newtag"],
        ["tag", "-d", "old"],
        ["tag", "-l", "-d", "old"],
        ["tag", "--sort=x", "newtag"],
        ["tag", "-a", "-m", "m", "v1"],
        ["reflog", "expire", "--all"],
        ["reflog", "delete", "HEAD@{0}"],
        ["stash"],
        ["stash", "drop"],
        ["worktree", "add", "../x"],
        ["push"],
        ["commit", "-m", "x"],
        ["fetch"],
      ];
      for (const w of writes) {
        expect(tier(...w), w.join(" ")).toBe("prohibited");
        expect(tier("-c", "log", ...w), `-c log ${w.join(" ")}`).toBe("prohibited");
      }
    });

    it("an attached or `=` value never smuggles a flag past the closed set", () => {
      expect(tier("branch", "--list", "--delete=x")).toBe("prohibited");
      expect(tier("branch", "-a", "-d=x")).toBe("prohibited");
      expect(tier("tag", "--list", "--sort=x")).toBe("read-only");
      expect(tier("tag", "--list", "--force")).toBe("prohibited");
    });

    it("everything after -- is positional", () => {
      expect(tier("branch", "--", "-d")).toBe("prohibited");
      expect(tier("branch", "--list", "--", "-d")).toBe("read-only");
    });

    it("every declared form is valid: the git entry resolves instead of failing as a reader fault", () => {
      const git = curatedDescriptors().find((d) => d.name === "git");
      expect(git?.["read-only-forms"]?.length).toBeGreaterThan(30);
      expect(() => resolveTier("git", ["status"])).not.toThrow();
    });
  });

  function run(argv: string[]): { status: number | null; out: string } {
    const r = spawnSync("node", [join(TOOLS, "ts", "command-tier.ts"), ...argv], {
      encoding: "utf8",
    });
    return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
  }

  it("prints the tier with provenance for a known command", () => {
    const r = run(["kube-pod-scale"]);
    expect(r.status).toBe(0);
    expect(r.out.trim()).toMatch(/^mutating\tbuiltin\tkube-pod-scale\tsummary: Scale the one deployment/);
  });

  it("ends a builtin answer with the tool's summary, and with bare-call when the tool declares it", () => {
    const plain = run(["kube-pod-scale"]).out.trim().split("\t");
    expect(plain.slice(0, 3)).toEqual(["mutating", "builtin", "kube-pod-scale"]);
    expect(plain.at(-1)).toMatch(/^summary: \S/);
    expect(plain.some((c) => c.startsWith("bare-call"))).toBe(false);
    const declared = allCommandDescriptors().find((d) => d["bare-call"] === "mutating");
    expect(declared).toBeDefined();
    const cols = run([declared?.name ?? ""]).out.trim().split("\t");
    expect(cols.at(-1)).toBe("bare-call: mutating");
    expect(cols.at(-2)).toMatch(/^summary: \S/);
  });

  it("resolves the effective tier for an invocation via -- ARGS", () => {
    const r = run(["issue-create-batch", "--", "--dry-run", "manifest.yaml"]);
    expect(r.status).toBe(0);
    expect(r.out.trim()).toMatch(/^read-only\tbuiltin\tissue-create-batch\tsummary: /);
    const r2 = run(["issue-create-batch", "--", "--create", "manifest.yaml"]);
    expect(r2.status).toBe(0);
    expect(r2.out.trim()).toMatch(/^mutating\tbuiltin\tissue-create-batch\tsummary: /);
  });

  it("a bare flag without -- is parser-rejected and surfaced (never silently demoted)", () => {
    // The strict parser rejects unknown flags (exit 2, --help hint) — the
    // bare-flag form of an invocation must be refused loudly, never
    // silently ignored into the ceiling lookup.
    const r = run(["issue-create-batch", "--dry-run"]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("Unknown option");
  });

  it("two extra positionals without -- is usage confusion (exit 2), surfaced", () => {
    const r = run(["issue-create-batch", "alpha", "beta"]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("-- ARGS");
  });

  it("exits 1 with the scope rule for unknown names", () => {
    const r = run(["no-such-command"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("not declared");
    expect(r.out).toContain(".devenv/manifest.yaml");
  });

  it("prints egress for a network-bearing command", () => {
    const r = run(["curl"]);
    expect(r.status).toBe(0);
    expect(r.out.trim()).toBe("mutating\tcurated\tcurl\tegress");
  });

  it("declares logcli as a read-only, egress-marked curated command", () => {
    const r = run(["logcli"]);
    expect(r.status).toBe(0);
    expect(r.out.trim()).toBe("read-only\tcurated\tlogcli\tegress");
    const form = run(["logcli", "--", "query", "{app=\"x\"}"]);
    expect(form.out.trim()).toBe("read-only\tcurated\tlogcli\tegress");
  });

  it("a reader failure exits 6, distinct from unknown (exit 1)", () => {
    const scratch = mkdtempSync(join(tmpdir(), "tier-reader-"));
    try {
      const broken = join(scratch, "org.yaml");
      writeFileSync(broken, "commands:\n  - name: git\n    tier: nonsense\n");
      const r = spawnSync("node", [join(TOOLS, "ts", "command-tier.ts"), "git", "--", "status"], {
        encoding: "utf8",
        env: { ...process.env, DEVENV_ORG_DESCRIPTORS: broken },
      });
      expect(r.status).toBe(6);
      expect(r.stderr).toContain("outside the vocabulary");
      const unknown = run(["no-such-command"]);
      expect(unknown.status).toBe(1);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("--list gives every builtin tool its one-line summary as the fifth column", () => {
    const rows = run(["--list"]).out.trim().split("\n").map((l) => l.split("\t"));
    for (const d of allCommandDescriptors()) {
      const row = rows.find((r) => r[1] === d.name && r[2] === "builtin");
      expect(row?.[4], d.name).toBe(d.summary);
    }
  });

  it("lists every declaration from both layers as tier<TAB>command<TAB>source", () => {
    const r = run(["--list"]);
    expect(r.status).toBe(0);
    const lines = r.out.trim().split("\n");
    // At minimum every devenv declaration is present; the manifest layer
    // contributes fixtures only when a repos root is resolvable in this
    // environment (DEVENV_ROOT set) — the count floor is the devenv layer.
    expect(lines.length).toBeGreaterThanOrEqual(allCommandDescriptors().length);
    for (const line of lines) {
      const [tier, , source] = line.split("\t");
      expect(COMMAND_TIERS).toContain(tier as (typeof COMMAND_TIERS)[number]);
      expect(source?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("exits 2 (usage) when no NAME and no --list", () => {
    const r = run([]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("missing NAME");
  });
});

// ── the org layer (Phase 5.6) ──────────
// The org file is a tracked workspace file; these tests swap its content
// The org fixtures run through the DEVENV_ORG_DESCRIPTORS path override
// (the same seam devcontainer-json.test.ts uses): a process-local temp
// file, never the shared tracked org-command-descriptors.yaml — writing
// the tracked file mid-suite raced parallel workers reading it (the
// sync assertion computing expectedCarrierKeys from disk). The pristine
// file is BLANK upstream (commands: []) — the empty-layer equivalence
// test asserts exactly that state.

const ORG_PATH = join(TOOLS, "config", "org-command-descriptors.yaml");
const ORG_PRISTINE = readFileSync(ORG_PATH, "utf8");

function withOrg(yaml: string, fn: () => void): void {
  const scratch = mkdtempSync(join(tmpdir(), "org-cascade-"));
  const fixture = join(scratch, "org.yaml");
  writeFileSync(fixture, yaml);
  const prev = process.env["DEVENV_ORG_DESCRIPTORS"];
  process.env["DEVENV_ORG_DESCRIPTORS"] = fixture;
  try {
    fn();
  } finally {
    if (prev !== undefined) process.env["DEVENV_ORG_DESCRIPTORS"] = prev;
    else delete process.env["DEVENV_ORG_DESCRIPTORS"];
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe("org layer (cascade + replacement semantics)", () => {
  it("the pristine upstream org file is blank — the layer is empty by default", () => {
    expect(ORG_PRISTINE.trim().endsWith("commands: []")).toBe(true);
    expect(orgDescriptors()).toEqual([]);
  });

  it("an empty org layer changes nothing: every resolution passes through to the lower layers", () => {
    // The 5.5 behavior, byte-for-byte: builtin answers for its own, curated
    // for the machine surface, and the source column never says "org".
    expect(resolveTier("repo-commit")).toEqual({
      tier: "restricted",
      source: "builtin",
      matched: "repo-commit",
      license: ["devenv-commit"],
    });
    expect(resolveTier("curl")?.source).toBe("curated");
    expect(resolveTier("docker-restart")?.source).toBe("builtin");
  });

  it("org outranks builtin: an override is a full replacement, no field merge", () => {
    withOrg(
      `
commands:
  - name: docker-restart
    tier: prohibited
    route: "the org's own restart runbook"
  - name: repo-stage
    tier: mutating
`,
      () => {
        // prohibited+route replaces the builtin mutating entry wholesale.
        const d = resolveTier("docker-restart");
        expect(d?.tier).toBe("prohibited");
        expect(d?.source).toBe("org");
        expect(d?.route).toBe("the org's own restart runbook");
        // A restricted entry replaced by mutating carries NO license —
        // the org entry is the complete statement, never a patch.
        const s = resolveTier("repo-stage");
        expect(s).toEqual({ tier: "mutating", source: "org", matched: "repo-stage" });
        // The sibling restricted entry is untouched (no spillover).
        expect(resolveTier("repo-commit")?.source).toBe("builtin");
      },
    );
  });

  it("org outranks curated and declares org-only commands (the az class)", () => {
    withOrg(
      `
commands:
  - name: docker
    tier: prohibited
    route: "org container policy"
  - name: az
    tier: mutating
    egress: true
    note: org-specific CLI (fixture)
`,
      () => {
        const d = resolveTier("docker");
        expect(d?.tier).toBe("prohibited");
        expect(d?.source).toBe("org");
        // The git read grammar still works — the curated entry is shadowed
        // for `docker` only, not for anything else.
        expect(resolveTier("git", ["log"])?.tier).toBe("read-only");
        // An org-only command resolves from the org layer with egress.
        const a = resolveTier("az");
        expect(a).toEqual({ tier: "mutating", source: "org", matched: "az", egress: true });
      },
    );
  });

  it("org entries demote on both grammars: flags on a mutating ceiling, subcommands on a prohibited ceiling", () => {
    withOrg(
      `
commands:
  - name: orgtool
    tier: mutating
    read-only-forms: ["--report"]
  - name: orgclosed
    tier: prohibited
    route: "orgtool"
    read-only-forms: ["read"]
`,
      () => {
        expect(resolveTier("orgtool", ["--report"])?.tier).toBe("read-only");
        expect(resolveTier("orgtool", ["--mutate"])?.tier).toBe("mutating");
        // The read grammar demotes the prohibited ceiling; a non-read
        // subcommand keeps the ceiling and the route.
        expect(resolveTier("orgclosed", ["read"])?.tier).toBe("read-only");
        expect(resolveTier("orgclosed", ["read"])?.route).toBeUndefined();
        const closed = resolveTier("orgclosed", ["write"]);
        expect(closed?.tier).toBe("prohibited");
        expect(closed?.route).toBe("orgtool");
      },
    );
  });

  it("org entries carry licenses like any restricted declaration", () => {
    withOrg(
      `
commands:
  - name: orgtool
    tier: restricted
    restricted-to: [devenv-operate]
`,
      () => {
        const r = resolveTier("orgtool");
        expect(r?.tier).toBe("restricted");
        expect(r?.source).toBe("org");
        expect(r?.license).toEqual(["devenv-operate"]);
      },
    );
  });

  it("an invalid org entry fails its own lookup — never absent, never a fall-through", () => {
    withOrg(
      `
commands:
  - name: unlicensed
    tier: restricted
  - name: misrouted
    tier: read-only
    route: "x"
  - name: overlicensed
    tier: prohibited
    restricted-to: [skill]
`,
      () => {
        expect(orgDescriptors().find((d) => d.name === "unlicensed")).toBeUndefined();
        for (const n of ["unlicensed", "misrouted", "overlicensed"]) {
          expect(() => resolveTier(n)).toThrow(DescriptorReaderError);
        }
        // Isolation: the broken entries poison only their own names.
        expect(resolveTier("git")?.tier).toBe("prohibited");
      },
    );
  });

  it("a broken org override of a curated command never resolves through the curated entry", () => {
    // The bypass this closes: an invalid org entry for `git` was dropped, so
    // the lookup fell through to the curated entry — a weaker answer than the
    // org intended (here the org meant to forbid git outright).
    withOrg(
      `
commands:
  - name: git
    tier: prohibitted
`,
      () => {
        expect(() => resolveTier("git", ["status"])).toThrow(/outside the vocabulary/);
      },
    );
  });

  it("a tier word outside the vocabulary is invalid in every layer", () => {
    withOrg(
      `
commands:
  - name: typo-tier
    tier: Read-Only
`,
      () => {
        expect(() => resolveTier("typo-tier")).toThrow(/outside the vocabulary/);
      },
    );
  });

  it("non-list shapes are invalid entries, not crashes", () => {
    withOrg(
      `
commands:
  - name: bad-forms
    tier: mutating
    read-only-forms: "--dry-run"
  - name: bad-flags
    tier: prohibited
    valueFlags: [1, 2]
`,
      () => {
        expect(() => resolveTier("bad-forms")).toThrow(/list of strings/);
        expect(() => resolveTier("bad-flags")).toThrow(/list of strings/);
      },
    );
  });

  it("a malformed org file is a reader failure for every lookup, not an empty layer", () => {
    withOrg("commands: [ this is not yaml content", () => {
      expect(() => orgDescriptors()).toThrow(DescriptorReaderError);
      expect(() => resolveTier("anything-at-all")).toThrow(/unparseable/);
      // Even a command the curated layer declares: no layer answers around a broken one.
      expect(() => resolveTier("git", ["status"])).toThrow(DescriptorReaderError);
    });
  });

  it("a file without a commands list, or an entry without a name, is a reader failure", () => {
    withOrg("# only a comment\n", () => {
      expect(() => resolveTier("git")).toThrow(/no 'commands' list/);
    });
    withOrg("commands:\n  - tier: mutating\n", () => {
      expect(() => resolveTier("git")).toThrow(/without a name/);
    });
  });

  it("an unreadable org file (not merely absent) is a reader failure", () => {
    const prev = process.env["DEVENV_ORG_DESCRIPTORS"];
    process.env["DEVENV_ORG_DESCRIPTORS"] = tmpdir(); // a directory: EISDIR on read
    try {
      expect(() => resolveTier("git")).toThrow(/cannot read/);
    } finally {
      if (prev !== undefined) process.env["DEVENV_ORG_DESCRIPTORS"] = prev;
      else delete process.env["DEVENV_ORG_DESCRIPTORS"];
    }
  });

  it("an absent org file is still an empty layer (a fork need not ship one)", () => {
    const prev = process.env["DEVENV_ORG_DESCRIPTORS"];
    process.env["DEVENV_ORG_DESCRIPTORS"] = join(tmpdir(), "no-such-org-file.yaml");
    try {
      expect(resolveTier("git", ["status"])?.tier).toBe("read-only");
    } finally {
      if (prev !== undefined) process.env["DEVENV_ORG_DESCRIPTORS"] = prev;
      else delete process.env["DEVENV_ORG_DESCRIPTORS"];
    }
  });

  it("org entries use the same closed read-form grammar as the curated layer", () => {
    withOrg(
      `
commands:
  - name: cloudctl
    tier: prohibited
    route: "cloud-wrapper"
    valueFlags: ["--profile"]
    read-only-forms:
      - "list"
      - "instance describe"
      - "config get [--output] ..."
`,
      () => {
        const t = (...a: string[]) => resolveTier("cloudctl", a)?.tier;
        expect(t("list", "--all")).toBe("read-only");
        expect(t("--profile", "list", "list")).toBe("read-only");
        expect(t("--profile", "list", "delete", "x")).toBe("prohibited");
        expect(t("instance", "describe", "i-1")).toBe("read-only");
        expect(t("config", "get", "--output=json", "k")).toBe("read-only");
        expect(t("config", "get", "--force", "k")).toBe("prohibited");
        expect(t("config", "set", "k", "v")).toBe("prohibited");
      },
    );
  });

  it("a malformed read form is an invalid entry: a form must start with a subcommand word", () => {
    for (const [form, reason] of [
      ["--dry-run", /start with a subcommand word/],
      ["[-v]", /start with a subcommand word/],
      ["branch ... -a", /'\.\.\.' must be the last word/],
      ["branch -a log", /literal word 'log' after a flag/],
      ["branch <arg", /unrecognized word/],
      ["branch [--a", /unrecognized word/],
    ] as const) {
      withOrg(
        `
commands:
  - name: badform
    tier: prohibited
    read-only-forms: ["${form}"]
`,
        () => {
          expect(() => resolveTier("badform"), form).toThrow(reason);
        },
      );
    }
  });

  it("manifest collisions are inert inventory, never shadowed answers", () => {
    // Fixture: a temp repos root whose manifest declares a name the
    // builtin layer already declares. The workspace layer wins every
    // lookup (the PATH-rule analogy); the inventory surface reports the
    // inert entry instead of letting it silently masquerade.
    const root = mkdtempSync(join(tmpdir(), "org-collision-"));
    const dir = join(root, "tool.dupe", ".devenv");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "manifest.yaml"),
      [
        "name: tool.dupe",
        "purpose: fixture",
        "executables:",
        "  - name: repo-commit",
        "    tier: read-only",
        "  - name: dupe-only",
        "    tier: mutating",
      ].join("\n"),
    );
    // The manifest layer only resolves executables that exist in the
    // declaring repo — create dummies for both declared names so the
    // manifest validates (the collision test is about tier precedence,
    // not existence).
    mkdirSync(join(root, "tool.dupe", ".devenv", "bin"), { recursive: true });
    writeFileSync(join(root, "tool.dupe", ".devenv", "bin", "repo-commit"), "#!/bin/sh\n");
    writeFileSync(join(root, "tool.dupe", ".devenv", "bin", "dupe-only"), "#!/bin/sh\n");
    // Lookups: the builtin layer answers for repo-commit (the license
    // survives), the manifest answers for the non-colliding name.
    expect(resolveTier("repo-commit", [], root)?.source).toBe("builtin");
    expect(resolveTier("dupe-only", [], root)).toEqual({
      tier: "mutating",
      source: "tool.dupe",
      matched: "dupe-only",
    });
    // Inventory: the collision is reported, shadowed by the builtin layer.
    const collisions = manifestCollisions(root);
    expect(collisions).toEqual([
      {
        name: "repo-commit",
        source: "tool.dupe",
        tier: "read-only",
        shadowSource: "builtin",
        shadowTier: "restricted",
      },
    ]);
  });
});

// (No afterAll tree-restore: withOrg runs entirely through the
// DEVENV_ORG_DESCRIPTORS seam — no test ever writes the tracked org file,
// so there is nothing to restore and no window in which a parallel worker
// could read a fixture.)

describe("per-form tiers in the descriptor layers", () => {
  const FORMS = `
commands:
  - name: azlike
    tier: mutating
    forms:
      - form: pipelines
        tier: prohibited
        route: "the wrappers"
        grantable: true
      - form: account show
        tier: read-only
  - name: strict
    tier: prohibited
    grantable: false
`;

  it("a declared form answers, with its route and grantable, and the entry answers for the rest", () => {
    withOrg(FORMS, () => {
      expect(resolveTier("azlike", ["pipelines", "list"])).toEqual({
        tier: "prohibited",
        source: "org",
        matched: "azlike",
        route: "the wrappers",
        grantable: true,
        matchedForm: "pipelines",
      });
      expect(resolveTier("azlike", ["account", "show"])).toMatchObject({ tier: "read-only", matchedForm: "account show" });
      expect(resolveTier("azlike", ["vm", "list"])).toEqual({ tier: "mutating", source: "org", matched: "azlike" });
      expect(resolveTier("strict")).toMatchObject({ tier: "prohibited", grantable: false });
    });
  });

  it("an invalid forms or grantable declaration is a reader failure, never a weaker answer", () => {
    const entry = (body: string): string => `commands:\n  - name: bad\n${body}`;
    const cases: Array<[string, RegExp]> = [
      ["    tier: mutating\n    forms:\n      - form: a\n", /the form 'a' has no tier/],
      ["    tier: mutating\n    forms:\n      - form: a\n        tier: prohibited\n        note: n\n", /unknown key 'note'/],
      ["    tier: mutating\n    forms: a\n", /forms must be a list/],
      ["    tier: mutating\n    grantable: true\n", /grantable belongs on prohibited entries and forms only/],
      ["    tier: read-only\n    grantable: true\n", /grantable belongs on prohibited/],
      ["    tier: prohibited\n    grantable: yes\n", /grantable must be true or false/],
      ["    tier: destructive\n    forms:\n      - form: a\n        tier: read-only\n", /never demotes/],
      ["    tier: mutating\n    forms:\n      - form: a\n        tier: mutating\n        grantable: true\n", /belongs on prohibited forms only/],
    ];
    for (const [body, why] of cases) {
      withOrg(entry(body), () => {
        expect(() => resolveTier("bad"), body).toThrow(DescriptorReaderError);
        expect(() => resolveTier("bad"), body).toThrow(why);
      });
    }
  });

  it("the shipped az refuses its provider groups, each routed and grantable", () => {
    for (const [group, route] of [
      ["pipelines", "pipelines-* wrappers"],
      ["repos", "pr-* wrappers"],
      ["boards", "issue-* / project-* wrappers"],
    ] as const) {
      expect(resolveTier("az", [group, "list"])).toMatchObject({ tier: "prohibited", route, grantable: true, matchedForm: group });
    }
    expect(resolveTier("az", ["vm", "list"])?.tier).toBe("mutating");
  });

  it("command-tier prints the refusing form and whether it is grantable", () => {
    const run = (...a: string[]): string =>
      spawnSync("node", [join(TOOLS, "ts", "command-tier.ts"), ...a], { encoding: "utf8" }).stdout.trim();
    expect(run("az", "--", "pipelines", "list")).toBe("prohibited\tcurated\taz\tprohibited → route: pipelines-* wrappers\tform: pipelines\tgrantable");
    expect(run("git", "--", "push")).toMatch(/\tnot grantable$/);
    expect(run("gh", "--", "pr", "create")).toMatch(/\tgrantable$/);
    expect(run("gh", "--", "pr", "view", "1")).toBe("read-only\tcurated\tgh");
    expect(run("az", "--", "vm", "list")).toBe("mutating\tcurated\taz");
  });
});

// The replay corpus is the evidence the command inventory is drawn from: every program it runs is described,
// so the inventory cannot drift from what agents actually do. The names below appear in the corpus but are not
// programs a descriptor can describe: functions defined inside a command, loop and scrub artifacts, and repository
// scripts run by path (the parser reports a path by its file name).
const NOT_DESCRIBABLE = new Set([
  "p", "ct", "mk", "g", "ext", "sel", "a", "run", "master", "remote", "with", "__REPO__", "__S__", "IFS=\\t", "+%s",
  "waitev.sh", "run-tests-local.sh", "run-project-tests.sh", "dotnet11-post-update.py", "frontend-2018-retarget", "find_reportgenerator",
]);

describe("the command inventory covers the replay corpus", () => {
  const corpus = readFileSync(join(TOOLS, "tests", "fixtures", "guard-replay.jsonl"), "utf8");
  const noRepos = join(tmpdir(), "no-repos-for-inventory-test");
  const names = [...scanCorpus(corpus).programs.keys()].filter((n) => !SHELL_BUILTINS.has(n));

  it("describes every program the corpus runs, apart from the names that are not programs", () => {
    const undescribed = names.filter((n) => !NOT_DESCRIBABLE.has(n) && resolveTier(n, [], noRepos) === null);
    expect(undescribed).toEqual([]);
  });
  it("keeps the not-a-program list honest: none of its names is a described program", () => {
    const stale = [...NOT_DESCRIBABLE].filter((n) => resolveTier(n, [], noRepos) !== null);
    expect(stale).toEqual([]);
  });
  it("lists a dual-use tool whole, never read-only, and demotes only its read subcommands", () => {
    for (const n of ["find", "sed", "awk", "tar", "xargs"].filter((x) => resolveTier(x, [], noRepos) !== null)) expect(resolveTier(n, ["x"], noRepos)?.tier).not.toBe("read-only");
    expect(resolveTier("helm", ["list"], noRepos)?.tier).toBe("read-only");
    expect(resolveTier("helm", ["install", "x"], noRepos)?.tier).toBe("prohibited");
    expect(resolveTier("helm", ["repo", "add", "a", "b"], noRepos)?.tier).toBe("mutating");
    expect(resolveTier("tailscale", ["status"], noRepos)?.tier).toBe("read-only");
    expect(resolveTier("tailscale", ["up"], noRepos)?.tier).toBe("mutating");
    expect(resolveTier("rm", ["-rf", "x"], noRepos)?.tier).toBe("destructive");
    expect(resolveTier("dig", ["example.com"], noRepos)?.egress).toBe(true);
  });
});
