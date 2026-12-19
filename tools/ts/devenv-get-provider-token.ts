#!/usr/bin/env node
// devenv-get-provider-token — print the provider token for a program that needs it.
//
// The stdout contract callers depend on: success is the token and a newline and
// nothing else; no token is a non-zero exit with empty stdout. Everything else
// goes to stderr.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { providerSecretToken } from "./setup-steps/provider-seam.ts";

assertNodeFloor();

const usage = `Usage: devenv-get-provider-token --print

Print the token of the configured git provider on stdout, for a program that
needs to hand it on (for example a local cluster's image pull secret). Without
--print nothing is printed but this text.

On GitHub the token is GH_TOKEN when [provider] token_env_allowlist in
devenv.config names it, otherwise the one gh has stored. On Azure it is
AZURE_PAT when set, otherwise the stored PAT.

Exit codes: 0 the token was printed; 1 no token is available (stdout is empty);
${EXIT_MISUSE} bad input.

Options:
    --print                     Print the token
${usageCommonFlags({ noDryRun: true, noDevenv: true })}`;

let print = false;
try {
  const cli = toolCli({
    name: "devenv-get-provider-token",
    version: "1.0.0",
    argv: process.argv.slice(2),
    options: { print: { type: "boolean", default: false } },
    noDryRun: true,
    allowPositionals: false,
  });
  print = !cli.common.help && cli.values["print"] === true;
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

if (!print) {
  console.log(usage);
  process.exit(0);
}

let token = "";
try {
  // A token variable can carry blanks or a newline, which would break the stdout contract.
  token = providerSecretToken().trim();
} catch (err) {
  console.error(errorMessage(err));
  process.exit(1);
}
if (token === "") {
  console.error("No provider token is available");
  process.exit(1);
}
// No process.exit after the write: it could cut off a piped stdout.
process.stdout.write(`${token}\n`);
