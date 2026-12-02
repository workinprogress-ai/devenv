// Invocation enumeration shared by the tier-resolver tests: the shapes derived from each
// declared read form, plus every distinct invocation the replay corpus contains.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TierSnapshot } from "../../../lib/domain/tier-snapshot.ts";

const require = createRequire(import.meta.url);
const CORPUS = join(import.meta.dirname, "..", "..", "fixtures", "guard-replay.jsonl");
const { parseCommand } = require(join(import.meta.dirname, "..", "..", "..", "guard", "parse.ts")) as {
  parseCommand: (text: string) => { invocations: Array<{ program: string | null; args: string[] }> };
};

export type Invocation = [string, string[]];

/** Invocation shapes for one declared entry: generic ones, and ones derived from each of its read forms. */
export function shapesFor(forms: string[]): string[][] {
  const shapes: string[][] = [
    [],
    ["--dry-run"],
    ["--help"],
    ["status"],
    ["list"],
    ["log"],
    ["push"],
    ["x", "y"],
    ["-C", "x", "log"],
    ["-c", "log", "push"],
    ["-R", "o/r", "issue", "view"],
    ["--", "push"],
    ["--dry-run", "x"],
    ["x", "--dry-run"],
  ];
  for (const form of forms) {
    const words = form.split(" ").filter((w) => w !== "");
    const literals = words.filter((w) => !w.startsWith("-") && !w.startsWith("[") && w !== "<arg>" && w !== "..." );
    const required = words.filter((w) => w.startsWith("-"));
    const optional = words.filter((w) => w.startsWith("[-")).map((w) => w.slice(1, -1));
    const hasArg = words.includes("<arg>");
    const hasRest = words.includes("...");
    if (literals.length === 0) {
      // A bare flag form (--dry-run): exercised in front of and behind a positional.
      shapes.push([form], [form, "x"], ["x", form], [form, "--other"]);
      continue;
    }
    const base = [...literals, ...required];
    const extra = hasArg ? ["a"] : hasRest ? ["a", "b"] : [];
    shapes.push(
      [...literals, ...required, ...extra],
      [...literals, ...extra, ...required],
      [...literals, ...required, ...extra, "--unlisted"],
      [...literals, ...required, ...extra, "extra-positional"],
      [...literals, ...required.slice(1), ...extra],
      [...literals],
      [...literals, "--"],
      [...literals, "--", ...extra],
      ["-C", "dir", ...base, ...extra],
      ["-c", "log", ...base, ...extra],
      [...base, ...extra].map((w, i) => (i === literals.length && w.startsWith("-") ? `${w}=v` : w)),
    );
    for (const o of optional) shapes.push([...literals, ...required, o, ...extra], [...literals, ...required, `${o}=v`, ...extra]);
    if (optional.length > 0) shapes.push([...literals, ...required, ...optional, ...extra]);
  }
  return shapes;
}

/** Every declared name with the shapes derived from its read forms, plus names that are not commands. */
export function declaredInvocations(snapshot: TierSnapshot): Invocation[] {
  const out: Invocation[] = [];
  for (const [name, e] of Object.entries(snapshot.commands)) {
    for (const args of shapesFor(e["read-only-forms"] ?? [])) out.push([name, args]);
  }
  for (const name of ["no-such-command", "ls", "constructor", "__proto__", "toString"]) out.push([name, []], [name, ["--dry-run"]]);
  return out;
}

/** Every distinct invocation (program and arguments) in the replay corpus. */
export function corpusInvocations(): Invocation[] {
  const seen = new Map<string, Invocation>();
  const lines = readFileSync(CORPUS, "utf8").split("\n").filter((l) => l.trim() !== "");
  for (const line of lines) {
    const record = JSON.parse(line) as { command?: string };
    if (typeof record.command !== "string") continue;
    for (const inv of parseCommand(record.command).invocations) {
      if (typeof inv.program !== "string") continue;
      seen.set(JSON.stringify([inv.program, inv.args]), [inv.program, inv.args]);
    }
  }
  return [...seen.values()];
}
