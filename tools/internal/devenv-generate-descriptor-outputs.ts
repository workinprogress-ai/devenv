#!/usr/bin/env node
// devenv-generate-descriptor-outputs — regenerate every file derived from the
// caution-vocabulary descriptor layers, from the one source of truth. INTERNAL
// machinery (tools/internal/ contract): no depth-1 stub, not on PATH, invoked
// by explicit path — the generator ≡ output sync tests are repo contract
// enforcement, not a fork-replaceable preference. The outputs are the entries
// of the registry in lib/domain/descriptor-outputs.ts:
//   autoapprove    the terminal autoApprove entries in devcontainer.json
//                  (generation rules in lib/domain/autoapprove.ts)
//   tier-snapshot  the command guard's resolved tiers, tools/guard/tiers.json
//                  (a local output: gitignored, written on each machine by
//                  --write and by the guard-snapshot setup step)
// A new generated file is a new registry entry, not a new tool. An output that
// is already in sync is never written: rewriting a watched file prompts a
// container rebuild even when the bytes are identical.
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_GENERAL_ERROR, EXIT_MISUSE, EXIT_READER_FAILURE } from "../lib/core/exit-codes.ts";
import { DescriptorReaderError } from "../lib/domain/command-descriptors.ts";
import { DESCRIPTOR_OUTPUTS, syncOutput, type DescriptorOutput } from "../lib/domain/descriptor-outputs.ts";

assertNodeFloor();

const IDS = DESCRIPTOR_OUTPUTS.map((o) => o.id);

function usage(): never {
  console.log(`Usage: tools/internal/devenv-generate-descriptor-outputs.ts [--check|--write] [--only ID]

Regenerate the files derived from the caution-vocabulary descriptor layers.
Outputs: ${IDS.join(", ")}.
  autoapprove    chat.tools.terminal.autoApprove entries in
                 .devcontainer/devcontainer.json (the git grammar, coreutils
                 and toolchain info forms stay curated at the carrier)
  tier-snapshot  the command guard's resolved built-in, curated and
                 organization layers, tools/guard/tiers.json (a local output:
                 never committed, written by --write and by bootstrap)

--check compares without writing (the sync tests' mode) and skips the local
outputs, since a clean checkout has none; name one with --only to check it, which
is how a stale snapshot is found. --write brings every drifted output in sync and
leaves an output that is already acceptable untouched. A descriptor file that
cannot be read exits 6.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  --check                Report drift; exit 1 when any selected output drifted
  --write                Write the drifted outputs
  --only ID              Limit the run to one output (${IDS.join(" | ")})`);
  process.exit(0);
}

let mode = "";
let onlyId: string | undefined;
let selected: readonly DescriptorOutput[] = DESCRIPTOR_OUTPUTS;
try {
  const cli = toolCli({
    name: "devenv-generate-descriptor-outputs",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      check: { type: "boolean", default: false },
      write: { type: "boolean", default: false },
      only: { type: "string" },
    },
  });
  if (cli.common.help) usage();
  if (cli.values.check === true) mode = "check";
  if (cli.values.write === true) mode = "write";
  if (cli.values.check === true && cli.values.write === true) {
    console.error("devenv-generate-descriptor-outputs: pass --check or --write, not both");
    console.error("Use --help for usage information");
    process.exit(EXIT_MISUSE);
  }
  if (mode === "") {
    console.error("devenv-generate-descriptor-outputs: pass --check or --write");
    console.error("Use --help for usage information");
    process.exit(EXIT_MISUSE);
  }
  const only = cli.values.only;
  if (typeof only === "string") {
    onlyId = only;
    selected = DESCRIPTOR_OUTPUTS.filter((o) => o.id === only);
    if (selected.length === 0) {
      console.error(`devenv-generate-descriptor-outputs: unknown output '${only}' (outputs: ${IDS.join(", ")})`);
      console.error("Use --help for usage information");
      process.exit(EXIT_MISUSE);
    }
  }
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

const REGENERATE = `node tools/internal/devenv-generate-descriptor-outputs.ts --write${selected.length === 1 ? ` --only ${selected[0]?.id}` : ""}`;

try {
  // A plain --check skips the local outputs; naming one with --only checks it.
  const skipped = mode === "check" && onlyId === undefined ? selected.filter((o) => o.local === true) : [];
  const run = selected.filter((o) => !skipped.includes(o));
  const results = run.map((o) => ({ o, r: syncOutput(o, mode === "write") }));
  if (mode === "check") {
    const drifted = results.filter(({ r }) => r.drift.length > 0);
    if (drifted.length > 0) {
      console.error("devenv-generate-descriptor-outputs: drift between descriptors and generated outputs —");
      for (const { o, r } of drifted) {
        for (const line of r.drift) console.error(`  [${o.id}] ${line}`);
      }
      console.error(`Run: ${REGENERATE} (then review the diff — the generated outputs are reviewed surfaces).`);
      process.exit(EXIT_GENERAL_ERROR);
    }
    const note = skipped.length > 0 ? `; skipped local: ${skipped.map((o) => o.id).join(", ")}` : "";
    console.log(`devenv-generate-descriptor-outputs: in sync (${results.map(({ o }) => o.summary()).join("; ")}${note})`);
    process.exit(0);
  }
  for (const { o, r } of results) {
    console.log(`devenv-generate-descriptor-outputs: ${r.written ? "wrote" : "unchanged"} ${o.id} (${o.relPath})`);
  }
} catch (err) {
  console.error(`devenv-generate-descriptor-outputs: ${errorMessage(err)}`);
  process.exit(err instanceof DescriptorReaderError ? EXIT_READER_FAILURE : EXIT_GENERAL_ERROR);
}
