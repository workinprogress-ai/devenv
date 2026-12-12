// guard-ctl.ts — what the command guard knows about the user's switch for itself.
//
// `devenv-guard-ctl` turns the guard on, turns it off and reports its state. Turning it off is the
// one act that removes every other protection, so it is the user's alone: the engine refuses every
// agent call to the tool, and every agent write to the opt-out file the tool manages, whatever the
// descriptors say. The tool and the file have different names, so this module names both.
//
// Node built-ins only: the engine loads this inside the guarded path.
import { posix } from "node:path";

/** The tool that turns the guard on or off. The engine refuses it from every agent call. */
export const CTL_TOOL = "devenv-guard-ctl";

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

/** True when a word names the opt-out file or its write-in-progress file, by any path. */
export function namesOptOutFile(word: string): boolean {
  const base = posix.basename(word);
  return base === OPT_OUT_FILE || base === `${OPT_OUT_FILE}.part`;
}

/** True when text mentions the opt-out file as a token, anywhere in it: the name, not part of a longer name. */
export function mentionsOptOutFile(text: string): boolean {
  return /(^|[^A-Za-z0-9_.-])guard-disabled(\.part)?(?![A-Za-z0-9_.-])/.test(text);
}
