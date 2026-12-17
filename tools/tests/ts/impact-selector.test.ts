// The impact selector decides when the opt-in lane may skip the fork suites. A wrong "skip" hides a
// regression, so these tests pin the conservative cases: shared libraries, the harness, runtime-read
// files and anything unresolvable all keep the fork suites in.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FORK_FIXED_FILES,
  FORK_FIXED_PREFIXES,
  FORK_TOOLS,
  decide,
  forkImpact,
  importClosure,
  relativeImports,
  touchesForkImpact,
} from "./harness/fork-impact.ts";
import { REPO_ROOT } from "./harness/run-tool.ts";

let tmp = "";
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "devenv-impact-test-"));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function put(root: string, path: string, body: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), body);
}

describe("relativeImports", () => {
  it("finds static, multi-line, re-export, side-effect, dynamic and require specifiers", () => {
    const src = [
      'import { a } from "./a.ts";',
      "import {\n  b,\n  c,\n} from '../lib/b.ts';",
      'export * from "./reexport.ts";',
      'import "./side-effect.ts";',
      'const m = await import("./dynamic.ts");',
      'const r = require("./cjs.ts");',
      'import { fs } from "node:fs";',
      'import pkg from "vitest";',
    ].join("\n");
    expect(relativeImports(src).sort()).toEqual(
      ["../lib/b.ts", "./a.ts", "./cjs.ts", "./dynamic.ts", "./reexport.ts", "./side-effect.ts"].sort(),
    );
  });
});

describe("importClosure", () => {
  it("follows imports transitively, resolves index and extension-less specifiers, and survives a cycle", () => {
    const root = join(tmp, "closure");
    put(root, "tools/ts/entry.ts", 'import "../lib/dir/index.ts";\nimport "../lib/bare";\n');
    put(root, "tools/lib/dir/index.ts", 'import "./leaf.ts";\n');
    put(root, "tools/lib/dir/leaf.ts", 'import "../../ts/entry.ts";\n'); // cycle back to the entry
    put(root, "tools/lib/bare.ts", "export const x = 1;\n");
    put(root, "tools/lib/unrelated.ts", "export const y = 2;\n");
    const r = importClosure(root, ["tools/ts/entry.ts"]);
    expect([...r.closure].sort()).toEqual(
      ["tools/lib/bare.ts", "tools/lib/dir/index.ts", "tools/lib/dir/leaf.ts", "tools/ts/entry.ts"].sort(),
    );
    expect(r.unresolved).toEqual([]);
  });

  it("reports an import it cannot resolve", () => {
    const root = join(tmp, "unresolved");
    put(root, "tools/ts/entry.ts", 'import "../lib/missing.ts";\n');
    const r = importClosure(root, ["tools/ts/entry.ts"]);
    expect(r.unresolved).toEqual(["tools/ts/entry.ts -> ../lib/missing.ts"]);
  });
});

describe("touchesForkImpact", () => {
  const impact = { closure: new Set(["tools/lib/core/change-id.ts", "tools/ts/fork-sync.ts"]), unresolved: [] as string[] };

  it("selects the fork suites for the surfaces config the fork libraries read at runtime", () => {
    // Hardcoded on purpose: the loop below iterates the shipped list, so it cannot notice an entry vanishing.
    expect(touchesForkImpact(["tools/config/fork-surfaces.yml"], impact).touched).toBe(true);
    expect(readFileSync(join(REPO_ROOT, "tools/lib/domain/fork/surfaces.ts"), "utf8")).toContain("fork-surfaces.yml");
  });

  it("selects the fork suites for a file a fork tool imports", () => {
    expect(touchesForkImpact(["README.md", "tools/lib/core/change-id.ts"], impact).touched).toBe(true);
  });

  it.each([...FORK_FIXED_FILES])("selects the fork suites for the runtime-read file %s", (file) => {
    expect(touchesForkImpact([file], impact).touched).toBe(true);
  });

  it.each([
    "tools/tests/ts/harness/pty.ts",
    "tools/tests/ts/fork-export.test.ts",
    "tools/tests/fixtures/devenv.test.config",
  ])("selects the fork suites for %s under a fixed prefix", (file) => {
    expect(touchesForkImpact([file], impact).touched).toBe(true);
  });

  it("does not select them for an unrelated tool, docs or another test", () => {
    const r = touchesForkImpact(["tools/ts/issue-get.ts", "docs/Workflow.md", "tools/tests/ts/issue-get.test.ts"], impact);
    expect(r.touched).toBe(false);
  });

  it("does not select them for an empty diff", () => {
    expect(touchesForkImpact([], impact).touched).toBe(false);
  });

  it("selects them whenever an import could not be resolved, whatever changed", () => {
    expect(touchesForkImpact(["docs/Workflow.md"], { ...impact, unresolved: ["x -> ./y"] }).touched).toBe(true);
  });

  it("normalizes a path before matching", () => {
    expect(touchesForkImpact(["tools/lib/../lib/core/change-id.ts"], impact).touched).toBe(true);
  });
});

