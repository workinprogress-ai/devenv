// guard/tiers: the guard's snapshot loader and the resolver it answers through.
// Two things are proven here. First, the snapshot loader fails closed: a missing,
// unreadable or invalid snapshot is a typed error, never an answer. Second, resolving
// goes through the one shared resolver (tier-resolve.ts, proven against a recorded
// baseline in tier-resolve.test.ts), so what is pinned here is what the guard does with
// the entries a snapshot holds.
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tiers from "../../guard/tiers.ts";

const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");

interface TierError extends Error {
  kind: string;
}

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

  it("reads the file DEVENV_TIER_SNAPSHOT names when no file is given, and ignores an empty value", () => {
    withFile(snapshot({ only: entry }), (file) => {
      const prev = process.env["DEVENV_TIER_SNAPSHOT"];
      try {
        process.env["DEVENV_TIER_SNAPSHOT"] = file;
        expect(Object.keys(tiers.loadSnapshot().commands)).toEqual(["only"]);
        // An explicit file always wins over the variable.
        expect(Object.keys(tiers.loadSnapshot(file).commands)).toEqual(["only"]);
        // The variable naming a file that is not there is a missing snapshot, never a fallback to another file.
        process.env["DEVENV_TIER_SNAPSHOT"] = join(tmpdir(), "devenv-no-such-dir", "tiers.json");
        expect(failure(() => tiers.loadSnapshot()).kind).toBe("missing");
        // An empty value is the same as unset: the guard's own file answers (or is missing), never the variable's.
        process.env["DEVENV_TIER_SNAPSHOT"] = "";
        const viaDefault = ((): unknown => {
          try {
            return Object.keys(tiers.loadSnapshot().commands);
          } catch (e) {
            return (e as TierError).kind;
          }
        })();
        expect(viaDefault).not.toEqual(["only"]);
      } finally {
        if (prev === undefined) delete process.env["DEVENV_TIER_SNAPSHOT"];
        else process.env["DEVENV_TIER_SNAPSHOT"] = prev;
      }
    });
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
      ["unknown layer", snapshot({ x: { ...entry, layer: "bogus" } }), /layer 'bogus'/],
      ["forms not a list", snapshot({ x: { ...entry, "read-only-forms": "log" } }), /read-only-forms is not a list/],
      ["value flags with a number", snapshot({ x: { ...entry, valueFlags: [1] } }), /valueFlags is not a list/],
      ["license not a list", snapshot({ x: { ...entry, "restricted-to": "a" } }), /restricted-to is not a list/],
      ["route not a string", snapshot({ x: { ...entry, route: 1 } }), /route is not a string/],
      ["grantable not a boolean", snapshot({ x: { ...entry, grantable: "yes" } }), /grantable is not a boolean/],
      ["forms not a list", snapshot({ x: { ...entry, forms: "a" } }), /invalid forms: forms must be a list/],
      ["a form with no tier", snapshot({ x: { ...entry, forms: [{ form: "a" }] } }), /the form 'a' has no tier/],
      ["a form with an unknown key", snapshot({ x: { ...entry, forms: [{ form: "a", tier: "prohibited", note: "n" }] } }), /unknown key 'note'/],
      ["a form that does not parse", snapshot({ x: { ...entry, forms: [{ form: "--a", tier: "read-only" }] } }), /must start with a subcommand word/],
      ["forms on a destructive entry", snapshot({ x: { ...entry, tier: "destructive", forms: [{ form: "a", tier: "read-only" }] } }), /never demotes/],
      ["egress not a boolean", snapshot({ x: { ...entry, egress: "yes" } }), /egress is not a boolean/],
      [
        "a read form that does not parse",
        snapshot({ git: { tier: "prohibited", layer: "curated", "read-only-forms": ["branch ... -a"] } }),
        /'git' has the read form 'branch \.\.\. -a'/,
      ],
      [
        "a read form with a flag and positionals but no subcommand word",
        snapshot({ git: { tier: "prohibited", layer: "curated", "read-only-forms": ["--dry-run ..."] } }),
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
    // no route on purpose: a tool named in a deny is a tool the agent then runs
    expect(r("git", "push")?.route).toBeUndefined();
    expect(r("git", "status")?.tier).toBe("read-only");
    expect(r("git", "status")?.route).toBeUndefined();
    expect(r("git", "-c", "log", "push")?.tier).toBe("prohibited");
    expect(r("gh", "-R", "o/r", "issue", "view", "5")?.tier).toBe("read-only");
  });

  it("restricted answers carry the license; egress is carried", () => {
    expect(r("repo-commit")).toMatchObject({
      tier: "restricted",
      license: ["devenv-commit", "devenv-open-pr", "devenv-delegate"],
    });
    expect(r("curl")).toMatchObject({ tier: "mutating", egress: true });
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
    expect(r("cowsay")).toBeNull();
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
