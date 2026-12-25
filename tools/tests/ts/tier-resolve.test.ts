// tier-resolve: the one tier resolver. The descriptor reader and the command guard both
// answer through it, so what is proven here is what both of them answer.
//  - It is dependency-free: no import, no file read.
//  - Splitting it out of the reader changed nothing: resolveTier still returns, for every
//    declared name, every shape derived from its read forms and every invocation in the
//    replay corpus, exactly what it returned before the split (a recorded fixture).
//  - The demotion rules of each layer, pinned directly.
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveTier } from "../../lib/domain/command-descriptors.ts";
import { formsProblem, parseReadForm, resolveEntry, type ResolverEntry } from "../../lib/domain/tier-resolve.ts";
import { generatedTierSnapshot } from "../../lib/domain/tier-snapshot.ts";
import { corpusInvocations, declaredInvocations } from "./lib/tier-invocations.ts";

const SOURCE = join(import.meta.dirname, "..", "..", "lib", "domain", "tier-resolve.ts");
const BASELINE = join(import.meta.dirname, "..", "fixtures", "tier-resolve-baseline.json");

describe("tier-resolve: dependency-free", () => {
  it("imports nothing and reads no file", () => {
    const text = readFileSync(SOURCE, "utf8");
    expect(text).not.toMatch(/^\s*import\s/mu);
    expect(text).not.toMatch(/\brequire\s*\(/u);
    expect(text).not.toMatch(/\bprocess\b|\bnode:/u);
  });
});

describe("tier-resolve: the split changed no answer", () => {
  // A repos root with no manifests: the manifest layer is machine specific and is not part of the baseline.
  const none = mkdtempSync(join(tmpdir(), "tier-resolve-no-manifests-"));
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as Array<[string, string[], unknown]>;

  it("the baseline covers every declared name, every derived shape and every corpus invocation", () => {
    const expected = new Set(
      [...declaredInvocations(generatedTierSnapshot()), ...corpusInvocations()].map((i) => JSON.stringify(i)),
    );
    const recorded = new Set(baseline.map(([n, a]) => JSON.stringify([n, a])));
    expect(recorded).toEqual(expected);
    expect(baseline.length).toBeGreaterThan(5000);
  });

  // The answer's fields as the split recorded them. `grantable` and `matchedForm` came after the
  // baseline, so they are left out of the comparison; `az` is left out because its provider groups
  // became prohibited forms on purpose (pinned in the per-form tests below).
  const recorded = (r: unknown): string => {
    const { grantable: _grantable, matchedForm: _matchedForm, ...rest } = (r ?? {}) as Record<string, unknown>;
    return JSON.stringify(r === null ? null : rest);
  };

  it("resolveTier reproduces the recorded resolution of each, except az", () => {
    const wrong = baseline
      .filter(([n]) => n !== "az")
      .filter(([n, a, r]) => recorded(resolveTier(n, a, none)) !== JSON.stringify(r))
      .map(([n, a, r]) => `${n} ${JSON.stringify(a)} expected ${JSON.stringify(r)} got ${recorded(resolveTier(n, a, none))}`);
    expect(wrong.slice(0, 10)).toEqual([]);
  });
});

describe("tier-resolve: resolveEntry", () => {
  const prohibited: ResolverEntry = {
    tier: "prohibited",
    route: "the-wrapper",
    egress: true,
    valueFlags: ["-C"],
    "read-only-forms": ["log", "branch --list [-a]"],
  };
  const mutating: ResolverEntry = { tier: "mutating", egress: true, "read-only-forms": ["--dry-run"] };

  it("a read form demotes a prohibited ceiling in the org and curated layers, never in the builtin layer", () => {
    expect(resolveEntry("git", prohibited, "curated", ["log"]).tier).toBe("read-only");
    expect(resolveEntry("git", prohibited, "org", ["-C", "x", "log"]).tier).toBe("read-only");
    expect(resolveEntry("git", prohibited, "builtin", ["log"]).tier).toBe("prohibited");
  });

  it("a demoted answer carries no route; a refused one carries it", () => {
    expect(resolveEntry("git", prohibited, "curated", ["log"]).route).toBeUndefined();
    expect(resolveEntry("git", prohibited, "curated", ["push"]).route).toBe("the-wrapper");
  });

  it("a flag form demotes a mutating ceiling in the org and builtin layers, never in the curated layer", () => {
    expect(resolveEntry("t", mutating, "builtin", ["--dry-run"]).tier).toBe("read-only");
    expect(resolveEntry("t", mutating, "org", ["--dry-run"]).tier).toBe("read-only");
    expect(resolveEntry("t", mutating, "curated", ["--dry-run"]).tier).toBe("mutating");
  });

  it("a closed form admits only the flags and positionals it lists", () => {
    expect(resolveEntry("git", prohibited, "curated", ["branch", "--list", "-a"]).tier).toBe("read-only");
    expect(resolveEntry("git", prohibited, "curated", ["branch", "--list", "-d"]).tier).toBe("prohibited");
    expect(resolveEntry("git", prohibited, "curated", ["branch"]).tier).toBe("prohibited");
  });

  it("only the org and curated layers carry the egress mark", () => {
    expect(resolveEntry("t", mutating, "builtin", []).egress).toBeUndefined();
    expect(resolveEntry("t", mutating, "curated", []).egress).toBe(true);
    expect(resolveEntry("t", mutating, "org", []).egress).toBe(true);
  });

  it("restricted carries its license; restricted and destructive never demote", () => {
    const restricted: ResolverEntry = { tier: "restricted", "restricted-to": ["devenv-commit"], "read-only-forms": ["--dry-run"] };
    expect(resolveEntry("c", restricted, "builtin", ["--dry-run"])).toMatchObject({ tier: "restricted", license: ["devenv-commit"] });
    expect(resolveEntry("d", { tier: "destructive", "read-only-forms": ["--dry-run"] }, "builtin", ["--dry-run"]).tier).toBe("destructive");
  });

  it("the matched name and the answering layer are reported", () => {
    expect(resolveEntry("kubectl", prohibited, "org", ["push"])).toMatchObject({ matched: "kubectl", source: "org" });
  });
});

describe("tier-resolve: parseReadForm", () => {
  it("parses literals, required and optional flags, slots and the rest marker", () => {
    expect(parseReadForm("issue view <arg> -R [-a] ...")).toMatchObject({
      literals: ["issue", "view"],
      required: ["-R"],
      optional: ["-a"],
      slots: 1,
      rest: true,
      closed: true,
    });
    expect(parseReadForm("log")).toMatchObject({ literals: ["log"], closed: false });
  });

  it("names what is wrong with a form that does not parse", () => {
    expect(parseReadForm("--dry-run")).toMatch(/must start with a subcommand word/);
    expect(parseReadForm("a ... b")).toMatch(/'\.\.\.' must be the last word/);
    expect(parseReadForm("a -x b")).toMatch(/literal word 'b' after a flag/);
    expect(parseReadForm("a <x>")).toMatch(/unrecognized word/);
  });
});

describe("tier-resolve: per-form tiers", () => {
  const cli: ResolverEntry = {
    tier: "mutating",
    forms: [
      { form: "pipelines", tier: "prohibited", route: "pipelines-* wrappers", grantable: true },
      { form: "pipelines show", tier: "read-only" },
      { form: "repos pr create <arg>", tier: "prohibited", route: "pr-create" },
      { form: "repos", tier: "prohibited", route: "pr-* wrappers", grantable: true },
    ],
    valueFlags: ["--subscription"],
  };
  const answer = (args: string[], layer: "org" | "builtin" | "curated" = "curated") => resolveEntry("cli", cli, layer, args);

  it("a matching form answers with its own tier, route, grantable and matchedForm", () => {
    expect(answer(["pipelines", "list"])).toEqual({
      tier: "prohibited",
      source: "curated",
      matched: "cli",
      route: "pipelines-* wrappers",
      grantable: true,
      matchedForm: "pipelines",
    });
    expect(answer(["repos", "list"])).toMatchObject({ route: "pr-* wrappers", matchedForm: "repos" });
  });

  it("no matching form leaves the entry's own tier, with no form named", () => {
    expect(answer(["vm", "list"])).toEqual({ tier: "mutating", source: "curated", matched: "cli" });
    expect(answer([])).toEqual({ tier: "mutating", source: "curated", matched: "cli" });
  });

  it("the most specific form wins: more literal words first, then a closed form over an open one", () => {
    expect(answer(["pipelines", "show", "--id", "1"])).toMatchObject({ tier: "read-only", matchedForm: "pipelines show" });
    expect(answer(["pipelines", "run"])).toMatchObject({ tier: "prohibited", matchedForm: "pipelines" });
    // `repos pr create <arg>` has three literals and is closed; `repos` has one and is open.
    expect(answer(["repos", "pr", "create", "x"])).toMatchObject({ matchedForm: "repos pr create <arg>", route: "pr-create" });
    expect(answer(["repos", "pr", "create"])).toMatchObject({ matchedForm: "repos" });
    // Declaration order does not matter: the same forms reversed answer the same way.
    const reversed: ResolverEntry = { ...cli, forms: [...(cli.forms ?? [])].reverse() };
    expect(resolveEntry("cli", reversed, "curated", ["pipelines", "show"])).toMatchObject({ matchedForm: "pipelines show" });
  });

  it("a tie goes to the form declared first, and an explicit form beats the read-only shorthand", () => {
    const tied: ResolverEntry = {
      tier: "prohibited",
      "read-only-forms": ["stash"],
      forms: [{ form: "stash", tier: "prohibited", route: "x" }],
    };
    expect(resolveEntry("git", tied, "curated", ["stash"])).toMatchObject({ tier: "prohibited", matchedForm: "stash" });
  });

  it("a form's route and grantable are its own: nothing is inherited from the entry", () => {
    const entry: ResolverEntry = {
      tier: "prohibited",
      route: "entry-route",
      grantable: true,
      forms: [{ form: "push", tier: "prohibited" }],
    };
    const form = resolveEntry("t", entry, "org", ["push"]);
    expect(form.route).toBeUndefined();
    expect(form.grantable).toBe(false);
    const fallback = resolveEntry("t", entry, "org", ["fetch"]);
    expect(fallback).toMatchObject({ route: "entry-route", grantable: true });
    expect(fallback.matchedForm).toBeUndefined();
  });

  it("grantable is opt-in, and only a refusal reports it", () => {
    expect(resolveEntry("t", { tier: "prohibited" }, "org", []).grantable).toBe(false);
    expect(resolveEntry("t", { tier: "prohibited", grantable: false }, "org", []).grantable).toBe(false);
    expect(resolveEntry("t", { tier: "mutating" }, "org", []).grantable).toBeUndefined();
    expect(resolveEntry("t", { tier: "prohibited", grantable: true, "read-only-forms": ["log"] }, "org", ["log"]).grantable).toBeUndefined();
  });

  it("the read-only shorthand is a form: its demotion names the form", () => {
    const git: ResolverEntry = { tier: "prohibited", "read-only-forms": ["log", "branch --list [-a]"] };
    expect(resolveEntry("git", git, "curated", ["log", "-3"])).toMatchObject({ tier: "read-only", matchedForm: "log" });
    expect(resolveEntry("git", git, "curated", ["branch", "--list"])).toMatchObject({ matchedForm: "branch --list [-a]" });
    expect(resolveEntry("t", { tier: "mutating", "read-only-forms": ["--dry-run"] }, "builtin", ["--dry-run"])).toMatchObject({
      tier: "read-only",
      matchedForm: "--dry-run",
    });
  });

  it("a form skips the value of a declared value flag, so a value is never read as the group", () => {
    expect(answer(["--subscription", "pipelines", "vm", "list"])).toMatchObject({ tier: "mutating" });
    expect(answer(["--subscription", "s", "pipelines", "list"])).toMatchObject({ tier: "prohibited", matchedForm: "pipelines" });
  });

  it("a restricted entry that names no skill is valid and resolves without a license", () => {
    expect(formsProblem([{ form: "a", tier: "restricted" }], "mutating")).toBeNull();
    const r = resolveEntry("c", { tier: "restricted" }, "builtin", []);
    expect(r.tier).toBe("restricted");
    expect(r.license).toBeUndefined();
  });

  it("restricted and destructive entries ignore forms, as they never demote", () => {
    const forms = [{ form: "x", tier: "read-only" as const }];
    expect(resolveEntry("d", { tier: "destructive", forms }, "org", ["x"]).tier).toBe("destructive");
    expect(resolveEntry("r", { tier: "restricted", "restricted-to": ["a"], forms }, "org", ["x"]).tier).toBe("restricted");
  });

  it("a prohibited flag-only form matches the flag anywhere in the call and names it as the form", () => {
    const pr: ResolverEntry = { tier: "mutating", forms: [{ form: "--self-approve", tier: "prohibited", grantable: true }] };
    for (const args of [["--self-approve"], ["--force", "--self-approve", "title"], ["title", "--self-approve=1"], ["--self-approve", "--"]]) {
      expect(resolveEntry("pr-merge", pr, "builtin", args), args.join(" ")).toMatchObject({ tier: "prohibited", grantable: true, matchedForm: "--self-approve" });
    }
    for (const args of [[], ["--force"], ["--", "--self-approve"], ["--self-approved"]]) {
      expect(resolveEntry("pr-merge", pr, "builtin", args).tier, args.join(" ")).toBe("mutating");
    }
  });

  it("a flag-only form is allowed on prohibited forms only, and needs a flag and nothing else", () => {
    expect(formsProblem([{ form: "--a", tier: "prohibited" }], "read-only")).toBeNull();
    expect(formsProblem([{ form: "--a --b", tier: "prohibited" }], "read-only")).toBeNull();
    expect(formsProblem([{ form: "--a", tier: "read-only" }], "mutating")).toMatch(/subcommand word/);
    expect(formsProblem([{ form: "[-a]", tier: "prohibited" }], "mutating")).toMatch(/subcommand word/);
    expect(formsProblem([{ form: "--a <arg>", tier: "prohibited" }], "mutating")).toMatch(/subcommand word/);
  });

  it("a flag-only read form of a prohibited entry matches that flag alone, never beside anything else", () => {
    const git: ResolverEntry = { tier: "prohibited", valueFlags: ["-C"], "read-only-forms": ["log", "--version", "--help"] };
    expect(resolveEntry("git", git, "curated", ["--version"])).toMatchObject({ tier: "read-only", matchedForm: "--version" });
    expect(resolveEntry("git", git, "org", ["--help"]).tier).toBe("read-only");
    expect(resolveEntry("git", git, "builtin", ["--version"]).tier).toBe("prohibited");
    for (const args of [["--version", "push"], ["push", "--version"], ["--version", "--help"], ["--version", "--version"], ["--version=x"], ["-C", "x", "--version"], ["--version", "--"], ["--", "--version"], ["--dry-run"], []]) {
      expect(resolveEntry("git", git, "curated", args).tier, args.join(" ")).toBe("prohibited");
    }
  });

  it("an entry may declare at most one flag-only form", () => {
    expect(formsProblem([{ form: "--a", tier: "prohibited" }, { form: "--b", tier: "prohibited" }], "mutating")).toMatch(/at most one flag-only form/);
    expect(formsProblem([{ form: "--a", tier: "prohibited" }, { form: "x", tier: "read-only" }], "mutating")).toBeNull();
  });

  it("a form that does not parse never matches", () => {
    const broken: ResolverEntry = { tier: "mutating", forms: [{ form: "--x", tier: "read-only" }] };
    expect(resolveEntry("t", broken, "org", ["--x"]).tier).toBe("mutating");
  });

  it("the shipped az is prohibited for its provider groups only; git, gh and kubectl say whether a grant may open them", () => {
    // A repos root with no manifests: the manifest layer is machine specific.
    const none = mkdtempSync(join(tmpdir(), "tier-resolve-no-manifests-"));
    for (const group of ["pipelines", "repos", "boards", "devops"]) {
      expect(resolveTier("az", [group, "list"], none)).toMatchObject({ tier: "prohibited", grantable: true, matchedForm: group });
    }
    expect(resolveTier("az", ["vm", "list"], none)).toEqual({ tier: "mutating", source: "curated", matched: "az" });
    expect(resolveTier("git", ["push"], none)).toMatchObject({ tier: "prohibited", grantable: false });
    expect(resolveTier("gh", ["pr", "create"], none)).toMatchObject({ tier: "prohibited", grantable: true });
    expect(resolveTier("kubectl", ["delete", "pod", "x"], none)).toMatchObject({ tier: "prohibited", grantable: true });
  });
});

describe("tier-resolve: a form with a reason", () => {
  const entry = { tier: "prohibited" as const, forms: [{ form: "patch", tier: "prohibited" as const, reason: "no wrapper sizes it", grantable: true }] };

  it("carries the reason on the answer when the form has no route", () => {
    expect(resolveEntry("kubectl", entry, "curated", ["patch", "x"])).toMatchObject({ tier: "prohibited", reason: "no wrapper sizes it", matchedForm: "patch" });
  });

  it("carries no reason for a call another form or the entry answers", () => {
    expect(resolveEntry("kubectl", entry, "curated", ["apply"])).not.toHaveProperty("reason");
  });
});

describe("tier-resolve: formsProblem", () => {
  it("accepts a sound list, including an empty one", () => {
    expect(formsProblem([], "mutating")).toBeNull();
    expect(formsProblem([{ form: "a", tier: "prohibited", route: "r", grantable: true }, { form: "b c", tier: "read-only" }], "prohibited")).toBeNull();
  });

  it("names what is wrong", () => {
    const bad: Array<[unknown, "mutating" | "destructive" | "restricted", RegExp]> = [
      ["a", "mutating", /must be a list/],
      [["a"], "mutating", /must be an object/],
      [[{ tier: "prohibited" }], "mutating", /needs a 'form' string/],
      [[{ form: "a" }], "mutating", /the form 'a' has no tier/],
      [[{ form: "a", tier: "loud" }], "mutating", /tier 'loud'/],
      [[{ form: "a", tier: "restricted", "restricted-to": [] }], "mutating", /empty restricted-to/],
      [[{ form: "a", tier: "restricted", "restricted-to": [1] }], "mutating", /restricted-to that is not a list of strings/],
      [[{ form: "a", tier: "read-only", "restricted-to": ["s"] }], "mutating", /restricted-to, which belongs on restricted forms only/],
      [[{ form: "a", tier: "prohibited", extra: 1 }], "mutating", /unknown key 'extra'/],
      [[{ form: "--a", tier: "read-only" }], "mutating", /subcommand word/],
      [[{ form: "a", tier: "prohibited", route: 1 }], "mutating", /route that is not a string/],
      [[{ form: "a", tier: "mutating", route: "r" }], "mutating", /route, which belongs on prohibited forms only/],
      [[{ form: "a", tier: "prohibited", grantable: "yes" }], "mutating", /grantable that is not true or false/],
      [[{ form: "a", tier: "read-only", grantable: true }], "mutating", /grantable, which belongs on prohibited forms only/],
      [[{ form: "a", tier: "prohibited", reason: 1 }], "mutating", /reason that is not a non-blank string/],
      [[{ form: "a", tier: "prohibited", reason: "  " }], "mutating", /reason that is not a non-blank string/],
      [[{ form: "a", tier: "mutating", reason: "why" }], "mutating", /reason, which belongs on prohibited forms only/],
      [[{ form: "a", tier: "prohibited", route: "r", reason: "why" }], "mutating", /both a route and a reason/],
      [[{ form: "a", tier: "read-only" }], "destructive", /never demotes/],
      [[{ form: "a", tier: "read-only" }], "restricted", /never demotes/],
    ];
    for (const [forms, tier, why] of bad) expect(formsProblem(forms, tier), JSON.stringify(forms)).toMatch(why);
  });
});
