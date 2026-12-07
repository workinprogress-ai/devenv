// instruction-layers.ts — reads the instruction layer files of a repository and composes them.
//
// The composition function itself is pure (instruction-compose.ts); this module is the file
// reading the callers share: the bootstrap step that writes the composed file, the lint and the
// rule-test command. A missing rules file counts as zero rules (the layer is optional), so
// before any rule is moved out the composed text equals the instructions file.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { composeInstructions, formatComposeError, type ComposeInput, type LayerText } from "./instruction-compose.ts";

export const INSTRUCTIONS_FILE = "copilot/copilot-instructions.md";
export const PROVIDED_RULES_FILE = "copilot/copilot-rules.md";
export const FORK_RULES_FILE = "copilot/fork/rules.md";
export const CUSTOM_RULES_FILE = "copilot/custom/rules.md";
export const COMPOSED_FILE = "copilot/.generated/copilot-instructions.md";

function optionalLayer(root: string, file: string): LayerText | undefined {
  const path = join(root, file);
  return existsSync(path) ? { file, text: readFileSync(path, "utf8") } : undefined;
}

/** The compose input for a repository: the invariants and whichever rule layers exist. */
export function readComposeInput(root: string, only?: readonly string[]): ComposeInput {
  const invariantsPath = join(root, INSTRUCTIONS_FILE);
  if (!existsSync(invariantsPath)) throw new Error(`instructions file not found: ${invariantsPath}`);
  const input: ComposeInput = { invariants: readFileSync(invariantsPath, "utf8") };
  const provided = optionalLayer(root, PROVIDED_RULES_FILE);
  const fork = optionalLayer(root, FORK_RULES_FILE);
  const custom = optionalLayer(root, CUSTOM_RULES_FILE);
  if (provided !== undefined) input.provided = provided;
  if (fork !== undefined) input.fork = fork;
  if (custom !== undefined) input.custom = custom;
  if (only !== undefined) input.only = only;
  return input;
}

/** The composed instruction text for a repository, optionally limited to an ordered list of rule ids. */
export function resolveInstructions(root: string, only?: readonly string[]): string {
  const result = composeInstructions(readComposeInput(root, only));
  if (!result.ok) throw new Error(`instructions could not be composed:\n  - ${result.errors.map(formatComposeError).join("\n  - ")}`);
  return result.text;
}

export interface WriteComposedResult {
  path: string;
  written: boolean;
}

/**
 * Compose the repository's instructions and write them to the generated file, only when the bytes
 * changed, through a temporary file and a rename. A composition error throws before anything is
 * touched, so the previous composed file stays in place.
 */
export function writeComposedInstructions(root: string): WriteComposedResult {
  const text = resolveInstructions(root);
  const path = join(root, COMPOSED_FILE);
  if (existsSync(path) && readFileSync(path, "utf8") === text) return { path, written: false };
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
  return { path, written: true };
}

export type LinkState = "ok" | "missing" | "not-symlink" | "wrong-target" | "dangling";

export interface LinkCheck {
  /** The host the link serves. */
  host: "claude" | "copilot";
  path: string;
  state: LinkState;
}

/** The host links, relative to a home directory. */
export const HOST_LINKS: ReadonlyArray<{ host: "claude" | "copilot"; rel: string }> = [
  { host: "claude", rel: join(".claude", "CLAUDE.md") },
  { host: "copilot", rel: join(".copilot", "copilot-instructions.md") },
];

/**
 * Where each host link stands against the composed file. A path that is a real file is a fork's
 * own file (the link steps never clobber it) and is reported as such, not as a fault.
 */
export function checkInstructionLinks(root: string, home: string): LinkCheck[] {
  const composed = join(root, COMPOSED_FILE);
  const target = existsSync(composed) ? realpathSync(composed) : null;
  return HOST_LINKS.map(({ host, rel }) => {
    const path = join(home, rel);
    let state: LinkState;
    try {
      const st = lstatSync(path);
      if (!st.isSymbolicLink()) state = "not-symlink";
      else if (!existsSync(path)) state = "dangling";
      else state = target !== null && realpathSync(path) === target ? "ok" : "wrong-target";
    } catch {
      state = "missing";
    }
    return { host, path, state };
  });
}

/** One warning line per link that does not resolve to the composed file; a fork's own file and a good link say nothing. */
export function linkWarnings(checks: readonly LinkCheck[]): string[] {
  const advice = "run `setup instructions-compose` then the link steps (`setup copilot-instructions`, `setup claude-integration`)";
  const out: string[] = [];
  for (const c of checks) {
    if (c.state === "ok" || c.state === "not-symlink") continue;
    const what = c.state === "missing" ? "does not exist" : c.state === "dangling" ? "points at a file that is gone" : `does not resolve to ${COMPOSED_FILE}`;
    out.push(`the ${c.host} instructions link ${c.path} ${what}; ${advice}`);
  }
  return out;
}
