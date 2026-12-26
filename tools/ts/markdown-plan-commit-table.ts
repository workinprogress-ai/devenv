// markdown-plan-commit-table — write a plan's `## Commits` section from the
// `commit:` bullets of its tasks. The bullets stay the source; the section only
// shows them.
import { existsSync, readFileSync } from "node:fs";
import { invalidArgs } from "../lib/core/args.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { errorMessage, logError, logInfo } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { replaceFile } from "../lib/domain/markdown.ts";
import { isCommitAligned, planCommits, renderCommitTable, withCommitSection } from "../lib/domain/plan.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";

function usage(): never {
  console.log(`Usage: markdown-plan-commit-table FILE [--print]

Write the section "## Commits" of a plan: the planned commits as a table with
line number, title and the tasks each one covers. It is made from the "commit:"
bullets of the tasks and replaces the section that is there, so change the
bullets, never the table. It stands after the phase table.

A plan without "commit_alignment: commit-aligned" in its header, or without any
"commit:" bullet, has no such section; one that is left over is removed.

Options:
    --print             Print the table and leave the file as it is
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0   The section is up to date, or the table was printed
    2   Invalid arguments, or the file does not exist`);
  process.exit(0);
}

let file = "";
let print = false;
try {
  const cli = toolCli({
    name: "markdown-plan-commit-table",
    version: SCRIPT_VERSION,
    argv: process.argv.slice(2),
    noDryRun: true,
    options: { print: { type: "boolean", default: false } },
  });
  if (cli.common.help) usage();
  print = cli.values["print"] === true;
  if (cli.positionals.length > 1) throw new Error(`Unexpected argument: ${cli.positionals[1] as string}`);
  file = cli.positionals[0] ?? "";
} catch (err) {
  logError(errorMessage(err));
  logInfo("Run 'markdown-plan-commit-table --help' for usage.");
  process.exit(EXIT_MISUSE);
}
if (file === "") invalidArgs("FILE is required");
if (!existsSync(file)) invalidArgs(`File not found: ${file}`);

const content = readFileSync(file, "utf8");
const commits = isCommitAligned(content) ? planCommits(content) : [];
const none = isCommitAligned(content)
  ? "The plan has no \"commit:\" bullets, so it has no table of commits."
  : "The plan is not commit-aligned (commit_alignment in its header), so it has no table of commits.";

if (print) {
  if (commits.length === 0) logInfo(none);
  else console.log(renderCommitTable(commits));
  process.exit(0);
}

const next = withCommitSection(content);
if (next !== content) replaceFile(file, next);
if (commits.length === 0) logInfo(none);
else logInfo(`${commits.length} planned commit${commits.length === 1 ? "" : "s"} in ${file}${next === content ? " (unchanged)" : ""}`);
