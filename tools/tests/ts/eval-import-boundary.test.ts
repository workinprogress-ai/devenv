// eval-import-boundary: the eval library holds the stub provider and the workspace
// builder, which exist to run fixtures. Only the rule-test command, the arm runner and
// tests may reach it; no other tool or library module imports it.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");
const TOOLS = join(REPO_ROOT, "tools");
const EVAL_LIB = join(TOOLS, "lib", "eval") + sep;
const ALLOWED_FILES = new Set([join(TOOLS, "internal", "rule-test.ts")]);
const ALLOWED_DIRS = [EVAL_LIB, join(TOOLS, "tests") + sep];
const SKIPPED_DIRS = new Set(["node_modules", "cache", ".git"]);

function tsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIPPED_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) tsFiles(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
  return out;
}

const SPECIFIER = /(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g;

function importsOfEvalLib(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const hits: string[] = [];
  for (const m of text.matchAll(SPECIFIER)) {
    const spec = m[1] as string;
    if (!spec.startsWith(".")) continue;
    const target = resolve(dirname(file), spec);
    if (target.startsWith(EVAL_LIB) || target === EVAL_LIB.slice(0, -1)) hits.push(spec);
  }
  return hits;
}

describe("eval library import boundary", () => {
  const files = tsFiles(TOOLS);

  it("finds the library and its importers", () => {
    expect(files.some((f) => f.startsWith(EVAL_LIB))).toBe(true);
    expect(files.some((f) => f.endsWith(join("tests", "evals", "run-arms.ts")))).toBe(true);
  });

  it("is imported only by the rule-test command, the arm runner and tests", () => {
    const offenders: string[] = [];
    for (const file of files) {
      if (ALLOWED_FILES.has(file) || ALLOWED_DIRS.some((d) => file.startsWith(d))) continue;
      const hits = importsOfEvalLib(file);
      if (hits.length > 0) offenders.push(`${relative(REPO_ROOT, file)} imports ${hits.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("the scan itself sees an import of the library when one exists", () => {
    const runner = join(TOOLS, "tests", "evals", "run-arms.ts");
    expect(importsOfEvalLib(runner).length).toBeGreaterThan(0);
  });
});
