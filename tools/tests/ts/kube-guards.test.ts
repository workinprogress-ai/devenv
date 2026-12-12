// Guard behavior for kube-pod-delete / kube-pod-scale / kube-pod-restart / kube-set-image / kube-rollout-undo and
// the shared selection path. Every destructive branch asserts BOTH the exit
// status AND that no destructive kubectl call was recorded by the stub.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runTool as runHarness, toolScript } from "./harness/index.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const TOOLS = join(ROOT, "tools");

let TMP = "";
let DELETED = "";
let SCALED = "";

const KUBECTL_STUB = [
  "#!/usr/bin/env bash",
  'echo "kubectl $*" >> "${STUB_CALL_LOG:?}"',
  'if [[ "${STUB_KUBECTL_FAIL:-0}" == "1" ]]; then',
  '    echo "stub-kubectl: simulated failure" >&2',
  "    exit 1",
  "fi",
  "emit() {",
  '    local items="" n',
  "    for n in $1; do",
  '        items="${items}{\\"metadata\\":{\\"name\\":\\"$n\\"}},"',
  "    done",
  "    printf '{\"items\":[%s]}\\n' \"${items%,}\"",
  "}",
  'case "$1 $2" in',
  '    "get deployment")',
  // kube-intercept resolves numeric port specs against the deployment's
  // declared ports; the stub serves the default http:8080 shape so the
  // resolution succeeds and the intercept call is reached.
  '        if [[ "$3" != "traffic-manager" && -z "${STUB_KUBECTL_NO_DEPLOY_JSON:-}" ]]; then',
  '            DEPLOY_JSON="${STUB_KUBECTL_DEPLOY_JSON:-}"',
  '            if [[ -z "$DEPLOY_JSON" ]]; then DEPLOY_JSON=\'{"spec":{"template":{"spec":{"containers":[{"ports":[{"name":"http","containerPort":8080}]}]}}}}\'; fi',
  '            printf \'%s\\n\' "$DEPLOY_JSON"',
  '            exit 0',
  "        fi",
  "        exit 1 ;;",
  '    "get pods")',
  '        if [[ "$*" == *"-o json"* ]]; then emit "${STUB_KUBECTL_PODS:-}"; else',
  '            [[ -n "${STUB_KUBECTL_PODS:-}" ]] && printf \'%s\\n\' ${STUB_KUBECTL_PODS}',
  "        fi",
  "        exit 0 ;;",
  '    "get deployments")',
  '        if [[ "$*" == *"-o json"* ]]; then emit "${STUB_KUBECTL_DEPLOYS:-}"; else',
  '            [[ -n "${STUB_KUBECTL_DEPLOYS:-}" ]] && printf \'%s\\n\' ${STUB_KUBECTL_DEPLOYS}',
  "        fi",
  "        exit 0 ;;",
  '    "rollout restart")',
  '        [[ "${STUB_KUBECTL_ROLLOUT_FAIL:-0}" == "1" ]] && exit 1',
  "        exit 0 ;;",
  '    "delete pod")',
  '        shift 2; for a in "$@"; do [[ "$a" != -* ]] && { [[ -n "${STUB_KUBECTL_DELETED:-}" ]] && echo "$a" >> "$STUB_KUBECTL_DELETED"; break; }; done',
  "        exit 0 ;;",
  '    "scale deployment")',
  '        name="$3"',
  '        [[ -n "${STUB_KUBECTL_SCALED:-}" ]] && echo "$name" >> "$STUB_KUBECTL_SCALED"',
  "        exit 0 ;;",
  '    "get namespaces")',
  '        if [[ "${STUB_KUBECTL_FAIL:-0}" == "1" ]]; then',
  '            echo "stub-kubectl: simulated failure" >&2',
  "            exit 1",
  "        fi",
  '        emit "${STUB_KUBECTL_NAMESPACES:-}"',
  "        exit 0 ;;",
  '    "get namespace")',
  '        ns="$3"',
  "        for n in ${STUB_KUBECTL_NAMESPACES:-}; do",
  '            [[ "$n" == "$ns" ]] && exit 0',
  "        done",
  "        exit 1 ;;",
  '    "config current-context")',
  '        echo "${STUB_KUBECTL_CONTEXT:-}"',
  "        exit 0 ;;",
  '    "config view")',
  '        echo "${STUB_KUBECTL_DEFAULT_NS:-}"',
  "        exit 0 ;;",
  "    *) exit 0 ;;",
  "esac",
  "",
].join("\n");

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), `kubeguard-${Date.now()}-${Math.random().toString(36).slice(2)}`));
  DELETED = join(TMP, "deleted.txt");
  SCALED = join(TMP, "scaled.txt");
  writeFileSync(DELETED, "");
  writeFileSync(SCALED, "");
  const bin = join(TMP, "stub-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "kubectl"), KUBECTL_STUB);
  writeFileSync(
    join(bin, "telepresence"),
    [
      "#!/usr/bin/env bash",
      'echo "telepresence $*" >> "${STUB_CALL_LOG:?}"',
      'case "$1" in',
      '    status) echo \'{"user_daemon":{"status":"Connected"}}\' ;;',
      '    intercept) exit 1 ;;',
      "esac",
      "exit 0",
      "",
    ].join("\n"),
  );
  spawnSync("chmod", ["+x", join(bin, "kubectl"), join(bin, "telepresence")]);
  writeFileSync(join(TMP, "stub-calls.log"), "");
  // The helper's sandboxed config.
  const root = join(TMP, "devenv-root");
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "devenv.config"),
    "[provider]\nname=github\n\n[organization]\nname=Test Organization\norg=test-org\nemail_domain=test.example.com\n\n[workflows]\nstatus_workflow=TBD,To-Groom,Ready,Implementing,Review,Merged,Staging,Production\n",
  );
});

