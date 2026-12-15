// guard-ctl.ts — what the command guard knows about the user's switch for itself.
//
// `devenv-guard-ctl` turns the guard on, turns it off and reports its state. Turning it off is the
// one act that removes every other protection, so it is the user's alone: the engine refuses every
// agent call to the tool, and every agent write to the opt-out file the tool manages, whatever the
// descriptors say. The tool and the file have different names, so this module names both.
//
// Node built-ins only: the engine loads this inside the guarded path.
import { posix } from "node:path";
import { globRegExp } from "./grants.ts";
import { braceSpellings } from "./unlisted.ts";

/** The tool that turns the guard on or off. The engine refuses it from every agent call. */
export const CTL_TOOL = "devenv-guard-ctl";

/** The user's tool that unlocks the toolbox's read-only trees. Refused like the control tool, in the same spellings. */
export const LOCK_TOOL = "devenv-guard-lock";

/** The file whose presence turns the guard off at the next setup run. */
export const OPT_OUT_FILE = "guard-disabled";

const TOOL_EXTENSIONS = [".ts", ".js", ".mjs", ".cjs", ".sh"];

/** True when a word names the control tool: its stub or its source, by any path (`devenv-guard-ctl`,
 *  `tools/devenv-guard-ctl`, `tools/ts/devenv-guard-ctl.ts`). Only the file name counts, so
 *  `devenv-guard-ctl.test.ts` and `guard-ctl.ts` are other files. */
export function namesCtlTool(word: string): boolean {
  const base = posix.basename(word);
  return base === CTL_TOOL || TOOL_EXTENSIONS.some((ext) => base === `${CTL_TOOL}${ext}`);
}

/** True when text, such as the program string of `awk` or `python3 -c`, mentions the control tool as a token: the name,
 *  optionally with a script extension, not part of a longer name. */
export function mentionsCtlTool(text: string): boolean {
  return /(^|[^A-Za-z0-9_.-])devenv-guard-ctl(\.(ts|js|mjs|cjs|sh))?(?![A-Za-z0-9_.-])/.test(text);
}

/** True when a word names the lock tool: its stub or its source, by any path (the file name only, as for the control tool). */
export function namesLockTool(word: string): boolean {
  const base = posix.basename(word);
  return base === LOCK_TOOL || TOOL_EXTENSIONS.some((ext) => base === `${LOCK_TOOL}${ext}`);
}

/** True when text mentions the lock tool as a token: the name, optionally with a script extension, not part of a longer name. */
export function mentionsLockTool(text: string): boolean {
  return /(^|[^A-Za-z0-9_.-])devenv-guard-lock(\.(ts|js|mjs|cjs|sh))?(?![A-Za-z0-9_.-])/.test(text);
}

/** True when a word names the opt-out file or its write-in-progress file, by any path. */
export function namesOptOutFile(word: string): boolean {
  const base = posix.basename(word);
  return base === OPT_OUT_FILE || base === `${OPT_OUT_FILE}.part`;
}

/** True when text mentions the opt-out file as a token, anywhere in it: the name, not part of a longer name. */
export function mentionsOptOutFile(text: string): boolean {
  return /(^|[^A-Za-z0-9_.-])guard-disabled(\.part)?(?![A-Za-z0-9_.-])/.test(text);
}

const STEP_SCRIPTS = ["claude-guard", "copilot-guard"];
const STEP_FILES = [...STEP_SCRIPTS, "setup"].flatMap((name) => TOOL_EXTENSIONS.map((ext) => `${name}${ext}`));

/** A word as the shell would read it from `cwd`: a path with `.`, `..` and doubled slashes collapsed, joined to the
 *  working directory when it is relative and the directory is known. */
function settle(word: string, cwd: string | null): string {
  const joined = !word.startsWith("/") && !word.startsWith("~") && cwd !== null ? `${cwd}/${word}` : word;
  return posix.normalize(joined);
}

