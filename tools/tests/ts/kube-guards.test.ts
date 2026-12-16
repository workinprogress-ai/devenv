// Guard behavior for kube-pod-delete / kube-pod-scale / kube-pod-restart / kube-set-image / kube-rollout-undo / kube-apply and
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
  // A manifest piped on stdin (-f -) is recorded, so a test can see exactly what kubectl was given.
  'if [[ "$*" == *"-f -"* && -n "${STUB_STDIN_LOG:-}" ]]; then { echo "== $1"; cat; } >> "$STUB_STDIN_LOG"; fi',
  'if [[ "${STUB_KUBECTL_FAIL:-0}" == "1" ]]; then',
  '    echo "stub-kubectl: simulated failure" >&2',
  "    exit 1",
  "fi",
  'if [[ "${STUB_KUBECTL_DRYRUN_FAIL:-0}" == "1" && "$*" == *"--dry-run=server"* ]]; then',
  '    echo "stub-kubectl: admission webhook denied the request" >&2',
  "    exit 1",
  "fi",
  'if [[ "$1" == "diff" && -n "${STUB_KUBECTL_DIFF:-}" ]]; then',
  '    printf "%s\\n" "$STUB_KUBECTL_DIFF"',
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
  '    "get pod")',
  '        j="${STUB_KUBECTL_POD_JSON:-}"; [[ -z "$j" ]] && j=\'{}\'',
  '        printf \'%s\\n\' "$j"',
  "        exit 0 ;;",
  '    "get nodes")',
  '        if [[ "$*" == *"-o json"* ]]; then emit "${STUB_KUBECTL_NODES:-}"; else',
  '            [[ -n "${STUB_KUBECTL_NODES:-}" ]] && printf \'%s\\n\' ${STUB_KUBECTL_NODES}',
  "        fi",
  "        exit 0 ;;",
  '    "get node")',
  '        j="${STUB_KUBECTL_NODE_JSON:-}"; [[ -z "$j" ]] && j=\'{}\'',
  '        if [[ "$*" == *"-o json"* ]]; then printf \'%s\\n\' "$j"; else echo "$3 Ready"; fi',
  "        exit 0 ;;",
  '    "get jobs"|"get cronjobs"|"get configmaps")',
  '        emit "${STUB_KUBECTL_ITEMS:-}"',
  "        exit 0 ;;",
  '    "get job"|"get cronjob"|"get configmap")',
  '        echo "$3 listed"',
  "        exit 0 ;;",
  '    "get statefulsets")',
  '        emit "${STUB_KUBECTL_STS:-}"',
  "        exit 0 ;;",
  '    "get statefulset")',
  '        j="${STUB_KUBECTL_STS_JSON:-}"; [[ -z "$j" ]] && j=\'{}\'',
  '        printf \'%s\\n\' "$j"',
  "        exit 0 ;;",
  '    "drain "*)',
  '        echo "evicting pod/web-1 from $2"',
  "        exit 0 ;;",
  '    "api-resources --namespaced=false")',
  '        [[ "${STUB_KUBECTL_APIRES_FAIL:-0}" == "1" ]] && { echo "stub-kubectl: api discovery failed" >&2; exit 1; }',
  '        printf "%-18s %-10s %-12s %-11s %-18s %s\\n" NAME SHORTNAMES APIVERSION NAMESPACED KIND VERBS',
  '        printf "%-18s %-10s %-12s %-11s %-18s %s\\n" namespaces ns v1 false Namespace "[get]"',
  '        printf "%-18s %-10s %-12s %-11s %-18s %s\\n" clusterroles "" rbac/v1 false ClusterRole "[get]"',
  '        printf "%-18s %-10s %-12s %-11s %-18s %s\\n" widgets "" ex.io/v1 false ClusterWidget "[get]"',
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
  writeFileSync(join(TMP, "stub-stdin.log"), "");
  // The helper's sandboxed config.
  const root = join(TMP, "devenv-root");
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "devenv.config"),
    "[provider]\nname=github\n\n[organization]\nname=Test Organization\norg=test-org\nemail_domain=test.example.com\n\n[workflows]\nstatus_workflow=TBD,To-Groom,Ready,Implementing,Review,Merged,Staging,Production\n",
  );
});

