// autoapprove.ts — domain logic for deriving the terminal autoApprove
// tooling entries from the caution-vocabulary descriptor layers (stage
// B-lite). Pure derivation, no CLI side effects — the generator
// (tools/internal/devenv-generate-descriptor-outputs.ts) drives it through the
// descriptor-outputs registry.
//
// Generation rules:
//   - builtin read-only commands auto-allow (provider self-description).
//   - curated read-only commands auto-allow UNLESS egress-marked (the
//     curl problem: read-only state-wise, network egress — judgment lane).
//   - org read-only commands auto-allow UNLESS egress-marked, and org
//     entries are full replacements — an org override of a lower-layer
//     declaration wins the set membership in both directions (org relaxing
//     a tier into read-only adds the entry; org tightening it removes one
//     the lower layer would have allowed — "different standards").
//   - everything else (mutating/destructive/restricted/prohibited/unknown)
//     never auto-allows — prompt or route.
//   - the git read-grammar regex, the coreutils list, and dotnet/pnpm/node
//     info forms are curated AT THE CARRIER (regex and flag-suffixed shapes
//     the descriptor schema cannot express — the flat parts generated, the
//     grammar parts curated here).
//
// The sync test (devcontainer-json.test.ts) asserts generator ≡ carrier:
// the generated tooling set must equal the non-grammar entries in
// devcontainer.json, and the grammar/curated-at-carrier entries stay
// reviewed by that same test's banned-list.
import {
  allCommandDescriptors,
  curatedDescriptors,
  orgDescriptors,
} from "./command-descriptors.ts";

/**
 * Curated-at-carrier entries: shapes the descriptor schema cannot express.
 * Every entry here is reviewed by the banned-list test — this list is the
 * relocated review bar for exactly these forms (regex grammar, flag-
 * suffixed info commands, bare coreutils).
 */
export const CURATED_AT_CARRIER: readonly string[] = [
  // the git read grammar as one anchored regex (admits only fixed read
  // forms; quoting, continuations, and output flags cannot get through)
  "/^git (diff|show|log|diff-tree|diff-index)( (--|--stat|--name-only|--name-status|--oneline|--graph|--no-color|--patch|-p|--shortstat|--numstat|--summary|--cached|--staged|-r|--no-commit-id|--root|--decorate|--abbrev-commit|-[0-9]+|-U[0-9]+|-n|--max-count=[0-9]+|--unified=[0-9]+|(?!(?:[^ /]*/)*\\.\\.(?:/| |$))[A-Za-z0-9_./^~@{}:][A-Za-z0-9_./^~@{}:-]*))*$/",
  // git read verbs the regex does not cover (non-diff family)
  "git cat-file", "git describe", "git for-each-ref", "git ls-files",
  "git merge-base", "git name-rev", "git rev-list", "git rev-parse",
  "git shortlog", "git status",
  // coreutils / inspection (bare-word shapes; reviewed by the banned-list test)
  "cat", "command -v", "cut", "date", "diff", "file", "grep", "head", "id",
  "jq", "ls", "lsof", "rg", "ss", "stat", "tail", "tree", "uname", "uniq",
  "wc", "which", "whoami",
  // toolchain info forms (flag-suffixed — not expressible as flat entries)
  "dotnet --info", "dotnet --version", "dotnet list package",
  "pnpm list", "pnpm outdated", "node --version",
  // docker read forms (curated at carrier — docker is judgment-lane as a
  // whole; only these fixed read shapes auto-allow)
  "docker images", "docker ps", "docker version",
];

/** The auto-allow set derived from the descriptor layers. Org entries are
 * full replacements: an org entry that shadows a builtin/curated
 * declaration WINS the generated set membership (org relaxing a tier into
 * read-only land changes the auto-allow list — that is exactly what
 * "different standards" means), and an org-declared name resolves read-only
 * at the org layer, not below it. */
export function generatedAutoApprove(): string[] {
  const entries: string[] = [];
  const org = new Map(orgDescriptors().map((c) => [c.name, c]));
  for (const c of allCommandDescriptors()) {
    // The org layer outranks builtin: an org-shadowed builtin name takes
    // the org's ruling (handled below), not the builtin's. Egress gates
    // builtin entries the same as curated — a builtin read-only+egress
    // entry never auto-allows.
    if (org.has(c.name)) continue;
    if (c.tier === "read-only" && c.egress !== true && refusedFlagForms(c).length === 0) entries.push(c.name);
  }
  // k9s: read-only tier, interactive TUI — the org has NOT ruled TUI
  // entries into the carrier (pending ruling, census-gap record
  // 2026-11-27). The generation rules would auto-allow it; this carrier
  // exclusion keeps it prompt-gated until ruled. Removing this line when
  // the org rules k9s in (or making the ruling durable here) is the
  // ruling's follow-up.
  const CARRIER_EXCLUDED = new Set(["k9s"]);
  for (const c of curatedDescriptors()) {
    if (org.has(c.name)) continue;
    if (c.tier === "read-only" && c.egress !== true && !CARRIER_EXCLUDED.has(c.name)) entries.push(c.name);
  }
  for (const c of orgDescriptors()) {
    if (c.tier === "read-only" && c.egress !== true) entries.push(c.name);
  }
  return [...new Set(entries)].sort();
}

/** The flags a read-only entry refuses by a prohibited flag-only form (`--reset-always-on`): the bare name cannot be
 *  approved for it, because an approved name covers every argument. */