/** True when a word could name a guard step: the name itself, or a glob that matches one. */
function stepWord(base: string): boolean {
  if (STEP_FILES.includes(base)) return true;
  if (!/[?*[]/.test(base)) return false;
  const re = globRegExp(base);
  return re !== null && STEP_FILES.some((n) => re.test(n));
}

/** True when a word names one of the setup steps that install or remove the guard's hooks (`tools/ts/setup-steps/claude-guard.ts`),
 *  or the setup orchestrator that runs them (`tools/ts/setup.ts`, `tools/setup`), in any path spelling or as a pattern that matches
 *  one. Running one applies the opt-out file at once, so an agent run of any of them is the same act as running the control tool.
 *  `cwd` is the directory a relative word is read from. */
export function namesGuardStep(word: string, cwd: string | null = null): boolean {
  const spellings = braceSpellings(word);
  if (spellings === null) return /guard|setup/.test(word);
  return spellings.some((w) => {
    const settled = settle(w, cwd);
    const base = posix.basename(settled);
    // The domain libraries share the steps' names but are not run as steps.
    if (/(^|\/)lib\/domain\//.test(settled)) return false;
    if (STEP_SCRIPTS.some((name) => TOOL_EXTENSIONS.some((ext) => base === `${name}${ext}`)) || (/[?*[]/.test(base) && stepWord(base) && /(^|\/)tools\/ts\//.test(settled))) return true;
    const inTools = /(^|\/)tools\/ts\/[^/]+$/.test(settled) || /(^|\/)tools\/ts$/.test(posix.dirname(settled));
    if (TOOL_EXTENSIONS.some((ext) => base === `setup${ext}`)) return inTools || /(^|\/)ts\/setup\.[a-z]+$/.test(settled);
    if (base === "setup") return /(^|\/)tools\/setup$/.test(settled);
    if (/[?*[]/.test(base)) {
      const re = globRegExp(base);
      if (re !== null && re.test("setup") && /(^|\/)tools$/.test(posix.dirname(settled))) return true;
      return stepWord(base) && inTools;
    }
    return false;
  });
}

/** True when text mentions a guard step script as a token (a program string that runs it). */
export function mentionsGuardStep(text: string): boolean {
  return /(^|[^A-Za-z0-9_.-])(claude-guard|copilot-guard)\.(ts|js|mjs|cjs|sh)(?![A-Za-z0-9_.-])|(^|[^A-Za-z0-9_.-])tools\/(ts\/setup\.(ts|js|mjs|cjs)|setup)(?![A-Za-z0-9_.-])/.test(text);
}

const GUARD_CODE_PATHS: readonly RegExp[] = [
  /(^|\/)tools\/guard(\/|$)/,
  /(^|\/)tools\/lib\/domain\/tier-resolve\.ts$/,
  /(^|\/)tools\/config\/[^/]*command-descriptors\.ya?ml$/,
  // The code that installs, switches and checks the guard: a silent edit there takes effect at the next setup run.
  /(^|\/)tools\/ts\/setup-steps\/(claude|copilot)-guard\.ts$/,
  /(^|\/)tools\/lib\/domain\/(claude-guard|copilot-guard|guard-[a-z-]+)\.ts$/,
  /(^|\/)tools\/ts\/(devenv-guard-[a-z-]+|guard-[a-z-]+|setup)\.ts$/,
];
const COPILOT_HOOKS = /(^|\/)(\.copilot|\$\{?COPILOT_HOME\}?)\/hooks(\/|$)/;
const GUARD_CODE_NAMES = ["guard", "tier-resolve.ts", "builtin-command-descriptors.yaml", "curated-command-descriptors.yaml"];

/** True when one settled path, with no brace, names guard code. */
function oneGuardCodePath(path: string): boolean {
  if (posix.basename(path) === "devenv-guard.json") return !path.startsWith("/tmp/");
  // The Copilot hooks directory holds the guard's hook file: removing or replacing the directory, or a pattern in it that could
  // name the file, reaches it.
  if (COPILOT_HOOKS.test(path)) {
    const tail = path.slice(path.search(COPILOT_HOOKS)).split("/").slice(2).filter((x) => x !== "");
    if (tail.length === 0) return true;
    const last = tail[tail.length - 1] as string;
    const re = /[?*[]/.test(last) ? globRegExp(last) : null;
    if (re !== null && re.test("devenv-guard.json")) return true;
  }
  if (path.startsWith("/tmp/")) return false;
  // A lead that names the repository or the home (`$PWD`, `$(git rev-parse --show-toplevel)`) is known well enough to read the literal tail
  // after it; any other variable (a scratch directory held in `$S`) is not.
  const tail = /[$`]/.test(path) ? path.replace(/^(\$PWD|\$\{PWD\}|\$OLDPWD|\$HOME|\$\{HOME\}|\$\(pwd\)|\$\(git rev-parse[^)]*\)|\$\(dirname[^)]*\))\//, "") : path;
  if (/[$`]/.test(tail)) return false;
  if (GUARD_CODE_PATHS.some((re) => re.test(tail))) return true;
  // A glob segment that could name `guard` right under a `tools` directory, or a glob last segment that could name guard code.
  const parts = tail.split("/");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    if (!/[?*[]/.test(part) || part.replace(/[?*[\]]/g, "").length < 2) continue;
    const re = globRegExp(part);
    if (re === null) continue;
    if (parts[i - 1] === "tools" && i < parts.length && re.test("guard")) return true;
    if (i === parts.length - 1 && GUARD_CODE_NAMES.slice(1).some((n) => re.test(n)) && /(^|\/)tools\/(lib|config)\//.test(tail)) return true;
  }
  return false;
}

/** True when a word names a file that holds the guard's own code, rules, tier resolver, descriptors or hook: the Copilot hook file,
 *  or anything in a `tools/guard` directory (the engine, the rules, the policy and the tier snapshot). The word is read the way the
 *  shell reads it: braces expanded, `.` and `..` collapsed, `key=path` arguments (`dd of=`) and `--target-directory=` unwrapped, a
 *  relative path joined to `cwd`. A path built from a variable, and one under `/tmp` (a scratch copy), is not the guard's. */
export function namesGuardCode(word: string, cwd: string | null = null): boolean {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(word)) return false;
  const value = /^(?:of|--target-directory|--directory|--output)=(.+)$/s.exec(word)?.[1] ?? word;
  const spellings = braceSpellings(value);
  if (spellings === null) return /tools|guard/.test(value);
  return spellings.some((w) => oneGuardCodePath(settle(w, cwd)));
}
