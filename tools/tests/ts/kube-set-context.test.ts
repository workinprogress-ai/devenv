// Behaviour lock for kube-set-context: filtering, selection, and the kubectl calls it
// makes. kubectl is a recording stub serving a fixed context list; no cluster is involved.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathWithStubs, rmrf, stubCli, tmpDir, toolScript } from "./harness/index.ts";
import { EXIT_CONFLICT, EXIT_GENERAL_ERROR, EXIT_MISUSE, EXIT_SUCCESS } from "../../lib/core/exit-codes.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let TMP = "";

const { NAMESPACE: _ns, KUBE_NAMESPACE: _kns, DEVENV_REPO: _dr, ...procEnv } = process.env;

function kubectlCalls(): string[] {
  return readFileSync(join(TMP, "kubectl.log"), "utf8").split("\n").filter((l) => l !== "");
}

/** Install the kubectl stub with the given context names; `useContextFails` makes
 * `config use-context` exit non-zero. */
function installKubectl(contexts: string[], useContextFails = false): void {
  writeFileSync(join(TMP, "contexts.txt"), contexts.map((c) => `${c}\n`).join(""));
  stubCli(
    join(TMP, "bin"),
    "kubectl",
    [
      "#!/usr/bin/env bash",
      `echo "kubectl $*" >> "${join(TMP, "kubectl.log")}"`,
      'case "$1 $2" in',
      `  "config get-contexts") cat "${join(TMP, "contexts.txt")}" ;;`,
      `  "config use-context") ${useContextFails ? "exit 1" : `echo "$3" > "${join(TMP, "current.txt")}"`} ;;`,
      `  "config current-context") cat "${join(TMP, "current.txt")}" ;;`,
      "esac",
      "",
    ].join("\n"),
  );
}

beforeEach(() => {
  TMP = tmpDir("kube-set-context");
  mkdirSync(join(TMP, "bin"), { recursive: true });
  writeFileSync(join(TMP, "kubectl.log"), "");
  const root = join(TMP, "devenv-root");
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "devenv.config"),
    "[provider]\nname=github\n\n[organization]\nname=Test Organization\norg=test-org\nemail_domain=test.example.com\n",
  );
});

afterEach(() => rmrf(TMP));

function run(args: string[], extraEnv: Record<string, string> = {}): { status: number; stdout: string; stderr: string } {
  const r = spawnSync("node", [toolScript("kube-set-context"), ...args], {
    cwd: TMP,
    encoding: "utf8",
    input: "",
    env: {
      ...procEnv,
      DEVENV_ROOT: join(TMP, "devenv-root"),
      DEVENV_ROOT_SET: "1",
      PATH: pathWithStubs(join(TMP, "bin")),
      ...extraEnv,
    },
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe("kube-set-context", () => {
  it("auto-selects the single context matching the filter, case-insensitively", () => {
    installKubectl(["k3d-local", "staging-eu", "prod-eu"]);
    const r = run(["STAGING"]);
    expect(r.status).toBe(EXIT_SUCCESS);
    expect(kubectlCalls()).toContain("kubectl config use-context staging-eu");
    expect(r.stderr).toContain("Switched to context: staging-eu");
  });

  it("selects the first match under KUBE_NO_INTERACTIVE=1 when several match", () => {
    installKubectl(["staging-eu", "staging-us"]);
    const r = run(["staging"], { KUBE_NO_INTERACTIVE: "1" });
    expect(r.status).toBe(EXIT_SUCCESS);
    expect(kubectlCalls()).toContain("kubectl config use-context staging-eu");
  });

  it("refuses to pick from several matches without a TTY and lists the candidates (exit 3)", () => {
    installKubectl(["staging-eu", "staging-us"]);
    const r = run(["staging"]);
    expect(r.status).toBe(EXIT_CONFLICT);
    expect(r.stderr).toContain("staging-eu");
    expect(r.stderr).toContain("staging-us");
    expect(kubectlCalls().some((c) => c.startsWith("kubectl config use-context"))).toBe(false);
  });

  it("exits 1 when no context matches the filter and switches nothing", () => {
    installKubectl(["k3d-local"]);
    const r = run(["prod"]);
    expect(r.status).toBe(EXIT_GENERAL_ERROR);
    expect(r.stderr).toContain("No clusters match 'prod'");
    expect(kubectlCalls().some((c) => c.startsWith("kubectl config use-context"))).toBe(false);
  });

  it("exits 1 when the kubeconfig has no contexts", () => {
    installKubectl([]);
    const r = run([]);
    expect(r.status).toBe(EXIT_GENERAL_ERROR);
    expect(r.stdout).toContain("No clusters found.");
  });

  it("exits 1 when kubectl refuses the switch", () => {
    installKubectl(["k3d-local"], true);
    const r = run(["k3d"]);
    expect(r.status).toBe(EXIT_GENERAL_ERROR);
    expect(r.stderr).toContain("failed to switch to context 'k3d-local'");
  });

  it("refuses --context as usage: it is the context switcher itself (exit 2, no kubectl call)", () => {
    installKubectl(["k3d-local"]);
    const r = run(["--context", "k3d-local"]);
    expect(r.status).toBe(EXIT_MISUSE);
    expect(kubectlCalls()).toEqual([]);
  });
});
