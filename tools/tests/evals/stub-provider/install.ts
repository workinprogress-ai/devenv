// Installs the stub `gh` into a fixture: a bin directory whose `gh` shim runs gh.ts with the node that is
// running the harness, and the fixture's marker and state files. The shim carries no logic of its own.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALL_LOG, MARKER, STATE_FILE } from "./constants.ts";
import type { StubState } from "./handler.ts";

export { ABORT_STATUS, CALL_LOG, GATE_ENV, MARKER, STATE_FILE } from "./constants.ts";

const GH_ENTRY = join(import.meta.dirname, "gh.ts");

/** Write the fixture's marker and state, and `<fixtureDir>/bin/gh`. Returns the bin directory to put first on PATH. */
export function installStubGh(fixtureDir: string, state: StubState): string {
  const bin = join(fixtureDir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(fixtureDir, MARKER), "");
  writeFileSync(join(fixtureDir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
  writeFileSync(join(fixtureDir, CALL_LOG), "");
  const shim = join(bin, "gh");
  writeFileSync(shim, `#!/bin/sh\nexec '${process.execPath}' '${GH_ENTRY}' "$@"\n`);
  chmodSync(shim, 0o755);
  return bin;
}
