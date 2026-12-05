/**
 * Wrapper `--yes` channel tests — the D8 agent authority surface.
 *
 * The channel: a per-invocation argv flag on the guarded mutating
 * wrapper family; one confirmation line on stdout; argv-visible in the
 * transcript (the audit invariant). YES=1/FORCE_YES=1 env vars remain
 * guard-defeat — never the sanctioned channel.
 *
 * These tests execute the wrappers against a stubbed kubectl, so no
 * cluster is touched (fixture-only testing of side-effecting tools).
 */

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WRAPPER = "kube-pod-restart";

function runWrapper(args: string[], env: NodeJS.ProcessEnv): { code: number; stdout: string; stderr: string } {
  // Stub kubectl on PATH: records argv, exits 0, emits a benign pod.
  const stubDir = join(tmpdir(), `srs-yes-test-${Date.now()}`);
  mkdirSync(stubDir, { recursive: true });
  writeFileSync(
    join(stubDir, "kubectl"),
    [
      "#!/usr/bin/env bash",
      'if [[ "$1" == "config" ]]; then echo "k3d-test"; exit 0; fi',
      'if [[ "$2" == "namespaces" ]]; then echo \'{"items":[{"metadata":{"name":"services"}}]}\'; exit 0; fi',
      'if [[ "$1" == "get" && "$2" == "deployments" ]]; then echo \'{"items":[{"metadata":{"name":"service-audit"}}]}\'; exit 0; fi',
      'if [[ "$1" == "rollout" ]]; then echo "restarted"; exit 0; fi',
      "exit 0",
    ].join("\n"),
    { mode: 0o755 },
  );
  const proc = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      join(import.meta.dirname, "../../ts", `${WRAPPER}.ts`),
      ...args,
    ],
    { encoding: "utf8", env: { ...env, PATH: `${stubDir}:${process.env.PATH}` } },
  );
  return { code: proc.status ?? -1, stdout: proc.stdout, stderr: proc.stderr };
}

describe("wrapper --yes channel", () => {
  it("emits the confirmation line and proceeds without a prompt", () => {
    const result = runWrapper(["service-audit", "--yes"], {});
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("confirmed: --yes restart deployment");
    expect(result.stdout).toContain("service-audit");
  });

  it("without --yes and without a TTY, refuses with the guard message", () => {
    const result = runWrapper(["service-audit"], {});
    // Non-interactive spawn: the confirm prompt cannot run; the refusal
    // is the guard doing its job (the env-var hint mentions YES=1 —
    // guard-defeat, unchanged).
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("Refusing to proceed without confirmation");
  });
});
