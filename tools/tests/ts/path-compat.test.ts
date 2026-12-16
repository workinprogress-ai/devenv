import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_PATH_LENGTH, caseCollisions, checkPaths, hostConfigWarnings, modeProblems, pathProblems } from "../../lib/domain/path-compat.ts";

describe("pathProblems", () => {
  it("accepts ordinary paths", () => {
    for (const p of ["tools/ts/a.ts", "docs/Command-Guard.md", ".husky/pre-commit", "a b/c.txt", "x/Aux-notes.md"]) expect(pathProblems(p), p).toEqual([]);
  });

  it("refuses characters Windows forbids", () => {
    for (const p of ["a/b:c.txt", "a/b?.txt", "a/b*.txt", 'a/"q".txt', "a/b<c>.txt", "a/b|c.txt", "a/b\tc.txt"]) expect(pathProblems(p).length, p).toBeGreaterThan(0);
  });

  it("refuses a name that ends in a dot or a space, in any segment", () => {
    expect(pathProblems("a/b.")).toHaveLength(1);
    expect(pathProblems("a /b")).toHaveLength(1);
    expect(pathProblems("a/b /c")).toHaveLength(1);
  });

  it("refuses reserved device names, with or without an extension, in any segment and any case", () => {
    for (const p of ["con", "a/NUL.txt", "aux/x", "a/Com1.log", "lpt9.md"]) expect(pathProblems(p).length, p).toBeGreaterThan(0);
    for (const p of ["console.ts", "a/com10.txt", "a/nullable.ts"]) expect(pathProblems(p), p).toEqual([]);
  });

  it("refuses a path over the length limit", () => {
    expect(pathProblems("a/".repeat(MAX_PATH_LENGTH / 2) + "b")).toHaveLength(1);
    expect(pathProblems("a".repeat(MAX_PATH_LENGTH))).toEqual([]);
  });
});

describe("caseCollisions", () => {
  it("groups the spellings that differ only in case", () => {
    expect(caseCollisions(["docs/A.md", "docs/a.md", "docs/b.md"])).toEqual([["docs/A.md", "docs/a.md"]]);
    expect(caseCollisions(["a/B", "a/b/c", "A/b"])).toEqual([["a/B", "A/b"].sort()]);
  });
});

describe("checkPaths", () => {
  it("judges only the checked paths, but looks for collisions among all of them", () => {
    const all = ["docs/Readme.md", "docs/README.md", "bad:name.txt"];
    const found = checkPaths(["docs/README.md"], all);
    expect(found).toEqual([{ path: "docs/README.md", problem: "differs only in case from 'docs/Readme.md'" }]);
  });

  it("flags a shell script without the executable bit, and nothing else about modes", () => {
    const entries = [
      { path: "a.sh", mode: "100644" },
      { path: "b.sh", mode: "100755" },
      { path: "c.bash", mode: "100644" },
    ];
    expect(modeProblems(entries).map((p) => p.path)).toEqual(["a.sh"]);
    expect(checkPaths(["b.sh", "c.bash"], ["b.sh", "c.bash"], entries)).toEqual([]);
  });
});

describe("hostConfigWarnings", () => {
  it("warns about a checkout with host file-system semantics, and is quiet on a Linux one", () => {
    expect(hostConfigWarnings({ "core.ignorecase": "false", "core.filemode": "true", "core.symlinks": "true", "core.autocrlf": "false" })).toEqual([]);
    expect(hostConfigWarnings({ "core.ignorecase": "true", "core.filemode": "false", "core.symlinks": "false", "core.autocrlf": "true" })).toHaveLength(4);
    expect(hostConfigWarnings({})).toEqual([]);
  });
});

describe("the git hook runner", () => {
  it("passes a clean repository and fails a staged path Windows cannot hold", () => {
    const repo = mkdtempSync(join(tmpdir(), "path-compat-"));
    try {
      const git = (...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      git("init", "-q");
      mkdirSync(join(repo, "d"));
      writeFileSync(join(repo, "d", "ok.txt"), "x");
      git("add", "-A");
      const run = (...extra: string[]): { status: number; err: string } => {
        try {
          execFileSync(process.execPath, [join(import.meta.dirname, "..", "..", "internal", "path-compat.ts"), ...extra], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
          return { status: 0, err: "" };
        } catch (e) {
          const err = e as { status: number; stderr: string };
          return { status: err.status, err: err.stderr };
        }
      };
      expect(run().status).toBe(0);
      writeFileSync(join(repo, "d", "con.txt"), "x");
      git("add", "-A");
      const bad = run();
      expect(bad.status).toBe(1);
      expect(bad.err).toContain("reserved Windows device name");
      expect(run("--all").status).toBe(1);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
