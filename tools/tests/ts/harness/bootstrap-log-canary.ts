// harness/bootstrap-log-canary.ts — vitest global setup: fail the run when a test changed the
// repository's own .runtime/bootstrap.log.
//
// Bootstrap appends to <checkout>/.runtime/bootstrap.log, and that is the log of the real
// environment. A test that spawns the real bootstrap entry against the real checkout (instead
// of a fixture toolbox) would write into it, so this records the log's state when the run
// starts and fails the run at teardown if it differs. A checkout without the log (a clean
// clone, CI) is the normal case: the log must then still be absent.
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

/** Where the guarded log lives: the checkout this suite belongs to. */
const CHECKOUT = join(import.meta.dirname, "..", "..", "..", "..");

/** The log's observable state: "absent", or its size and modification time. */
export function bootstrapLogState(root: string): string {
  const file = join(root, ".runtime", "bootstrap.log");
  if (!existsSync(file)) return "absent";
  const st = statSync(file);
  return `${st.size}:${st.mtimeMs}`;
}

/** A description of what changed between two states, or null when nothing did. */
export function bootstrapLogChange(before: string, after: string): string | null {
  if (before === after) return null;
  if (before === "absent") return "appeared during the run";
  if (after === "absent") return "was removed during the run";
  return "changed during the run";
}

let before: string | undefined;

export function setup(): void {
  before = bootstrapLogState(CHECKOUT);
}

export function teardown(): void {
  if (before === undefined) return;
  const change = bootstrapLogChange(before, bootstrapLogState(CHECKOUT));
  if (change !== null) {
    throw new Error(
      `the real bootstrap log changed during the run (${join(CHECKOUT, ".runtime", "bootstrap.log")} ${change}). ` +
        "Either a test wrote it (tests must run the bootstrap entry against a fixture toolbox, never the real checkout) " +
        "or a real bootstrap or devenv-update ran concurrently in this checkout; rerun once that finishes.",
    );
  }
}