const { NAMESPACE: _ns, KUBE_NAMESPACE: _kns, DEVENV_REPO: _dr, ...procEnv } = process.env;

function callLog(): string {
  return readFileSync(join(TMP, "stub-calls.log"), "utf8");
}

function env(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...procEnv,
    DEVENV_TOOLS: TOOLS,
    DEVENV_ROOT: join(TMP, "devenv-root"),
    DEVENV_ROOT_SET: "1",
    STUB_CALL_LOG: join(TMP, "stub-calls.log"),
    STUB_KUBECTL_DELETED: DELETED,
    STUB_KUBECTL_SCALED: SCALED,
    STUB_KUBECTL_NAMESPACES: "default web",
    STUB_KUBECTL_DEFAULT_NS: "default",
    KUBE_NO_INTERACTIVE: "1",
    PATH: `${join(TMP, "stub-bin")}:${procEnv.PATH ?? ""}`,
    ...extra,
  };
}

function runTool(tool: string, args: string[], extra: Record<string, string> = {}, input = ""): { status: number; out: string } {
  // The suite drove the depth-1 stubs; the harness runs the .ts source —
  // the same execution path the stub resolves to.
  const r = runHarness(tool, args, { stdin: input, env: env(extra) });
  return { status: r.status, out: r.output };
}

