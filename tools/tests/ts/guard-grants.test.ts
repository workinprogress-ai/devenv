// guard/grants: the grant store. The validator only ever grants less than the file seems to say:
// anything missing, unreadable, malformed, expired or beyond the ceiling grants nothing. Every
// file here lives under a temp state home; the real one is never touched.
import { afterAll, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as grants from "../../guard/grants.ts";

const scratch = mkdtempSync(join(tmpdir(), "devenv-guard-grants-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const doc = (list: unknown[], schema: unknown = 1): string => JSON.stringify({ schema, grants: list });
const fresh = (): string => join(mkdtempSync(join(scratch, "state-")), "devenv", "guard-grants.json");

describe("guard/grants: where the file lives", () => {
  it("sits beside the observe log under the state home", () => {
    expect(grants.grantsPath({ XDG_STATE_HOME: "/s" }, "/h")).toBe("/s/devenv/guard-grants.json");
    expect(grants.grantsPath({}, "/h")).toBe("/h/.local/state/devenv/guard-grants.json");
    // A relative state home is not trusted.
    expect(grants.grantsPath({ XDG_STATE_HOME: "rel" }, "/h")).toBe("/h/.local/state/devenv/guard-grants.json");
  });
});

describe("guard/grants: the validator", () => {
  const ok = { unit: "kubectl", expiresAt: NOW + 10 * MIN };

  it("keeps a valid grant", () => {
    expect(grants.parseGrants(doc([ok]), NOW)).toEqual([ok]);
    expect(grants.parseGrants(doc([{ unit: "az pipelines", expiresAt: NOW + MIN }]), NOW)).toHaveLength(1);
  });

  it("a file that grants nothing at all", () => {
    const nothing: Array<[string, string | null]> = [
      ["absent", null],
      ["empty", ""],
      ["not JSON", "{ nope"],
      ["an array", "[]"],
      ["null", "null"],
      ["wrong schema", doc([ok], 2)],
      ["no schema", JSON.stringify({ grants: [ok] })],
      ["grants not a list", JSON.stringify({ schema: 1, grants: ok })],
    ];
    for (const [label, text] of nothing) expect(grants.parseGrants(text, NOW), label).toEqual([]);
  });

  it("skips each invalid grant and keeps the others", () => {
    const bad: Array<[string, unknown]> = [
      ["expired", { unit: "kubectl", expiresAt: NOW - 1 }],
      ["expires exactly now", { unit: "kubectl", expiresAt: NOW }],
      ["past the ceiling", { unit: "kubectl", expiresAt: NOW + grants.MAX_TTL_SECONDS * 1000 + 1 }],
      ["far future", { unit: "kubectl", expiresAt: 9e15 }],
      ["no expiry", { unit: "kubectl" }],
      ["expiry a string", { unit: "kubectl", expiresAt: "9999" }],
      ["expiry not finite", { unit: "kubectl", expiresAt: null }],
      ["no unit", { expiresAt: NOW + MIN }],
      ["two commands", { unit: "kubectl,helm", expiresAt: NOW + MIN }],
      ["a wildcard", { unit: "*", expiresAt: NOW + MIN }],
      ["an empty unit", { unit: "", expiresAt: NOW + MIN }],
      ["a short flag unit", { unit: "kubectl -x", expiresAt: NOW + MIN }],
      ["a chain", { unit: "kubectl; rm", expiresAt: NOW + MIN }],
      ["a path", { unit: "/usr/bin/kubectl", expiresAt: NOW + MIN }],
      ["too many words", { unit: "a b c d e", expiresAt: NOW + MIN }],
      ["an extra key", { unit: "kubectl", expiresAt: NOW + MIN, note: "x" }],
      ["a string", "kubectl"],
      ["null", null],
      ["a list", ["kubectl"]],
    ];
    for (const [label, g] of bad) {
      expect(grants.parseGrants(doc([g]), NOW), label).toEqual([]);
      expect(grants.parseGrants(doc([g, ok]), NOW), `${label} beside a valid one`).toEqual([ok]);
    }
  });

  it("the ceiling itself is allowed", () => {
    const edge = { unit: "kubectl", expiresAt: NOW + grants.MAX_TTL_SECONDS * 1000 };
    expect(grants.parseGrants(doc([edge]), NOW)).toEqual([edge]);
  });

  it("a command grant covers every prohibited use of it, a form grant only its form", () => {
    const g = (unit: string): grants.Grant[] => [{ unit, expiresAt: NOW + MIN }];
    expect(grants.grantCovers(g("kubectl"), "kubectl")).toBe(true);
    expect(grants.grantCovers(g("kubectl"), "kubectl", "delete")).toBe(true);
    expect(grants.grantCovers(g("az pipelines"), "az", "pipelines")).toBe(true);
    expect(grants.grantCovers(g("az pipelines"), "az", "repos")).toBe(false);
    expect(grants.grantCovers(g("az pipelines"), "az")).toBe(false);
    expect(grants.grantCovers(g("az"), "az", "repos")).toBe(true);
    expect(grants.grantCovers(g("git"), "gh")).toBe(false);
    expect(grants.grantCovers([], "git")).toBe(false);
  });
});

describe("guard/grants: reading the file", () => {
  it("a missing file, an unreadable one and a malformed one grant nothing and never throw", () => {
    const file = fresh();
    expect(grants.readGrants(file, NOW)).toEqual([]);
    mkdirSync(file, { recursive: true }); // a directory where the file should be
    expect(grants.readGrants(file, NOW)).toEqual([]);
    const bad = fresh();
    mkdirSync(join(bad, ".."), { recursive: true });
    writeFileSync(bad, "{ nope");
    expect(grants.readGrants(bad, NOW)).toEqual([]);
  });
});

describe("guard/grants: adding, listing and revoking", () => {
  it("adds a grant, private to the user, and lists it", () => {
    const file = fresh();
    const g = grants.addGrant(file, "kubectl", 600, NOW);
    expect(g).toEqual({ unit: "kubectl", expiresAt: NOW + 600_000 });
    expect(grants.readGrants(file, NOW)).toEqual([g]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(file, "..")).mode & 0o777).toBe(0o700);
  });

  it("a second grant for the same unit replaces the first; other units stay", () => {
    const file = fresh();
    grants.addGrant(file, "kubectl", 600, NOW);
    grants.addGrant(file, "az pipelines", 600, NOW);
    grants.addGrant(file, "kubectl", 1200, NOW);
    expect(grants.readGrants(file, NOW)).toEqual([
      { unit: "az pipelines", expiresAt: NOW + 600_000 },
      { unit: "kubectl", expiresAt: NOW + 1_200_000 },
    ]);
  });

  it("refuses a duration outside 1 second to the ceiling, and writes nothing", () => {
    const file = fresh();
    for (const ttl of [0, -5, NaN, Infinity, grants.MAX_TTL_SECONDS + 1]) {
      expect(() => grants.addGrant(file, "kubectl", ttl, NOW), String(ttl)).toThrow(grants.GrantError);
    }
    expect(() => grants.addGrant(file, "kubectl", grants.MAX_TTL_SECONDS, NOW)).not.toThrow();
    const empty = fresh();
    expect(() => grants.addGrant(empty, "kubectl", 0, NOW)).toThrow();
    expect(grants.readGrants(empty, NOW)).toEqual([]);
  });

  it("refuses a unit that is not one command or one form", () => {
    const file = fresh();
    for (const unit of ["", "*", "a b c d e", "kubectl;rm", "-f"]) {
      expect(() => grants.addGrant(file, unit, 60, NOW), unit).toThrow(grants.GrantError);
    }
  });

  it("drops expired and invalid grants when it rewrites the file", () => {
    const file = fresh();
    grants.addGrant(file, "old", 60, NOW);
    grants.addGrant(file, "kubectl", 600, NOW + 2 * MIN);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain('"old"');
  });

  it("revokes one unit and says whether there was one", () => {
    const file = fresh();
    grants.addGrant(file, "kubectl", 600, NOW);
    grants.addGrant(file, "az pipelines", 600, NOW);
    expect(grants.revokeGrant(file, "kubectl", NOW)).toBe(true);
    expect(grants.readGrants(file, NOW).map((g) => g.unit)).toEqual(["az pipelines"]);
    expect(grants.revokeGrant(file, "kubectl", NOW)).toBe(false);
    expect(grants.revokeGrant(fresh(), "kubectl", NOW)).toBe(false);
  });

  it("a write that cannot happen is a typed error, not a half-written file", () => {
    const file = fresh();
    mkdirSync(join(file, ".."), { recursive: true });
    chmodSync(join(file, ".."), 0o500);
    try {
      if (process.getuid?.() === 0) return; // root can write anywhere
      expect(() => grants.addGrant(file, "kubectl", 60, NOW)).toThrow(grants.GrantError);
    } finally {
      chmodSync(join(file, ".."), 0o700);
    }
  });
});

describe("guard/grants: how specific a glob pattern is", () => {
  it("counts a literal character or a whole bracket expression as one position, and a wildcard or backslash as none", () => {
    const cases: Array<[string, number]> = [
      ["guard-grants.json", 17],
      ["guard-gran?s.json", 16],
      ["guard-gr[a]nts.json", 17],
      ["guard-gr[a-z]nts.json", 17],
      ["guard-gr[!x]nts.json", 17],
      ["[gG][uU][aA][rR][dD]-[gG]r*.json", 13],
      ["[WorkInProgress.Services.Reqord.Specifications*]*", 1],
      ["[Contoso.Billing]*", 1],
      ["[]x]*", 1],
      ["guard[x", 7],
      ["a]b", 3],
      ["\\*guard", 5],
      ["*", 0],
      ["", 0],
    ];
    for (const [pattern, positions] of cases) expect(grants.globPositions(pattern), pattern).toBe(positions);
  });

  it("counts a ? as one position only for a rule that asks for it", () => {
    expect(grants.globPositions("devenv-guard-c?l")).toBe(15);
    expect(grants.globPositions("devenv-guard-c?l", { countQuestionMarks: true })).toBe(16);
    expect(grants.globPositions("??????????????", { countQuestionMarks: true })).toBe(14);
    expect(grants.globPositions("[?]x", { countQuestionMarks: true })).toBe(2);
  });

  it("agrees with globRegExp on what a bracket expression is", () => {
    for (const pattern of ["guard[x", "[gG]uard*"]) {
      const re = grants.globRegExp(pattern);
      expect(re, pattern).not.toBeNull();
    }
    expect(grants.globRegExp("guard[x")?.test("guard[x")).toBe(true);
  });
});
