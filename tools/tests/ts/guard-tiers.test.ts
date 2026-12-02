// guard/tiers: the guard's dependency-free tier resolver over the generated snapshot.
// Two things are proven here. First, the snapshot loader fails closed: a missing,
// unreadable or invalid snapshot is a typed error, never an answer. Second, the
// resolver is the same function as resolveTier in command-descriptors.ts — equal over
// every declared name, every invocation shape derived from every declared read form,
// and every invocation in the replay corpus — so the two cannot drift apart unnoticed.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveTier as tsResolve } from "../../lib/domain/command-descriptors.ts";
import { generatedTierSnapshot, type TierSnapshot } from "../../lib/domain/tier-snapshot.ts";

const require = createRequire(import.meta.url);
const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");
const CORPUS = join(import.meta.dirname, "..", "fixtures", "guard-replay.jsonl");

interface Resolution {
  tier: string;
  source: string;
  matched: string;
  license?: string[];
  route?: string;
  egress?: true;
}
interface TierError extends Error {
  kind: string;
}
const tiers = require(join(GUARD_DIR, "tiers.cjs")) as {
  loadSnapshot: (file?: string) => TierSnapshot;
  validateSnapshot: (snapshot: unknown, file: string) => TierSnapshot;
  resolve: (snapshot: TierSnapshot, name: string, args: string[]) => Resolution | null;
  parseReadForm: (form: string) => unknown;
  DEFAULT_FILE: string;
  TierSnapshotError: new (kind: string, message: string) => TierError;
};
const { parseCommand } = require(join(GUARD_DIR, "parse.cjs")) as {
  parseCommand: (text: string) => { invocations: Array<{ program: string | null; args: string[] }> };
};

// A repos root with no manifests: the snapshot never holds the manifest layer, so the
// TypeScript resolver is compared with that layer switched off.
const NO_MANIFESTS = mkdtempSync(join(tmpdir(), "guard-tiers-no-manifests-"));

const ts = (name: string, args: string[]): Resolution | null =>
  tsResolve(name, args, NO_MANIFESTS) as Resolution | null;

function failure(fn: () => unknown): TierError {
  try {
    fn();
  } catch (e) {
    return e as TierError;
  }
  throw new Error("expected a failure");
}