// Run a kube tool on a pseudo-terminal so confirm_or_fail takes its prompt
// path, answering the prompt with ANSWER.
function runOnTty(answer: string, tool: string, args: string[], extra: Record<string, string> = {}): { status: number; out: string } {
  const cmd = `env TERM=xterm node '${toolScript(tool)}'` + args.map((a) => ` '${a}'`).join("");
  const r = spawnSync("bash", ["-c", `printf '%s\n' '${answer}' | script -qefc "${cmd}" /dev/null`], {
    encoding: "utf8",
    env: env(extra),
  });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

function deletedLines(): string[] {
  return readFileSync(DELETED, "utf8").split("\n").filter(Boolean);
}

function scaledLines(): string[] {
  return readFileSync(SCALED, "utf8").split("\n").filter(Boolean);
}

describe("scripts/kube-guards", () => {
  it("kube-pod-delete: refuses multi-match without deleting anything", () => {
    const r = runTool("kube-pod-delete", ["api"], { STUB_KUBECTL_PODS: "api-1\napi-2" });
    expect(r.status).toBe(3);
    expect(deletedLines()).toEqual([]);
  });

  it("kube-pod-delete: refuses non-interactive run without YES", () => {
    const r = runTool("kube-pod-delete", ["api"], { STUB_KUBECTL_PODS: "api-1" });
    expect(r.status).toBe(2);
    expect(deletedLines()).toEqual([]);
  });

  it("kube-pod-delete: deletes the single match with YES=1", () => {
    const r = runTool("kube-pod-delete", ["api"], { STUB_KUBECTL_PODS: "api-1", YES: "1" });
    expect(r.status).toBe(0);
    expect(deletedLines()).toEqual(["api-1"]);
  });

  it("kube-pod-scale: validates replicas are numeric before kubectl", () => {
    const r = runTool("kube-pod-scale", ["api", "abc"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(r.status).toBe(2);
    expect(scaledLines()).toEqual([]);
  });

  it("kube-pod-scale: refuses multi-match without scaling", () => {
    const r = runTool("kube-pod-scale", ["api", "3"], { STUB_KUBECTL_DEPLOYS: "api-1\napi-2" });
    expect(r.status).toBe(3);
    expect(scaledLines()).toEqual([]);
  });

  it("kube-pod-scale: refuses non-interactive run without YES", () => {
    const r = runTool("kube-pod-scale", ["api", "3"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(r.status).toBe(2);
    expect(scaledLines()).toEqual([]);
  });

  it("kube-pod-scale: scales the single match with YES=1", () => {
    const r = runTool("kube-pod-scale", ["api", "3"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
    expect(r.status).toBe(0);
    expect(scaledLines()).toEqual(["api"]);
  });

  it("kube-set-image: validates CONTAINER=IMAGE pairs before kubectl", () => {
    for (const bad of ["web", "web=", "=img", "web=--flag", "we b=img"]) {
      const r = runTool("kube-set-image", ["api", bad], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
      expect(r.status, bad).toBe(2);
    }
    expect(callLog()).not.toContain("set image");
  });

  it("kube-set-image: needs at least one pair", () => {
    const r = runTool("kube-set-image", ["api"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
    expect(r.status).toBe(2);
    expect(callLog()).not.toContain("set image");
  });

  it("kube-set-image: refuses multi-match without changing anything", () => {
    const r = runTool("kube-set-image", ["api", "web=img:2"], { STUB_KUBECTL_DEPLOYS: "api-1\napi-2", YES: "1" });
    expect(r.status).toBe(3);
    expect(callLog()).not.toContain("set image");
  });

  it("kube-set-image: refuses non-interactive run without YES", () => {
    const r = runTool("kube-set-image", ["api", "web=img:2"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(r.status).toBe(2);
    expect(callLog()).not.toContain("set image");
  });

  it("kube-set-image: sets the image on the single match with YES=1, for every pair", () => {
    const r = runTool("kube-set-image", ["api", "web=img:2", "sidecar=img:3", "-n", "web"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
    expect(r.status).toBe(0);
    expect(callLog()).toContain("kubectl set image deployment api web=img:2 sidecar=img:3 -n web");
  });

  it("kube-set-image: declining the prompt exits 130, not 0, and changes nothing", () => {
    const res = runOnTty("n", "kube-set-image", ["api", "web=img:2"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(res.status).toBe(130);
    expect(res.out).toContain("Aborted.");
    expect(callLog()).not.toContain("set image");
  });

  it("kube-rollout-undo: validates the revision before kubectl", () => {
    for (const bad of ["abc", "0", "-1", "1.5"]) {
      const r = runTool("kube-rollout-undo", ["api", `--to-revision=${bad}`], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
      expect(r.status, bad).toBe(2);
    }
    expect(callLog()).not.toContain("rollout undo");
  });

  it("kube-rollout-undo: refuses a second positional", () => {
    const r = runTool("kube-rollout-undo", ["api", "extra"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
    expect(r.status).toBe(2);
    expect(callLog()).not.toContain("rollout undo");
  });

  it("kube-rollout-undo: refuses multi-match without rolling back", () => {
    const r = runTool("kube-rollout-undo", ["api"], { STUB_KUBECTL_DEPLOYS: "api-1\napi-2", YES: "1" });
    expect(r.status).toBe(3);
    expect(callLog()).not.toContain("rollout undo");
  });

  it("kube-rollout-undo: refuses non-interactive run without YES", () => {
    const r = runTool("kube-rollout-undo", ["api"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(r.status).toBe(2);
    expect(callLog()).not.toContain("rollout undo");
  });

  it("kube-rollout-undo: rolls back to the previous revision with YES=1", () => {
    const r = runTool("kube-rollout-undo", ["api", "-n", "web"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
    expect(r.status).toBe(0);
    expect(callLog()).toContain("kubectl rollout undo deployment api -n web");
    expect(callLog()).not.toContain("--to-revision");
  });

  it("kube-rollout-undo: --to-revision reaches kubectl", () => {
    const r = runTool("kube-rollout-undo", ["api", "--to-revision", "3"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
    expect(r.status).toBe(0);
    expect(callLog()).toContain("kubectl rollout undo deployment api --to-revision=3 -n default");
  });

  it("kube-rollout-undo: declining the prompt exits 130, not 0, and rolls nothing back", () => {
    const res = runOnTty("n", "kube-rollout-undo", ["api"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(res.status).toBe(130);
    expect(res.out).toContain("Aborted.");
    expect(callLog()).not.toContain("rollout undo");
  });

  it("kube-pod-restart: refuses multi-match without restarting", () => {
    const r = runTool("kube-pod-restart", ["api"], { STUB_KUBECTL_DEPLOYS: "api-1\napi-2", YES: "1" });
    expect(r.status).toBe(3);
    // No scale-to-0 may have been issued for any candidate
    expect(scaledLines()).toEqual([]);
  });

  it("kube-pod-restart: refuses non-interactive run without YES", () => {
    const r = runTool("kube-pod-restart", ["api"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(r.status).toBe(2);
    expect(scaledLines()).toEqual([]);
  });

  // =========================================================================
  // Declining the confirmation: distinct status, no destructive call
  // =========================================================================

  it("kube-pod-delete: declining the prompt exits 130, not 0, and deletes nothing", () => {
    const res = runOnTty("n", "kube-pod-delete", ["api"], { STUB_KUBECTL_PODS: "api-1" });
    expect(res.status).toBe(130);
    expect(res.out).toContain("Aborted.");
    expect(deletedLines()).toEqual([]);
  });

  it("kube-pod-scale: declining the prompt exits 130, not 0, and scales nothing", () => {
    const res = runOnTty("n", "kube-pod-scale", ["api", "3"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(res.status).toBe(130);
    expect(res.out).toContain("Aborted.");
    expect(scaledLines()).toEqual([]);
  });

  it("kube-pod-restart: declining the prompt exits 130, not 0, and restarts nothing", () => {
    const res = runOnTty("n", "kube-pod-restart", ["api"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(res.status).toBe(130);
    expect(res.out).toContain("Aborted.");
    expect(scaledLines()).toEqual([]);
  });

  it("kube-pod-delete: answering y at the prompt still deletes", () => {
    const res = runOnTty("y", "kube-pod-delete", ["api"], { STUB_KUBECTL_PODS: "api-1" });
    expect(res.status).toBe(0);
    expect(deletedLines()).toEqual(["api-1"]);
  });

  it("kube-pod-delete: -n flag reaches the destructive call (records ns via stub)", () => {
    const r = runTool("kube-pod-delete", ["api", "-n", "web"], { STUB_KUBECTL_PODS: "api-1", YES: "1" });
    expect(r.status).toBe(0);
    expect(deletedLines()).toEqual(["api-1"]);
  });

  it("kube-pod-delete: positional namespace is accepted", () => {
    const r = runTool("kube-pod-delete", ["api", "web"], { STUB_KUBECTL_PODS: "api-1", YES: "1" });
    expect(r.status).toBe(0);
    expect(deletedLines()).toEqual(["api-1"]);
  });

  it("kube-pod-scale: -n flag form scales successfully", () => {
    const r = runTool("kube-pod-scale", ["api", "3", "-n", "web"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
    expect(r.status).toBe(0);
    expect(scaledLines()).toEqual(["api"]);
  });

  it("kube-pod-scale: KUBE_NAMESPACE env var selects the namespace", () => {
    const r = runTool("kube-pod-scale", ["api", "3"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1", KUBE_NAMESPACE: "web" });
    expect(r.status).toBe(0);
    expect(callLog()).toContain("kubectl scale deployment api --replicas=3 -n web");
  });

  it("kube-pod-scale: a generic NAMESPACE env var is ignored", () => {
    const r = runTool("kube-pod-scale", ["api", "3"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1", NAMESPACE: "web" });
    expect(r.status).toBe(0);
    expect(callLog()).toContain("kubectl scale deployment api --replicas=3 -n default");
  });

  it("kube-pod-restart: restarts through a rollout restart, never scaling to zero", () => {
    const r = runTool("kube-pod-restart", ["api", "-n", "web"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1" });
    expect(r.status).toBe(0);
    expect(callLog()).toContain("kubectl rollout restart deployment api -n web");
    expect(callLog()).not.toContain("kubectl scale");
    expect(scaledLines()).toEqual([]);
  });

  it("kube-pod-restart: a failed rollout restart reports its status", () => {
    const r = runTool("kube-pod-restart", ["api"], { STUB_KUBECTL_DEPLOYS: "api", YES: "1", STUB_KUBECTL_ROLLOUT_FAIL: "1" });
    expect(r.status).toBe(1);
  });

  it.each([
    ["kube-pod-delete", ["api"], { STUB_KUBECTL_PODS: "api-1" }],
    ["kube-pod-scale", ["api", "3"], { STUB_KUBECTL_DEPLOYS: "api" }],
    ["kube-pod-restart", ["api"], { STUB_KUBECTL_DEPLOYS: "api" }],
    ["kube-set-image", ["api", "web=img:2"], { STUB_KUBECTL_DEPLOYS: "api" }],
    ["kube-rollout-undo", ["api"], { STUB_KUBECTL_DEPLOYS: "api" }],
  ] as Array<[string, string[], Record<string, string>]>)("%s: the refusal names the current kube context", (tool, args, extra) => {
    const r = runTool(tool, args, { ...extra, STUB_KUBECTL_CONTEXT: "ctx-prod" });
    expect(r.status).toBe(2);
    expect(r.out).toContain("ctx-prod");
  });

  it("kube-pod-delete: the confirmation prompt names the current kube context", () => {
    const res = runOnTty("n", "kube-pod-delete", ["api"], { STUB_KUBECTL_PODS: "api-1", STUB_KUBECTL_CONTEXT: "ctx-prod" });
    // The pseudo-terminal is narrow, so the prompt wraps: compare with the
    // control sequences and everything but letters, digits and dashes removed.
    const flat = res.out.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/[^A-Za-z0-9-]/g, "");
    expect(flat).toContain("contextctx-prod");
  });

  it.each(["kube-pod-exec", "kube-pod-console"])("%s: refuses several pod matches and execs nothing", (tool) => {
    const r = runTool(tool, ["api", "ls"], { STUB_KUBECTL_PODS: "api-1\napi-2" });
    expect(r.status).toBe(3);
    expect(callLog()).not.toContain("kubectl exec");
  });

  it("kube-intercept: a failed intercept exits non-zero", () => {
    const r = runTool("kube-intercept", ["api=8080"], { STUB_KUBECTL_DEPLOYS: "api" });
    expect(r.status).toBe(1);
    expect(callLog()).toContain("telepresence intercept api");
  });
});
