import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { diskTempBase } from "./tools/lib/core/temp-dir.ts";

// Node's compile cache makes every spawned `node tools/ts/<tool>.ts` start about 2.7x faster, and the
// lane is dominated by those spawns. Setting it here covers every vitest invocation: the workers and
// their spawned tools inherit it (the hermetic env keeps NODE_* variables). The cache is keyed on the
// source content, so an edited tool is recompiled, never served stale. A caller's own value wins;
// NODE_COMPILE_CACHE= (empty) turns it off. It grows past a gigabyte, so it is kept on disk and shared by all runs (until the temp sweep clears it). The directory must be an ordinary path: Node hangs on one
// under /proc, and silently ignores an unwritable one.
process.env["NODE_COMPILE_CACHE"] ??= join(diskTempBase({}), `devenv-vitest-compile-cache-${process.getuid?.() ?? "user"}`);

export default defineConfig({
  test: {
    include: ["tools/tests/ts/**/*.test.ts"],
    // Gives the run its own temp root and removes it at the end (first, so everything after it writes there), generates
    // the command guard's tier snapshot once per run, and fails the run when a test changed the checkout's own
    // .runtime/bootstrap.log.
    globalSetup: ["./tools/tests/ts/harness/temp-root.ts", "./tools/tests/ts/harness/global-snapshot.ts", "./tools/tests/ts/harness/bootstrap-log-canary.ts"],
    environment: "node",
    // Every worker starts hermetic: no host devenv root, credentials or provider
    // config, so a regular run can never reach a real backend.
    setupFiles: ["./tools/tests/ts/harness/scrub-env.ts"],
    // Black-box style is the port pattern: tests spawn tools and assert on
    // status/output. Unit tests of lib modules live alongside.
    //
    // Worker cap: many tests spawn node processes of their own, so the real load is workers times
    // spawns. An uncapped pool (cores minus one) froze this container; the cap holds for any
    // invocation, and the runner script can only lower it.
    maxWorkers: 4,
    // Generous on purpose: a spawn-heavy test that takes 16s idle must still pass on a loaded host.
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