describe("guard/tiers: loading the snapshot fails closed", () => {
  const withFile = (text: string | null, fn: (file: string) => void): void => {
    const dir = mkdtempSync(join(tmpdir(), "guard-tiers-"));
    try {
      const file = join(dir, "tiers.json");
      if (text !== null) writeFileSync(file, text);
      fn(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const entry = { tier: "mutating", layer: "builtin" };
  const snapshot = (commands: unknown, schema: unknown = 1): string => JSON.stringify({ schema, commands });

  it("loads the committed snapshot", () => {
    const loaded = tiers.loadSnapshot();
    expect(loaded.schema).toBe(1);
    expect(Object.keys(loaded.commands).length).toBeGreaterThan(100);
    expect(tiers.DEFAULT_FILE).toBe(join(GUARD_DIR, "tiers.json"));
  });

  it("a missing file is a typed 'missing' error", () => {
    withFile(null, (file) => {
      const e = failure(() => tiers.loadSnapshot(file));
      expect(e).toBeInstanceOf(tiers.TierSnapshotError);
      expect(e.kind).toBe("missing");
      expect(e.message).toContain(file);
    });
  });

  it("a file that cannot be read is 'unreadable'", () => {
    // A directory where the file should be: EISDIR, not ENOENT.
    const e = failure(() => tiers.loadSnapshot(tmpdir()));
    expect(e.kind).toBe("unreadable");
  });

  it("every malformed shape is 'invalid', naming what is wrong", () => {
    const bad: Array<[string, string, RegExp]> = [
      ["not JSON", "{ nope", /not valid JSON/],
      ["a JSON array", "[]", /not a JSON object/],
      ["null", "null", /not a JSON object/],
      ["wrong schema", snapshot({}, 2), /schema is 2/],
      ["no schema", JSON.stringify({ commands: {} }), /schema is undefined/],
      ["no commands", JSON.stringify({ schema: 1 }), /no 'commands' object/],
      ["commands an array", snapshot([]), /no 'commands' object/],
      ["entry not an object", snapshot({ x: "read-only" }), /'x' is not an object/],
      ["tier outside the vocabulary", snapshot({ x: { ...entry, tier: "Read-Only" } }), /tier 'Read-Only'/],
      ["no tier", snapshot({ x: { layer: "builtin" } }), /tier 'undefined'/],
      ["unknown layer", snapshot({ x: { ...entry, layer: "manifest" } }), /layer 'manifest'/],
      ["forms not a list", snapshot({ x: { ...entry, "read-only-forms": "log" } }), /read-only-forms is not a list/],
      ["value flags with a number", snapshot({ x: { ...entry, valueFlags: [1] } }), /valueFlags is not a list/],
      ["license not a list", snapshot({ x: { ...entry, "restricted-to": "a" } }), /restricted-to is not a list/],
      ["route not a string", snapshot({ x: { ...entry, route: 1 } }), /route is not a string/],
      ["egress not a boolean", snapshot({ x: { ...entry, egress: "yes" } }), /egress is not a boolean/],
      [
        "a read form that does not parse",
        snapshot({ git: { tier: "prohibited", layer: "curated", "read-only-forms": ["branch ... -a"] } }),
        /'git' has the read form 'branch \.\.\. -a'/,
      ],
      [
        "a read form that is only a flag on a prohibited curated entry",
        snapshot({ git: { tier: "prohibited", layer: "curated", "read-only-forms": ["--dry-run"] } }),
        /must start with a subcommand word/,
      ],
    ];
    for (const [label, text, why] of bad) {
      withFile(text, (file) => {
        const e = failure(() => tiers.loadSnapshot(file));
        expect(e.kind, label).toBe("invalid");
        expect(e.message, label).toMatch(why);
      });
    }
  });

  it("a flag form on a mutating entry is valid (the builtin grammar), a bare flag is not a read form there", () => {
    withFile(
      snapshot({ tool: { tier: "mutating", layer: "builtin", "read-only-forms": ["--dry-run"] } }),
      (file) => {
        const snap = tiers.loadSnapshot(file);
        expect(tiers.resolve(snap, "tool", ["--dry-run"])?.tier).toBe("read-only");
        expect(tiers.resolve(snap, "tool", [])?.tier).toBe("mutating");
      },
    );
  });
});

describe("guard/tiers: resolving", () => {
  const snap = tiers.loadSnapshot();
  const r = (name: string, ...args: string[]) => tiers.resolve(snap, name, args);

  it("denies-by-tier shapes: a prohibited command carries its route, a read form carries none", () => {
    expect(r("git", "push")).toMatchObject({ tier: "prohibited", source: "curated", matched: "git" });
    expect(r("git", "push")?.route).toContain("repo-commit");
    expect(r("git", "status")?.tier).toBe("read-only");
    expect(r("git", "status")?.route).toBeUndefined();
    expect(r("git", "-c", "log", "push")?.tier).toBe("prohibited");
    expect(r("gh", "-R", "o/r", "issue", "view", "5")?.tier).toBe("read-only");
  });

  it("restricted answers carry the license; egress is carried", () => {
    expect(r("repo-commit")).toMatchObject({ tier: "restricted", license: ["devenv-commit"] });
    expect(r("curl")).toMatchObject({ tier: "read-only", egress: true });
  });

  it("only the org and curated layers carry the egress mark (resolveTier's rule, pinned here)", () => {
    // No builtin descriptor declares egress today, so the parity runs cannot see this
    // branch; it is pinned directly so a change to either resolver is noticed.
    const loaded = tiers.validateSnapshot(
      {
        schema: 1,
        commands: {
          b: { tier: "read-only", layer: "builtin", egress: true },
          c: { tier: "read-only", layer: "curated", egress: true },
          o: { tier: "read-only", layer: "org", egress: true },
        },
      },
      "inline",
    );
    expect(tiers.resolve(loaded, "b", [])?.egress).toBeUndefined();
    expect(tiers.resolve(loaded, "c", [])?.egress).toBe(true);
    expect(tiers.resolve(loaded, "o", [])?.egress).toBe(true);
  });

  it("an undeclared command is null, never a default tier", () => {
    expect(r("no-such-command")).toBeNull();
    expect(r("ls")).toBeNull();
  });

  it("names that exist on every object are not commands", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "prototype"]) {
      expect(r(name), name).toBeNull();
    }
    // Same through a snapshot parsed from JSON that really carries a '__proto__' key.
    const parsed = JSON.parse('{"schema":1,"commands":{"__proto__":{"tier":"mutating","layer":"builtin"}}}');
    const loaded = tiers.validateSnapshot(parsed, "inline");
    expect(tiers.resolve(loaded, "__proto__", [])?.tier).toBe("mutating");
    expect(tiers.resolve(loaded, "constructor", [])).toBeNull();
  });

  it("missing or odd arguments never throw", () => {
    expect(tiers.resolve(snap, "git", undefined as unknown as string[])?.tier).toBe("prohibited");
    expect(tiers.resolve(snap, undefined as unknown as string, [])).toBeNull();
  });
});

