// instruction-compose.ts — the rules grammar and the composition function for
// the always-loaded instructions.
//
// The instructions are split into invariants (facts and contracts about the
// machinery, one file) and rules (policies, a file of id-headed blocks). Both
// hosts load one composed file built from the split by `composeInstructions`;
// the rule-test command calls the same function, so the bytes tested are the
// bytes shipped.
//
// Grammar. A rule block begins with a level-2 heading that is only the rule id
// in backticks: ## `no-mutating-git`. The id matches RULE_ID_PATTERN. The block
// runs to the next such heading or the end of the file. Headings inside code
// fences do not count. Text before the first block, a level-2 heading that is
// not an id heading, an empty body and a duplicate id within one file are
// errors. Bodies may use level-3 and deeper headings.
//
// Layers. The provided file holds plain blocks only. An overlay file (fork,
// custom) uses the same grammar plus a verb in the heading, so nothing is
// silent:
//   ## `id`             adds a rule (error if the id exists in a lower layer)
//   ## `id` (override)  replaces the whole block, keeping its position (error
//                       if the id does not exist)
//   ## `id` (remove)    deletes the rule; no body (error if the id does not
//                       exist or a body is present)
// Layers apply in the order provided, fork, custom.
//
// The function is pure: text in, text out. Reading the files belongs to the
// callers.
//
// Strip-only compatible: no parameter properties, enums, or namespaces.

export const RULE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type LayerName = "provided" | "fork" | "custom";

export const LAYER_ORDER: readonly LayerName[] = ["provided", "fork", "custom"];

export type RuleVerb = "add" | "override" | "remove";

export interface RuleBlock {
  id: string;
  verb: RuleVerb;
  /** The body with leading and trailing blank lines removed; empty for a remove. */
  body: string;
  /** 1-based line of the heading in its file. */
  line: number;
}

export interface ComposeError {
  /** The file label the caller supplied for the layer. */
  file: string;
  layer: LayerName | "invariants";
  /** 1-based line, 0 when the error is not tied to a line. */
  line: number;
  /** The id at fault, when there is one. */
  id?: string;
  message: string;
}

export interface ParsedRuleFile {
  blocks: RuleBlock[];
  errors: ComposeError[];
}

export interface RuleInfo {
  id: string;
  bytes: number;
  layer: LayerName;
}

export interface LayerText {
  /** Label used in error messages, normally the repo-relative path. */
  file: string;
  text: string;
}

export interface ComposeInput {
  invariants: string;
  provided?: LayerText;
  fork?: LayerText;
  custom?: LayerText;
  /** Keep only these ids, in this order. An empty list gives the invariants verbatim. */
  only?: readonly string[];
}

export type ComposeResult =
  | {
      ok: true;
      /** The composed instructions. */
      text: string;
      /** The `# Rules` section alone (heading, sentence, blocks); empty when no rule is included. */
      rulesText: string;
      rules: RuleInfo[];
    }
  | { ok: false; errors: ComposeError[] };

export const RULES_HEADING = "# Rules";
export const RULES_SENTENCE = "These rules add to everything above and never relax it.";

const HEADING = /^## `([^`]*)`(?: \((override|remove)\))?[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

interface FenceState {
  char: string;
  length: number;
}

function nextFenceState(line: string, state: FenceState | null): FenceState | null {
  const m = FENCE_OPEN.exec(line);
  if (!m) return state;
  const marker = m[1] as string;
  const char = marker.charAt(0);
  if (state === null) {
    // An opening backtick fence may not carry a backtick in its info string.
    if (char === "`" && line.slice(m[0].length).includes("`")) return null;
    return { char, length: marker.length };
  }
  const rest = line.slice(m[0].length).trim();
  if (char === state.char && marker.length >= state.length && rest === "") return null;
  return state;
}

function trimBlankEdges(lines: string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && (lines[start] as string).trim() === "") start++;
  while (end > start && (lines[end - 1] as string).trim() === "") end--;
  return lines.slice(start, end).join("\n");
}

