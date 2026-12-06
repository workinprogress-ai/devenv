import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tools/tests/ts/**/*.test.ts"],
    // Generates the command guard's tier snapshot into a temp directory once per run.
    globalSetup: ["./tools/tests/ts/harness/global-snapshot.ts"],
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
