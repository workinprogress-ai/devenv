// harness/fork-impact.ts — which changed paths can affect the fork suites.
//
// The fork tests spawn fork-export, fork-sync and fork-setup as child processes, so vitest's import
// graph (`vitest related`) cannot link them to the tool sources. This module computes the link from
// the sources instead: the relative-import closure of the three fork tools, plus the paths the tools
// and the tests read at runtime without importing them. An opt-in runner flag uses it to skip the
// fork suites when a diff touches none of it. It is conservative by construction: anything it cannot
// resolve or read keeps the fork suites in.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_MISUSE } from "../../../lib/core/exit-codes.ts";

/** The tools the fork suites spawn; their import closure is the code the suites exercise. */
export const FORK_TOOLS = ["tools/ts/fork-export.ts", "tools/ts/fork-sync.ts", "tools/ts/fork-setup.ts"] as const;

/** Single files the fork tools or tests read at runtime without importing them. */
export const FORK_FIXED_FILES = [
  "tools/config/fork-surfaces.yml", // read by lib/domain/fork/surfaces.ts at runtime
  "tools/tests/run-devenv-tests.sh",
  "vitest.config.ts",
  "package.json",
  "pnpm-lock.yaml",
] as const;

/** Path prefixes whose every file can change fork-suite behavior. */
export const FORK_FIXED_PREFIXES = [
  "tools/tests/ts/fork-", // the fork test files themselves
  "tools/tests/ts/harness/", // shared fixture, pty drivers, hermetic env
  "tools/tests/fixtures/", // fixture config every worker copies
] as const;

export interface ForkImpact {
  /** Repo-relative files in the import closure of the fork tools. */
  closure: Set<string>;
  /** Relative imports that did not resolve to a file; any of them forces a full run. */
  unresolved: string[];
}

/** Relative module specifiers (static, re-export, dynamic and require forms) in a TypeScript source. */
export function relativeImports(source: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /\bfrom\s*["'](\.{1,2}\/[^"']+)["']/g,
    /\bimport\s*["'](\.{1,2}\/[^"']+)["']/g,
    /\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g,
    /\brequire\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) for (const m of source.matchAll(re)) found.add(m[1] as string);
  return [...found];
}

function resolveSpecifier(root: string, fromFile: string, spec: string): string | undefined {
  const base = normalize(join(dirname(fromFile), spec));
  for (const candidate of [base, `${base}.ts`, join(base, "index.ts")]) {
    if (/\.[a-z]+$/.test(candidate) && existsSync(join(root, candidate))) return candidate;
  }
  return undefined;
}

/** The import closure of ENTRIES (repo-relative), read from ROOT. */
export function importClosure(root: string, entries: readonly string[]): ForkImpact {
  const closure = new Set<string>();
  const unresolved: string[] = [];
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (closure.has(file)) continue;
    if (!existsSync(join(root, file))) {
      unresolved.push(file);
      continue;
    }
    closure.add(file);
    for (const spec of relativeImports(readFileSync(join(root, file), "utf8"))) {
      const resolved = resolveSpecifier(root, file, spec);
      if (resolved === undefined) unresolved.push(`${file} -> ${spec}`);
      else queue.push(resolved);
    }
  }
  return { closure, unresolved };
}

/** Whether CHANGED paths touch the fork impact set; REASON names the first match or the reason to run. */
export function touchesForkImpact(changed: readonly string[], impact: ForkImpact): { touched: boolean; reason: string } {
  if (impact.unresolved.length > 0) return { touched: true, reason: `unresolved import ${impact.unresolved[0]}` };
  for (const path of changed) {
    const p = normalize(path);
    if (impact.closure.has(p)) return { touched: true, reason: `${p} is imported by a fork tool` };
    if ((FORK_FIXED_FILES as readonly string[]).includes(p)) return { touched: true, reason: `${p} is read by the fork suites` };
    const prefix = FORK_FIXED_PREFIXES.find((x) => p.startsWith(x));
    if (prefix !== undefined) return { touched: true, reason: `${p} is under ${prefix}` };
  }
  return { touched: false, reason: `${changed.length} changed path(s), none in the fork impact set` };
}

/** The impact for the checkout at ROOT. */
export function forkImpact(root: string): ForkImpact {
  return importClosure(root, FORK_TOOLS);
}

function git(root: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  return { ok: r.status === 0, out: r.stdout ?? "" };
}

/** Paths that differ from the merge base with BASE: committed, staged, unstaged and untracked. */
export function changedPathsSince(root: string, base: string): string[] | undefined {
  const mb = git(root, ["merge-base", base, "HEAD"]);
  if (!mb.ok || mb.out.trim() === "") return undefined;
  const tracked = git(root, ["diff", "--name-only", mb.out.trim()]);
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard"]);
  if (!tracked.ok || !untracked.ok) return undefined;
  return [...tracked.out.split("\n"), ...untracked.out.split("\n")].filter((l) => l !== "");
}

/** `skip: <reason>` when the fork suites cannot be affected, otherwise `run: <reason>`. */
export function decide(root: string, base: string): string {
  const changed = changedPathsSince(root, base);
  if (changed === undefined) return `run: cannot compute the diff against ${base}`;
  const verdict = touchesForkImpact(changed, forkImpact(root));
  return `${verdict.touched ? "run" : "skip"}: ${verdict.reason}`;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const base = process.argv[2];
  if (base === undefined || base === "") {
    console.error("usage: fork-impact.ts <base-ref> [root]");
    process.exit(EXIT_MISUSE);
  }
  const root = process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
  console.log(decide(root, base));
}
