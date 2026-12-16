// path-compat.ts (git hook runner) — fails a commit, or CI with --all, on a path that cannot be checked out on a Windows
// or Mac host, and prints advisory warnings when the checkout itself shows host file-system semantics. Rules live in
// tools/lib/domain/path-compat.ts.
//   node tools/internal/path-compat.ts          staged paths (the pre-commit hook)
//   node tools/internal/path-compat.ts --all    every tracked path (CI)
import { execFileSync } from "node:child_process";
import { checkPaths, hostConfigWarnings, type TrackedEntry } from "../lib/domain/path-compat.ts";

const git = (args: string[]): string => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const configValue = (key: string): string | undefined => {
  try {
    return git(["config", "--get", key]).trim();
  } catch {
    return undefined;
  }
};

const all = git(["ls-files", "-z"]).split("\0").filter(Boolean);
const entries: TrackedEntry[] = git(["ls-files", "-s", "-z"])
  .split("\0")
  .filter(Boolean)
  .map((line) => ({ mode: line.split(" ")[0] ?? "", path: line.slice(line.indexOf("\t") + 1) }));
const checked = process.argv.includes("--all") ? all : git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]).split("\0").filter(Boolean);

for (const warning of hostConfigWarnings({ "core.ignorecase": configValue("core.ignorecase"), "core.filemode": configValue("core.filemode"), "core.symlinks": configValue("core.symlinks"), "core.autocrlf": configValue("core.autocrlf") })) {
  console.warn(`path-compat: warning: ${warning}`);
}
const problems = checkPaths(checked, all, entries);
for (const p of problems) console.error(`path-compat: ${p.path} ${p.problem}`);
if (problems.length > 0) {
  console.error("path-compat: these paths cannot be checked out on every host. Rename them, or fix the mode, and commit again.");
  process.exit(1);
}