// ── parity with the TypeScript resolver ──────────────────────────────────────────

/** Invocation shapes for one declared entry: generic ones, and ones derived from each of its read forms. */
function shapesFor(forms: string[]): string[][] {
  const shapes: string[][] = [
    [],
    ["--dry-run"],
    ["--help"],
    ["status"],
    ["list"],
    ["log"],
    ["push"],
    ["x", "y"],
    ["-C", "x", "log"],
    ["-c", "log", "push"],
    ["-R", "o/r", "issue", "view"],
    ["--", "push"],
    ["--dry-run", "x"],
    ["x", "--dry-run"],
  ];
  for (const form of forms) {
    const words = form.split(" ").filter((w) => w !== "");
    const literals = words.filter((w) => !w.startsWith("-") && !w.startsWith("[") && w !== "<arg>" && w !== "..." );
    const required = words.filter((w) => w.startsWith("-"));
    const optional = words.filter((w) => w.startsWith("[-")).map((w) => w.slice(1, -1));
    const hasArg = words.includes("<arg>");
    const hasRest = words.includes("...");
    if (literals.length === 0) {
      // A bare flag form (--dry-run): exercised in front of and behind a positional.
      shapes.push([form], [form, "x"], ["x", form], [form, "--other"]);
      continue;
    }
    const base = [...literals, ...required];
    const extra = hasArg ? ["a"] : hasRest ? ["a", "b"] : [];
    shapes.push(
      [...literals, ...required, ...extra],
      [...literals, ...extra, ...required],
      [...literals, ...required, ...extra, "--unlisted"],
      [...literals, ...required, ...extra, "extra-positional"],
      [...literals, ...required.slice(1), ...extra],
      [...literals],
      [...literals, "--"],
      [...literals, "--", ...extra],
      ["-C", "dir", ...base, ...extra],
      ["-c", "log", ...base, ...extra],
      [...base, ...extra].map((w, i) => (i === literals.length && w.startsWith("-") ? `${w}=v` : w)),
    );
    for (const o of optional) shapes.push([...literals, ...required, o, ...extra], [...literals, ...required, `${o}=v`, ...extra]);
    if (optional.length > 0) shapes.push([...literals, ...required, ...optional, ...extra]);
  }
  return shapes;
}

interface Difference {
  name: string;
  args: string[];
  ts: Resolution | null;
  cjs: Resolution | null;
}

function differences(snapshot: TierSnapshot, invocations: Array<[string, string[]]>): Difference[] {
  const out: Difference[] = [];
  for (const [name, args] of invocations) {
    const a = ts(name, args);
    const b = tiers.resolve(snapshot, name, args);
    if (JSON.stringify(a, Object.keys(a ?? {}).sort()) !== JSON.stringify(b, Object.keys(b ?? {}).sort())) {
      out.push({ name, args, ts: a, cjs: b });
    }
  }
  return out;
}

const showDifferences = (d: Difference[]): string =>
  d
    .slice(0, 10)
    .map((x) => `${x.name} ${JSON.stringify(x.args)}\n  ts:  ${JSON.stringify(x.ts)}\n  cjs: ${JSON.stringify(x.cjs)}`)
    .join("\n");

function declaredInvocations(snapshot: TierSnapshot): Array<[string, string[]]> {
  const out: Array<[string, string[]]> = [];
  for (const [name, e] of Object.entries(snapshot.commands)) {
    for (const args of shapesFor(e["read-only-forms"] ?? [])) out.push([name, args]);
  }
  for (const name of ["no-such-command", "ls", "constructor", "__proto__", "toString"]) out.push([name, []], [name, ["--dry-run"]]);
  return out;
}