describe("the computed impact set of this checkout", () => {
  const impact = forkImpact(REPO_ROOT);

  it("resolves every import of the fork tools", () => {
    expect(impact.unresolved).toEqual([]);
  });

  it("contains every relative import of the three fork tools, derived here line by line", () => {
    for (const tool of FORK_TOOLS) {
      expect(impact.closure.has(tool)).toBe(true);
      const lines = readFileSync(join(REPO_ROOT, tool), "utf8").split("\n");
      for (const m of lines.flatMap((l) => (/from "(\.\.?\/[^"]+)"/.exec(l) ?? []).slice(1))) {
        expect(impact.closure.has(normalize(join(dirname(tool), m))), `${tool} imports ${m}`).toBe(true);
      }
    }
  });

  it("includes the shared libraries the fork tools use and excludes an unrelated tool", () => {
    expect(touchesForkImpact(["tools/lib/core/change-id.ts"], impact).touched).toBe(true);
    expect(touchesForkImpact(["tools/lib/domain/fork/twin.ts"], impact).touched).toBe(true);
    expect(existsSync(join(REPO_ROOT, "tools/ts/issue-get.ts"))).toBe(true);
    expect(touchesForkImpact(["tools/ts/issue-get.ts"], impact).touched).toBe(false);
  });

  it("names only fixed paths that exist, so a rename cannot leave a stale entry behind", () => {
    for (const f of FORK_FIXED_FILES) expect(existsSync(join(REPO_ROOT, f)), f).toBe(true);
    for (const prefix of FORK_FIXED_PREFIXES) {
      if (prefix.endsWith("/")) {
        expect(existsSync(join(REPO_ROOT, prefix)), prefix).toBe(true);
      } else {
        const base = prefix.slice(dirname(prefix).length + 1);
        expect(readdirSync(join(REPO_ROOT, dirname(prefix))).some((e) => e.startsWith(base)), prefix).toBe(true);
      }
    }
  });
});

describe("decide against a git checkout", () => {
  const git = (root: string, ...args: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", root, ...args], { encoding: "utf8" });
  let root = "";

  beforeAll(() => {
    root = join(tmp, "repo");
    put(root, "tools/ts/fork-export.ts", 'import "../lib/core/change-id.ts";\n');
    put(root, "tools/ts/fork-sync.ts", 'import "../lib/core/change-id.ts";\n');
    put(root, "tools/ts/fork-setup.ts", "export {};\n");
    put(root, "tools/lib/core/change-id.ts", "export const v = 1;\n");
    put(root, "tools/ts/other.ts", "export {};\n");
    put(root, "docs/note.md", "note\n");
    git(root, "init", "-b", "master");
    git(root, "add", "-A");
    git(root, "commit", "-m", "init");
    git(root, "checkout", "-b", "work");
  });

  it("skips for an unrelated committed change", () => {
    put(root, "tools/ts/other.ts", "export const z = 1;\n");
    git(root, "commit", "-am", "other");
    expect(decide(root, "master").startsWith("skip:")).toBe(true);
  });

  it("runs for an uncommitted change to a file a fork tool imports", () => {
    put(root, "tools/lib/core/change-id.ts", "export const v = 2;\n");
    const v = decide(root, "master");
    expect(v.startsWith("run:")).toBe(true);
    expect(v).toContain("tools/lib/core/change-id.ts");
    git(root, "checkout", "--", "tools/lib/core/change-id.ts");
  });

  it("runs for an untracked file under a fixed prefix", () => {
    put(root, "tools/tests/ts/harness/new-helper.ts", "export {};\n");
    expect(decide(root, "master").startsWith("run:")).toBe(true);
    rmSync(join(root, "tools/tests"), { recursive: true, force: true });
  });

  it("runs when the base ref does not exist", () => {
    expect(decide(root, "no-such-ref").startsWith("run:")).toBe(true);
  });
});