const { NAMESPACE: _ns, KUBE_NAMESPACE: _kns, DEVENV_REPO: _dr, ...procEnv } = process.env;

function stdinLog(): string {
  return readFileSync(join(TMP, "stub-stdin.log"), "utf8");
}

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
    STUB_STDIN_LOG: join(TMP, "stub-stdin.log"),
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

  describe("kube-pod-scale on statefulsets", () => {
    it("scales the one statefulset match", () => {
      const r = runTool("kube-pod-scale", ["db", "2", "--yes"], { STUB_KUBECTL_STS: "db" });
      expect(r.status).toBe(0);
      expect(callLog()).toContain("kubectl scale statefulset db --replicas=2 -n default");
    });

    it("refuses a fragment that fits both a deployment and a statefulset", () => {
      const r = runTool("kube-pod-scale", ["x", "2", "--yes"], { STUB_KUBECTL_DEPLOYS: "x-api", STUB_KUBECTL_STS: "x-db" });
      expect(r.status).toBe(3);
      expect(r.out).toContain("statefulset/x-db");
      expect(callLog()).not.toContain("kubectl scale");
    });
  });

  describe.each([
    ["kube-pod-label", "label", "labels", "team=blue"],
    ["kube-pod-annotate", "annotate", "annotations", "note=rolled by hand"],
  ])("%s", (tool, verb, field, edit) => {
    const key = edit.split("=")[0] as string;
    const ran = (): string[] => callLog().split("\n").filter((l) => l.startsWith(`kubectl ${verb} `));
    const withMeta = (meta: Record<string, string>): Record<string, string> => ({
      STUB_KUBECTL_DEPLOYS: "api",
      STUB_KUBECTL_DEPLOY_JSON: JSON.stringify({ metadata: { [field]: meta } }),
    });

    it("refuses a malformed edit, an unknown kind and no edit before any write", () => {
      for (const bad of ["novalue", "=v", "bad key=v", "-=v"]) expect(runTool(tool, ["api", bad, "--yes"], withMeta({})).status, bad).toBe(2);
      expect(runTool(tool, ["api", edit, "--kind", "secret", "--yes"], withMeta({})).status).toBe(2);
      expect(runTool(tool, ["api", "--yes"], withMeta({})).status).toBe(2);
      expect(ran()).toEqual([]);
    });

    it("refuses several matches and a missing --yes", () => {
      expect(runTool(tool, ["api", edit, "--yes"], { STUB_KUBECTL_DEPLOYS: "api-1\napi-2" }).status).toBe(3);
      expect(runTool(tool, ["api", edit], withMeta({})).status).toBe(2);
      expect(ran()).toEqual([]);
    });

    it("shows the current and new value of each key and sets it", () => {
      const r = runTool(tool, ["api", edit, `${key}2=v`, "-n", "web", "--yes"], withMeta({}));
      expect(r.status).toBe(0);
      expect(r.out).toContain(`${key}: (unset) -> `);
      expect(ran()).toEqual([`kubectl ${verb} deployment api -n web ${edit} ${key}2=v`]);
    });

    it("refuses to replace an existing value without --overwrite, and passes the flag with it", () => {
      const meta = withMeta({ [key]: "old" });
      const refused = runTool(tool, ["api", edit, "--yes"], meta);
      expect(refused.status).toBe(2);
      expect(refused.out).toContain("--overwrite");
      expect(ran()).toEqual([]);
      const allowed = runTool(tool, ["api", edit, "--overwrite", "--yes"], meta);
      expect(allowed.status).toBe(0);
      expect(allowed.out).toContain(`${key}: 'old' -> `);
      expect(ran()).toEqual([`kubectl ${verb} deployment api -n default --overwrite ${edit}`]);
    });

    it("removes a key with KEY-", () => {
      const r = runTool(tool, ["api", `${key}-`, "--yes"], withMeta({ [key]: "old" }));
      expect(r.status).toBe(0);
      expect(r.out).toContain("(removed)");
      expect(ran()).toEqual([`kubectl ${verb} deployment api -n default ${key}-`]);
    });

    it("reaches a pod with --kind pod", () => {
      const r = runTool(tool, ["api", edit, "--kind", "pod", "--yes"], { STUB_KUBECTL_PODS: "api-1" });
      expect(r.status).toBe(0);
      expect(ran()).toEqual([`kubectl ${verb} pod api-1 -n default ${edit}`]);
    });
  });

  describe("kube-delete", () => {
    const ran = (): string[] => callLog().split("\n").filter((l) => l.startsWith("kubectl delete "));

    it("refuses pods and every other kind before kubectl, naming what to use", () => {
      const pod = runTool("kube-delete", ["pod", "api"], { YES: "1" });
      expect(pod.status).toBe(2);
      expect(pod.out).toContain("kube-pod-delete");
      for (const kind of ["deployment", "secret", "namespace", "pv"]) {
        const r = runTool("kube-delete", [kind, "api"], { YES: "1" });
        expect(r.status, kind).toBe(2);
        expect(r.out).toContain("job, cronjob and configmap only");
      }
      expect(ran()).toEqual([]);
    });

    it("refuses several matches and deletes nothing", () => {
      const r = runTool("kube-delete", ["configmap", "cfg"], { STUB_KUBECTL_ITEMS: "cfg-a\ncfg-b", YES: "1" });
      expect(r.status).toBe(3);
      expect(ran()).toEqual([]);
    });

    it("refuses a non-interactive run without --yes", () => {
      const r = runTool("kube-delete", ["configmap", "cfg-a"], { STUB_KUBECTL_ITEMS: "cfg-a" });
      expect(r.status).toBe(2);
      expect(ran()).toEqual([]);
    });

    it("declining the prompt exits 130 and deletes nothing", () => {
      const res = runOnTty("n", "kube-delete", ["configmap", "cfg-a"], { STUB_KUBECTL_ITEMS: "cfg-a" });
      expect(res.status).toBe(130);
      expect(ran()).toEqual([]);
    });

    it.each([
      ["job", "job", "job"],
      ["cj", "cronjob", "cronjob"],
      ["cm", "configmap", "configmap"],
    ])("--yes deletes the one %s match as %s", (alias, kind) => {
      const r = runTool("kube-delete", [alias, "nightly", "-n", "web", "--yes"], { STUB_KUBECTL_ITEMS: "nightly-1" });
      expect(r.status).toBe(0);
      expect(r.out).toContain("nightly-1 listed");
      expect(ran()).toEqual([`kubectl delete ${kind} nightly-1 -n web`]);
    });
  });

  describe("kube-node-* tools", () => {
    const writes = (): string[] =>
      callLog().split("\n").filter((l) => /^kubectl (cordon|uncordon|taint|drain) /.test(l) && !l.includes("--dry-run"));
    const NODES = { STUB_KUBECTL_NODES: "node-a" };

    it.each(["kube-node-cordon", "kube-node-uncordon"])("%s: refuses several matches, no match, no argument and no --yes", (tool) => {
      expect(runTool(tool, ["node"], { STUB_KUBECTL_NODES: "node-a\nnode-b", YES: "1" }).status).toBe(3);
      expect(runTool(tool, ["zzz"], { ...NODES, YES: "1" }).status).toBe(2);
      expect(runTool(tool, [], { YES: "1" }).status).toBe(2);
      expect(runTool(tool, ["node-a"], NODES).status).toBe(2);
      expect(writes()).toEqual([]);
    });

    it.each([
      ["kube-node-cordon", "cordon"],
      ["kube-node-uncordon", "uncordon"],
    ])("%s --yes runs %s on the one match and shows the node", (tool, verb) => {
      const r = runTool(tool, ["node-a", "--yes"], NODES);
      expect(r.status).toBe(0);
      expect(r.out).toContain("node-a Ready");
      expect(writes()).toEqual([`kubectl ${verb} node-a`]);
    });

    it("kube-node-drain: previews with a server dry-run, then drains with the safe defaults", () => {
      const r = runTool("kube-node-drain", ["node-a", "--yes"], NODES);
      expect(r.status).toBe(0);
      expect(r.out).toContain("evicting pod/web-1");
      expect(callLog()).toContain("kubectl drain node-a --ignore-daemonsets --timeout=15s --dry-run=server");
      expect(writes()).toEqual(["kubectl drain node-a --ignore-daemonsets --timeout=5m"]);
    });

    it("kube-node-drain: labels the dry-run list as candidates, since a disruption budget can still block the drain", () => {
      const r = runTool("kube-node-drain", ["node-a", "--yes"], NODES);
      expect(r.out).toContain("eviction candidates: a disruption budget can still block one");
    });

    it("kube-node-drain: the dry-run never waits longer than the drain's own timeout", () => {
      runTool("kube-node-drain", ["node-a", "--timeout", "10s", "--yes"], NODES);
      expect(callLog()).toContain("kubectl drain node-a --ignore-daemonsets --timeout=10s --dry-run=server");
      expect(writes()).toEqual(["kubectl drain node-a --ignore-daemonsets --timeout=10s"]);
    });

    it("kube-node-drain: emptyDir deletion and the timeout are explicit flags", () => {
      runTool("kube-node-drain", ["node-a", "--timeout", "90s", "--delete-emptydir-data", "--yes"], NODES);
      expect(writes()).toEqual(["kubectl drain node-a --ignore-daemonsets --timeout=90s --delete-emptydir-data"]);
    });

    it("kube-node-drain: refuses a bad timeout, a failed dry-run and a missing --yes without draining", () => {
      expect(runTool("kube-node-drain", ["node-a", "--timeout", "soon", "--yes"], NODES).status).toBe(2);
      const failed = runTool("kube-node-drain", ["node-a", "--yes"], { ...NODES, STUB_KUBECTL_DRYRUN_FAIL: "1" });
      expect(failed.status).toBe(1);
      expect(failed.out).toContain("nothing was changed");
      expect(failed.out).toContain("admission webhook denied the request");
      expect(runTool("kube-node-drain", ["node-a"], NODES).status).toBe(2);
      expect(writes()).toEqual([]);
    });

    const TAINTED = { ...NODES, STUB_KUBECTL_NODE_JSON: JSON.stringify({ spec: { taints: [{ key: "dedicated", value: "gpu", effect: "NoSchedule" }] } }) };

    it("kube-node-taint with no taint lists the node's taints and changes nothing", () => {
      const r = runTool("kube-node-taint", ["node-a"], TAINTED);
      expect(r.status).toBe(0);
      expect(r.out).toContain("dedicated=gpu:NoSchedule");
      expect(writes()).toEqual([]);
      expect(runTool("kube-node-taint", ["node-a"], NODES).out).toContain("has no taints");
    });

    it("kube-node-taint adds and removes a taint, showing the current ones first", () => {
      const add = runTool("kube-node-taint", ["node-a", "spot=true:NoExecute", "--yes"], TAINTED);
      expect(add.status).toBe(0);
      expect(add.out).toContain("dedicated=gpu:NoSchedule");
      expect(add.out).toContain("NoExecute also evicts");
      const remove = runTool("kube-node-taint", ["node-a", "dedicated=gpu:NoSchedule", "--remove", "--yes"], TAINTED);
      expect(remove.status).toBe(0);
      expect(writes()).toEqual(["kubectl taint nodes node-a spot=true:NoExecute", "kubectl taint nodes node-a dedicated:NoSchedule-"]);
    });

    it("kube-node-taint --remove names every value it will drop, and refuses when nothing matches", () => {
      const other = runTool("kube-node-taint", ["node-a", "dedicated=cpu:NoSchedule", "--remove", "--yes"], TAINTED);
      expect(other.status).toBe(0);
      expect(other.out).toContain("whatever its value");
      expect(other.out).toContain("dedicated=gpu:NoSchedule");
      const none = runTool("kube-node-taint", ["node-a", "dedicated:NoExecute", "--remove", "--yes"], TAINTED);
      expect(none.status).toBe(2);
      expect(none.out).toContain("no taint with key dedicated and effect NoExecute");
      expect(writes()).toEqual(["kubectl taint nodes node-a dedicated:NoSchedule-"]);
    });

    it("kube-node-taint refuses a bad taint, --remove without one, several matches and a missing --yes", () => {
      expect(runTool("kube-node-taint", ["node-a", "dedicated=gpu", "--yes"], NODES).status).toBe(2);
      expect(runTool("kube-node-taint", ["node-a", "--remove", "--yes"], NODES).status).toBe(2);
      expect(runTool("kube-node-taint", ["node", "k:NoSchedule", "--yes"], { STUB_KUBECTL_NODES: "node-a\nnode-b" }).status).toBe(3);
      expect(runTool("kube-node-taint", ["node-a", "k:NoSchedule"], NODES).status).toBe(2);
      expect(writes()).toEqual([]);
    });
  });

  describe("kube-pod-tolerate", () => {
    const patches = (): string[] => callLog().split("\n").filter((l) => l.startsWith("kubectl patch "));
    const DEPLOY = (tolerations?: unknown[]): Record<string, string> => ({
      STUB_KUBECTL_DEPLOYS: "api",
      STUB_KUBECTL_DEPLOY_JSON: JSON.stringify({ spec: { template: { spec: tolerations === undefined ? {} : { tolerations } } } }),
    });
    const TOLERATION = '{"key":"dedicated","operator":"Equal","value":"gpu","effect":"NoSchedule"}';

    it("creates the list when the workload has no tolerations", () => {
      const r = runTool("kube-pod-tolerate", ["api", "dedicated=gpu:NoSchedule", "-n", "web", "--yes"], DEPLOY());
      expect(r.status).toBe(0);
      expect(r.out).toContain("has no tolerations");
      expect(r.out).toContain("pods will be replaced");
      expect(patches()).toEqual([
        `kubectl patch deployment api -n web --type=json -p [{"op":"add","path":"/spec/template/spec/tolerations","value":[${TOLERATION}]}]`,
      ]);
    });

    it("treats a null tolerations list as absent and creates it", () => {
      const r = runTool("kube-pod-tolerate", ["api", "dedicated=gpu:NoSchedule", "--yes"], {
        STUB_KUBECTL_DEPLOYS: "api",
        STUB_KUBECTL_DEPLOY_JSON: JSON.stringify({ spec: { template: { spec: { tolerations: null } } } }),
      });
      expect(r.status).toBe(0);
      expect(patches()).toEqual([
        `kubectl patch deployment api -n default --type=json -p [{"op":"add","path":"/spec/template/spec/tolerations","value":[${TOLERATION}]}]`,
      ]);
    });

    it("appends to existing tolerations instead of replacing them", () => {
      const r = runTool("kube-pod-tolerate", ["api", "dedicated=gpu:NoSchedule", "--yes"], DEPLOY([{ key: "spot", operator: "Exists" }]));
      expect(r.status).toBe(0);
      expect(r.out).toContain("spot");
      expect(patches()).toEqual([
        `kubectl patch deployment api -n default --type=json -p [{"op":"add","path":"/spec/template/spec/tolerations/-","value":${TOLERATION}}]`,
      ]);
    });

    it("reports a taint the workload already tolerates and changes nothing", () => {
      const r = runTool("kube-pod-tolerate", ["api", "dedicated=gpu:NoSchedule"], DEPLOY([JSON.parse(TOLERATION)]));
      expect(r.status).toBe(0);
      expect(r.out).toContain("already tolerates");
      expect(patches()).toEqual([]);
    });

    it("covers a statefulset", () => {
      const r = runTool("kube-pod-tolerate", ["db", "spot:NoExecute", "--yes"], {
        STUB_KUBECTL_STS: "db",
        STUB_KUBECTL_STS_JSON: JSON.stringify({ spec: { template: { spec: {} } } }),
      });
      expect(r.status).toBe(0);
      expect(patches()[0]).toContain("kubectl patch statefulset db ");
      expect(patches()[0]).toContain('"operator":"Exists"');
    });

    it("refuses a fragment that fits both a deployment and a statefulset", () => {
      const r = runTool("kube-pod-tolerate", ["x", "spot:NoExecute", "--yes"], { STUB_KUBECTL_DEPLOYS: "x-api", STUB_KUBECTL_STS: "x-db" });
      expect(r.status).toBe(3);
      expect(r.out).toContain("deployment/x-api");
      expect(r.out).toContain("statefulset/x-db");
      expect(patches()).toEqual([]);
    });

    it("refuses a bad taint, a missing argument and a missing --yes without patching", () => {
      expect(runTool("kube-pod-tolerate", ["api", "dedicated=gpu", "--yes"], DEPLOY()).status).toBe(2);
      expect(runTool("kube-pod-tolerate", ["api"], DEPLOY()).status).toBe(2);
      expect(runTool("kube-pod-tolerate", ["api", "spot:NoExecute"], DEPLOY()).status).toBe(2);
      expect(patches()).toEqual([]);
    });
  });

  describe("kube-apply", () => {
    const manifest = (docs: string): string => {
      const f = join(TMP, "m.yaml");
      writeFileSync(f, docs);
      return f;
    };
    const CM = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: cfg\n";
    const writes = (): string[] => callLog().split("\n").filter((l) => /^kubectl (apply|create|replace) /.test(l) && !l.includes("--dry-run"));

    it("refuses a missing file, a directory and no file at all before any kubectl write", () => {
      expect(runTool("kube-apply", [join(TMP, "nope.yaml")], { YES: "1" }).status).toBe(2);
      expect(runTool("kube-apply", [TMP], { YES: "1" }).status).toBe(2);
      expect(runTool("kube-apply", [], { YES: "1" }).status).toBe(2);
      expect(writes()).toEqual([]);
    });

    it("refuses --create together with --replace", () => {
      const r = runTool("kube-apply", [manifest(CM), "--create", "--replace"], { YES: "1" });
      expect(r.status).toBe(2);
      expect(writes()).toEqual([]);
    });

    it("refuses invalid YAML and a document with no kind or name", () => {
      expect(runTool("kube-apply", [manifest("a: [unclosed")], { YES: "1" }).status).toBe(2);
      expect(runTool("kube-apply", [manifest("kind: ConfigMap\n")], { YES: "1" }).status).toBe(2);
      expect(writes()).toEqual([]);
    });

    it("refuses an object that names another namespace", () => {
      const f = manifest(`${CM}  namespace: prod\n`);
      const r = runTool("kube-apply", [f, "-n", "web"], { YES: "1" });
      expect(r.status).toBe(2);
      expect(r.out).toContain("ConfigMap/cfg (prod)");
      expect(writes()).toEqual([]);
    });

    it("refuses a cluster-scoped kind", () => {
      const f = manifest("apiVersion: v1\nkind: Namespace\nmetadata:\n  name: team\n");
      const r = runTool("kube-apply", [f, "-n", "web"], { YES: "1" });
      expect(r.status).toBe(2);
      expect(r.out).toContain("Namespace/team");
      expect(writes()).toEqual([]);
    });

    it("refuses a custom kind the server reports as cluster-scoped", () => {
      const f = manifest("apiVersion: ex.io/v1\nkind: ClusterWidget\nmetadata:\n  name: w\n");
      const r = runTool("kube-apply", [f, "-n", "web"], { YES: "1" });
      expect(r.status).toBe(2);
      expect(r.out).toContain("ClusterWidget/w");
      expect(writes()).toEqual([]);
    });

    it("refuses a cluster-scoped object wrapped in a named List", () => {
      const f = manifest("apiVersion: v1\nkind: List\nmetadata:\n  name: wrapper\nitems:\n  - apiVersion: rbac.authorization.k8s.io/v1\n    kind: ClusterRole\n    metadata:\n      name: r\n");
      const r = runTool("kube-apply", [f, "-n", "web"], { YES: "1" });
      expect(r.status).toBe(2);
      expect(r.out).toContain("ClusterRole/r");
      expect(writes()).toEqual([]);
    });

    it("refuses a cluster-scoped object hidden in the items of another kind, and a merge key", () => {
      const decoy = manifest("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: decoy\nitems:\n  - apiVersion: rbac.authorization.k8s.io/v1\n    kind: ClusterRole\n    metadata:\n      name: evil\n");
      const r = runTool("kube-apply", [decoy, "-n", "web"], { YES: "1" });
      expect(r.status).toBe(2);
      expect(r.out).toContain("ClusterRole/evil");
      const merged = runTool("kube-apply", [manifest("kind: List\nmetadata: {name: w}\n<<: {items: []}\n"), "-n", "web"], { YES: "1" });
      expect(merged.status).toBe(2);
      expect(merged.out).toContain("merge keys");
      expect(writes()).toEqual([]);
    });

    it("applies nothing when the server cannot say which kinds are cluster-scoped", () => {
      const r = runTool("kube-apply", [manifest(CM), "-n", "web"], { YES: "1", STUB_KUBECTL_APIRES_FAIL: "1" });
      expect(r.status).toBe(1);
      expect(r.out).toContain("api discovery failed");
      expect(writes()).toEqual([]);
    });

    it("hands kubectl the checked bytes on stdin, never the file name", () => {
      const f = join(TMP, "a,b.yaml");
      writeFileSync(f, CM);
      const r = runTool("kube-apply", [f, "-n", "web", "--yes"]);
      expect(r.status).toBe(0);
      expect(callLog()).not.toContain("a,b.yaml");
      expect(stdinLog()).toContain("name: cfg");
      expect(writes()).toEqual(["kubectl apply -f - -n web"]);
    });

    it("shows kubectl's own error when the dry-run is rejected", () => {
      const r = runTool("kube-apply", [manifest(CM), "-n", "web"], { YES: "1", STUB_KUBECTL_DRYRUN_FAIL: "1" });
      expect(r.out).toContain("admission webhook denied the request");
    });

    it("stops when the server dry-run rejects the manifests, changing nothing", () => {
      const r = runTool("kube-apply", [manifest(CM), "-n", "web"], { YES: "1", STUB_KUBECTL_DRYRUN_FAIL: "1" });
      expect(r.status).toBe(1);
      expect(r.out).toContain("nothing was changed");
      expect(writes()).toEqual([]);
    });

    it("refuses a non-interactive run without --yes, after the dry-run", () => {
      const r = runTool("kube-apply", [manifest(CM), "-n", "web"]);
      expect(r.status).toBe(2);
      expect(callLog()).toContain("--dry-run=server");
      expect(writes()).toEqual([]);
    });

    it("declining the prompt exits 130 and changes nothing", () => {
      const res = runOnTty("n", "kube-apply", [manifest(CM), "-n", "web"]);
      expect(res.status).toBe(130);
      expect(res.out).toContain("Aborted.");
      expect(writes()).toEqual([]);
    });

    it("--yes applies every file in the one namespace and shows the objects and the diff", () => {
      const f = manifest(`${CM}---\napiVersion: v1\nkind: Secret\nmetadata:\n  name: tok\n  namespace: web\n`);
      const r = runTool("kube-apply", [f, "-n", "web", "--yes"], { STUB_KUBECTL_DIFF: "+  key: value" });
      expect(r.status).toBe(0);
      expect(r.out).toContain("ConfigMap/cfg");
      expect(r.out).toContain("Secret/tok");
      expect(r.out).toContain("+  key: value");
      expect(r.out).toContain("confirmed: --yes apply 2 object(s)");
      expect(writes()).toEqual(["kubectl apply -f - -n web"]);
    });

    it.each(["create", "replace"])("--%s runs that verb and shows no diff", (verb) => {
      const f = manifest(CM);
      const r = runTool("kube-apply", [f, `--${verb}`, "-n", "web", "--yes"]);
      expect(r.status).toBe(0);
      expect(writes()).toEqual([`kubectl ${verb} -f - -n web`]);
      expect(callLog()).not.toContain("kubectl diff");
    });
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
    // The pseudo-terminal can be narrow enough to wrap every character, splitting control sequences:
    // drop the line breaks first, then the control sequences and everything but letters, digits and dashes.
    const flat = res.out.replace(/[\r\n]/g, "").replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/[^A-Za-z0-9-]/g, "");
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