describe("guard/tiers: equal to the TypeScript resolver", () => {
  it("over every declared name and every invocation shape derived from its read forms", () => {
    const snapshot = tiers.loadSnapshot();
    const invocations = declaredInvocations(snapshot);
    expect(invocations.length).toBeGreaterThan(3000);
    const d = differences(snapshot, invocations);
    expect(d, showDifferences(d)).toEqual([]);
  });

  it("over a populated organization layer: org entries win, demote on both grammars, carry egress", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-tiers-org-"));
    const prev = process.env["DEVENV_ORG_DESCRIPTORS"];
    try {
      const fixture = join(dir, "org.yaml");
      writeFileSync(
        fixture,
        [
          "commands:",
          "  - name: jq",
          "    tier: mutating",
          "    read-only-forms: ['--dry-run']",
          "  - name: kube-pod-scale",
          "    tier: prohibited",
          "    route: org-scaler",
          "    valueFlags: ['--ctx']",
          "    read-only-forms: ['get', 'config get [--output] ...']",
          "  - name: git",
          "    tier: prohibited",
          "    route: org-git-route",
          "    egress: true",
          "    valueFlags: ['-C']",
          "    read-only-forms: ['status', 'branch --list [-a] ...']",
          "  - name: cloudctl",
          "    tier: restricted",
          "    restricted-to: [devenv-operate]",
          "    egress: true",
        ].join("\n"),
      );
      process.env["DEVENV_ORG_DESCRIPTORS"] = fixture;
      const snapshot = generatedTierSnapshot();
      expect(snapshot.commands["git"]?.layer).toBe("org");
      expect(snapshot.commands["jq"]?.layer).toBe("org");
      const loaded = tiers.validateSnapshot(JSON.parse(JSON.stringify(snapshot)), "org fixture");
      const d = differences(loaded, declaredInvocations(loaded));
      expect(d, showDifferences(d)).toEqual([]);
      // Spot checks, so the comparison above is not vacuous.
      expect(tiers.resolve(loaded, "git", ["status"])?.tier).toBe("read-only");
      expect(tiers.resolve(loaded, "git", ["log"])).toMatchObject({ tier: "prohibited", route: "org-git-route", egress: true });
      expect(tiers.resolve(loaded, "jq", ["--dry-run"])?.tier).toBe("read-only");
      expect(tiers.resolve(loaded, "cloudctl", [])).toMatchObject({ tier: "restricted", license: ["devenv-operate"] });
    } finally {
      if (prev === undefined) delete process.env["DEVENV_ORG_DESCRIPTORS"];
      else process.env["DEVENV_ORG_DESCRIPTORS"] = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("over every invocation the replay corpus contains", () => {
    const snapshot = tiers.loadSnapshot();
    const seen = new Map<string, [string, string[]]>();
    const lines = readFileSync(CORPUS, "utf8").split("\n").filter((l) => l.trim() !== "");
    for (const line of lines) {
      const record = JSON.parse(line) as { command?: string };
      if (typeof record.command !== "string") continue;
      for (const inv of parseCommand(record.command).invocations) {
        if (typeof inv.program !== "string") continue;
        seen.set(JSON.stringify([inv.program, inv.args]), [inv.program, inv.args]);
      }
    }
    const invocations = [...seen.values()];
    expect(invocations.length).toBeGreaterThan(2000);
    // The corpus must reach the grammar being proven: real git reads and writes.
    expect(invocations.filter(([n]) => n === "git").length).toBeGreaterThan(200);
    const d = differences(snapshot, invocations);
    expect(d, showDifferences(d)).toEqual([]);
  });

  it("the comparison itself detects a difference (it is not vacuous)", () => {
    const snapshot = JSON.parse(JSON.stringify(tiers.loadSnapshot())) as TierSnapshot;
    const git = snapshot.commands["git"];
    if (git === undefined || git["read-only-forms"] === undefined) throw new Error("git entry missing");
    git["read-only-forms"] = git["read-only-forms"].filter((f) => f !== "log");
    const d = differences(snapshot, [["git", ["log"]], ["git", ["status"]]]);
    expect(d.map((x) => x.args)).toEqual([["log"]]);
    // And a changed tier, route or license is caught the same way.
    const retiered = JSON.parse(JSON.stringify(tiers.loadSnapshot())) as TierSnapshot;
    const commit = retiered.commands["repo-commit"];
    if (commit === undefined) throw new Error("repo-commit entry missing");
    commit["restricted-to"] = ["someone-else"];
    expect(differences(retiered, [["repo-commit", []]]).length).toBe(1);
  });
});