function refusedFlagForms(c: { forms?: ReadonlyArray<{ form: string; tier: string }> }): string[] {
  return (c.forms ?? []).filter((f) => f.tier === "prohibited" && f.form.startsWith("-") && !f.form.includes(" ")).map((f) => f.form);
}

/** One anchored entry per read-only builtin tool that refuses a flag: it approves the name with any arguments except
 *  those flags. A call that carries one falls outside the pattern and back to the tool's own tier. */
export function flagGuardedEntries(): string[] {
  const out: string[] = [];
  for (const c of allCommandDescriptors()) {
    const flags = c.tier === "read-only" && c.egress !== true ? refusedFlagForms(c) : [];
    if (flags.length === 0) continue;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(c.name) || flags.some((f) => !/^--[a-z0-9][a-z0-9-]*$/.test(f))) throw new Error(`autoapprove: '${c.name}' cannot be placed in a flag-guarded pattern`);
    out.push(`/^${c.name}(?:\\s(?![\\s\\S]*(?:${flags.join("|")}))|$)/`);
  }
  return out.sort();
}

/** Tools whose `--help` is not auto-approved: `devenv-guard-grant` is the user's own tool and stays closed to agent
 *  calls (its call shape reaches an agent through the guard's refusal text); `devenv-guard-unlisted` and
 *  `devenv-guard-ctl` and `devenv-guard-lock` are the user's own tools too. */
const HELP_NOT_APPROVED = new Set(["devenv-guard-grant", "devenv-guard-unlisted", "devenv-guard-ctl", "devenv-guard-lock"]);

/** One anchored entry per builtin tool, each approving exactly `<tool> --help`, for every tool but the excluded ones.
 *  Any further argument, chain or quoting falls outside the pattern and back to the tool's own tier. `--help` is the
 *  one sanctioned call-shape lookup because the `--help` test proves it side-effect free for every tool. */
export function helpApprovalEntries(): string[] {
  const names = allCommandDescriptors().map((c) => c.name).filter((n) => !HELP_NOT_APPROVED.has(n)).sort();
  for (const n of names) if (!/^[a-z0-9][a-z0-9-]*$/.test(n)) throw new Error(`autoapprove: '${n}' cannot be placed in the --help pattern`);
  return names.map((n) => `/^${n} --help$/`);
}

/** The full expected carrier set: generated + curated-at-carrier + the per-tool `--help` entries. */
export function expectedCarrierKeys(): string[] {
  return [...new Set([...generatedAutoApprove(), ...CURATED_AT_CARRIER, ...flagGuardedEntries(), ...helpApprovalEntries()])].sort();
}

/** The tooling keys the devcontainer.json (JSONC) currently auto-approves. */
export function currentAutoApproveKeys(devcontainerText: string): string[] {
  const json = JSON.parse(
    devcontainerText.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"),
  );
  const approve = json["customizations"]["vscode"]["settings"]["chat.tools.terminal.autoApprove"];
  return Object.keys(approve).filter((k: string) => approve[k]).sort();
}

/**
 * The devcontainer.json text with its autoApprove block regenerated, the
 * JSONC structure around it preserved. The block is delimited by the settings
 * key; entries are emitted sorted (one list; JSON object key order is
 * cosmetic). The autoApprove object is the LAST property of its parent
 * settings object: the block closes with a plain '}' (no comma) and the last
 * entry carries no trailing comma — the file is JSONC-parsed with plain JSON
 * after comment-stripping, so commas must be exact. The render asserts the
 * expected structure first: the line after the block's closing brace must be
 * the parent's own close (a line starting with '}' at LOWER indentation) — if
 * the layout ever changes it throws rather than corrupting the file.
 */
export function renderAutoApproveBlock(devcontainerText: string): string {
  const lines = devcontainerText.split("\n");
  const keyLine = lines.findIndex((l) => l.includes('"chat.tools.terminal.autoApprove"'));
  if (keyLine === -1) {
    throw new Error("autoApprove key not found in devcontainer.json");
  }
  // Find the block: from the key line to the closing brace line (the line
  // whose trimmed form starts with '}' at the same or lower indentation).
  const indent = (lines[keyLine] ?? "").match(/^\s*/)?.[0] ?? "";
  const endLine = (() => {
    for (let i = keyLine + 1; i < lines.length; i += 1) {
      const t = (lines[i] ?? "").trim();
      if (t.startsWith("}")) return i;
    }
    return -1;
  })();
  if (endLine === -1) {
    throw new Error("autoApprove block end not found in devcontainer.json");
  }
  const closer = lines[endLine] ?? "";
  const afterCloser = lines[endLine + 1] ?? "";
  const closerIndent = closer.match(/^\s*/)?.[0] ?? "";
  const afterIndent = afterCloser.match(/^\s*/)?.[0] ?? "";
  const blockIsLastProperty =
    closer.trim().startsWith("}") &&
    !closer.trim().endsWith(",") &&
    afterIndent.length < closerIndent.length;
  if (!blockIsLastProperty) {
    throw new Error(
      "autoApprove is no longer the last property of its parent " +
        "(or the closing structure changed) — the render assumes the plain-close " +
        "layout. Inspect the file and extend the renderer for the new shape.",
    );
  }
  const entryLines = expectedCarrierKeys().map((k) => `${indent}    ${JSON.stringify(k)}: true`);
  const newBlock = [
    `${indent}"chat.tools.terminal.autoApprove": {`,
    ...entryLines.join(",\n").split("\n"),
    `${indent}}`,
  ];
  lines.splice(keyLine, endLine - keyLine + 1, ...newBlock);
  return lines.join("\n");
}