/** Parse one rules file. `kind` decides whether verbs are allowed (overlay) or not (provided). */
export function parseRuleFile(text: string, file: string, layer: LayerName): ParsedRuleFile {
  const errors: ComposeError[] = [];
  const blocks: RuleBlock[] = [];
  const overlay = layer !== "provided";
  const lines = text.split(/\r?\n/);
  const seen = new Map<string, number>();

  let fence: FenceState | null = null;
  let current: { id: string; verb: RuleVerb; line: number; lines: string[] } | null = null;

  const err = (line: number, message: string, id?: string): void => {
    const e: ComposeError = { file, layer, line, message };
    if (id !== undefined) e.id = id;
    errors.push(e);
  };

  const closeBlock = (): void => {
    if (current === null) return;
    const body = trimBlankEdges(current.lines);
    if (current.verb === "remove") {
      if (body !== "") err(current.line, `a (remove) heading must have no body`, current.id);
    } else if (body === "") {
      err(current.line, `rule has an empty body`, current.id);
    }
    blocks.push({ id: current.id, verb: current.verb, body, line: current.line });
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const lineNo = i + 1;
    const wasInFence = fence !== null;
    fence = nextFenceState(line, fence);
    if (wasInFence || fence !== null) {
      // Fence lines and fenced content never start a block.
      if (current !== null) current.lines.push(line);
      else if (line.trim() !== "") err(lineNo, "text before the first rule heading");
      continue;
    }

    if (line.startsWith("## ")) {
      const m = HEADING.exec(line);
      if (m === null) {
        err(lineNo, "level-2 heading is not a rule id heading (## `id`)");
        closeBlock();
        current = null;
        continue;
      }
      closeBlock();
      const id = m[1] as string;
      const verb: RuleVerb = m[2] === "override" ? "override" : m[2] === "remove" ? "remove" : "add";
      if (!RULE_ID_PATTERN.test(id)) {
        err(lineNo, `rule id '${id}' must be lower-case words joined by single hyphens`, id);
      }
      if (!overlay && verb !== "add") {
        err(lineNo, `the provided file takes plain headings only; '(${verb})' belongs in an overlay`, id);
      }
      const first = seen.get(id);
      if (first !== undefined) err(lineNo, `duplicate rule id (first defined on line ${first})`, id);
      else seen.set(id, lineNo);
      current = { id, verb, line: lineNo, lines: [] };
      continue;
    }

    if (current !== null) current.lines.push(line);
    else if (line.trim() !== "") err(lineNo, "text before the first rule heading");
  }
  if (fence !== null) {
    // A fence that never closes swallows every later heading, so a rule would vanish without a word.
    err(lines.length, "a code fence is never closed, so every later rule heading is read as text");
  }
  closeBlock();
  return { blocks, errors };
}

interface EffectiveRule {
  id: string;
  body: string;
  layer: LayerName;
}

function renderBlock(rule: EffectiveRule): string {
  return `## \`${rule.id}\`\n\n${rule.body}`;
}

function applyOverlay(
  rules: EffectiveRule[],
  parsed: ParsedRuleFile,
  file: string,
  layer: LayerName,
  errors: ComposeError[],
): void {
  for (const block of parsed.blocks) {
    const at = rules.findIndex((r) => r.id === block.id);
    const err = (message: string): void => {
      errors.push({ file, layer, line: block.line, id: block.id, message });
    };
    if (block.verb === "add") {
      if (at >= 0) {
        err(`collision: the id already exists in the ${(rules[at] as EffectiveRule).layer} layer (use (override) to replace it)`);
        continue;
      }
      rules.push({ id: block.id, body: block.body, layer });
    } else if (block.verb === "override") {
      if (at < 0) {
        err("stale override: the id does not exist in a lower layer (it may have been renamed or removed upstream)");
        continue;
      }
      rules[at] = { id: block.id, body: block.body, layer };
    } else {
      if (at < 0) {
        err("stale remove: the id does not exist in a lower layer");
        continue;
      }
      rules.splice(at, 1);
    }
  }
}

/** Compose the invariants with the effective rules, or with an ordered subset of them. */
export function composeInstructions(input: ComposeInput): ComposeResult {
  const errors: ComposeError[] = [];
  const rules: EffectiveRule[] = [];

  for (const layer of LAYER_ORDER) {
    const source = input[layer];
    if (source === undefined || source.text.trim() === "") continue;
    const parsed = parseRuleFile(source.text, source.file, layer);
    errors.push(...parsed.errors);
    if (parsed.errors.length > 0) continue;
    if (layer === "provided") {
      for (const b of parsed.blocks) rules.push({ id: b.id, body: b.body, layer });
    } else {
      applyOverlay(rules, parsed, source.file, layer, errors);
    }
  }

  let selected: EffectiveRule[] = rules;
  if (input.only !== undefined) {
    selected = [];
    const picked = new Set<string>();
    for (const id of input.only) {
      const rule = rules.find((r) => r.id === id);
      if (rule === undefined) {
        errors.push({ file: "(only)", layer: "invariants", line: 0, id, message: `unknown rule id '${id}' in the requested list` });
        continue;
      }
      if (picked.has(id)) {
        errors.push({ file: "(only)", layer: "invariants", line: 0, id, message: `rule id '${id}' appears twice in the requested list` });
        continue;
      }
      picked.add(id);
      selected.push(rule);
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  if (selected.length === 0) {
    return { ok: true, text: input.invariants, rulesText: "", rules: [] };
  }

  const blocks = selected.map(renderBlock);
  const rulesText = `${RULES_HEADING}\n\n${RULES_SENTENCE}\n\n${blocks.join("\n\n")}\n`;
  const base = input.invariants.replace(/\n*$/, "\n");
  return {
    ok: true,
    text: `${base}\n${rulesText}`,
    rulesText,
    rules: selected.map((r, i) => ({ id: r.id, bytes: Buffer.byteLength(blocks[i] as string, "utf8"), layer: r.layer })),
  };
}

/** One line per error, naming the file, line and id at fault. */
export function formatComposeError(e: ComposeError): string {
  const where = e.line > 0 ? `${e.file}:${e.line}` : e.file;
  const id = e.id !== undefined ? ` [${e.id}]` : "";
  return `${where}${id}: ${e.message}`;
}
