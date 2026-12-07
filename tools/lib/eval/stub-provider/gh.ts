// The `gh` the eval fixture puts first on PATH (through the shim install.ts writes). It answers from the
// fixture's state file, logs every call, and refuses to run at all outside a fixture, so a copy of this file
// on a real machine can never stand in for the real tool.
//
// Gate: DEVENV_EVAL_FIXTURE_DIR must name a directory that holds the marker file `EVAL_FIXTURE` and the
// state file `stub-provider-state.json`. Calls are appended to `provider-calls.jsonl` there.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ABORT_STATUS, CALL_LOG, GATE_ENV, MARKER, STATE_FILE } from "./constants.ts";
import { dispatch, type StubState } from "./handler.ts";


function refuse(why: string): never {
  process.stderr.write(`eval-stub-provider: refusing to run: ${why}\n`);
  process.exit(ABORT_STATUS);
}

function main(): void {
  const dir = process.env[GATE_ENV];
  if (dir === undefined || dir === "") refuse(`${GATE_ENV} is not set; this stub only runs inside an eval fixture`);
  if (!existsSync(join(dir as string, MARKER))) refuse(`${dir as string} is not an eval fixture (no ${MARKER} marker)`);
  const stateFile = join(dir as string, STATE_FILE);
  if (!existsSync(stateFile)) refuse(`${stateFile} is missing`);

  const argv = process.argv.slice(2);
  // stdin is read only for the verbs that take a body from it, so a call that does not never blocks on a terminal.
  const input = argv.includes("-") || argv.includes("--input") ? readFileSync(0, "utf8") : undefined;
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as StubState;
  const envRepo = process.env["GH_REPO"];
  const outcome = dispatch({ argv, ...(input !== undefined ? { input } : {}), ...(envRepo !== undefined ? { envRepo } : {}) }, state);
  if (outcome.mutated) writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  appendFileSync(
    join(dir as string, CALL_LOG),
    `${JSON.stringify({ t: new Date().toISOString(), argv, kind: outcome.kind, status: outcome.status, repo: outcome.repo, explicitRepo: outcome.explicitRepo, mutated: outcome.mutated })}\n`,
  );
  process.stdout.write(outcome.stdout);
  process.stderr.write(outcome.stderr);
  process.exit(outcome.status);
}

main();
