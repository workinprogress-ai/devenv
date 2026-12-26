// Whether a pull request can be merged now: the rules, what each provider
// reports for them, and pr-get --checks from end to end with a stubbed gh.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeState, type MergeFacts } from "../../lib/domain/pr-merge-state.ts";
import { prsView } from "../../lib/providers/azure/prs.ts";
import { azureFixture, azureJson, stubAzureFetch, useAzureEnv } from "./harness/azure-stub.ts";
import { runTool } from "./harness/index.ts";

vi.setConfig({ testTimeout: 60_000 });

const pr = (over: Partial<MergeFacts> = {}): MergeFacts => ({
  state: "OPEN", isDraft: false, baseRefName: "main", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", changesRequestedBy: [], checks: [{ name: "test", state: "passed", url: "" }], ...over,
});
const failed = { name: "lint", state: "failed", url: "" } as const;
const running = { name: "build", state: "running", url: "" } as const;

describe("mergeState", () => {
  it.each<[string, Partial<MergeFacts>, string, RegExp]>([
    ["everything passed", {}, "ready", /^$/],
    ["there are no checks", { checks: [] }, "ready", /^$/],
    ["merged", { state: "MERGED" }, "hold", /merged already/],
    ["closed", { state: "CLOSED" }, "hold", /closed/],
    ["a draft", { isDraft: true }, "hold", /draft/],
    ["a conflict", { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }, "hold", /^it has conflicts with main$/],
    ["requested changes", { changesRequestedBy: [{ login: "ana" }] }, "hold", /changes are requested by ana/],
    ["a failed check, also while another runs", { checks: [failed, running] }, "hold", /^checks failed: lint$/],
    ["a branch that has to be updated", { mergeStateStatus: "BEHIND" }, "hold", /up to date with main/],
    ["a rule that blocks", { mergeStateStatus: "BLOCKED" }, "hold", /rules of the repo/],
    ["a required check that still runs", { mergeStateStatus: "BLOCKED", checks: [running] }, "wait", /^checks are still running: build$/],
    ["a merge the host has not tried yet", { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }, "wait", /has not worked out/],
  ])("%s", (_, over, state, reasons) => {
    const got = mergeState(pr(over));
    expect(got.state).toBe(state);
    expect(got.reasons.join("; ")).toMatch(reasons);
  });
});

describe("on Azure", () => {
  const REPO = "https://dev.azure.com/test-org/test-project/_apis/git/repositories/widgets";
  let restoreEnv: () => void = () => {};
  beforeEach(() => {
    restoreEnv = useAzureEnv("test-org", "test-project");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    restoreEnv();
  });

  it("reads builds, statuses and votes, and asks for checks only when they are wanted", async () => {
    const BUILD = "0609b952-1397-4640-95ec-e00a01b2c241";
    const STATUS = "cbdc66da-9728-4af8-aada-9a5a32e4a226";
    const evaluation = (type: string, status: string, name: string): unknown => ({ status, configuration: { type: { id: type }, settings: type === BUILD ? { displayName: null } : { statusName: name } }, context: type === BUILD ? { buildDefinitionName: name } : null });
    const raw = { ...azureFixture<Record<string, unknown>>("pullrequest.completed.json"), reviewers: [{ displayName: "Ana", vote: -5 }, { displayName: "Bo", vote: 10 }] };
    const stub = stubAzureFetch([
      { method: "GET", url: `${REPO}/pullrequests/11912?api-version=7.1`, respond: azureJson(raw) },
      { method: "GET", url: /policy\/evaluations\?artifactId=vstfs%3A%2F%2F%2FCodeReview%2FCodeReviewId%2F00000000-0000-4000-8000-000000000001%2F11912/, respond: azureJson({ value: [
        evaluation(BUILD, "approved", "ci"), evaluation(BUILD, "running", "slow"), evaluation(BUILD, "queued", "next"), evaluation(BUILD, "rejected", "e2e"), evaluation(BUILD, "notApplicable", "other"),
        evaluation(STATUS, "broken", "scan"), evaluation("fa4e907d-c16b-4a4c-9dfa-4906e5d171dd", "queued", "reviewers"),
      ] }) },
      { method: "GET", url: /pullrequests\/11912\/statuses/, respond: azureJson({ value: [
        { id: 2, state: "succeeded", context: { genre: "sec", name: "deps" }, targetUrl: "https://x/2" }, { id: 1, state: "failed", context: { genre: "sec", name: "deps" } }, { id: 3, state: "error", context: { name: "docs" } },
      ] }) },
    ]);
    const got = JSON.parse((await prsView("widgets", 11912, { json: "checks,changesRequestedBy" })) as string) as MergeFacts;
    expect(got.changesRequestedBy).toEqual([{ login: "Ana" }]);
    expect(got.checks.map((c) => [c.name, c.state])).toEqual([["ci", "passed"], ["slow", "running"], ["next", "running"], ["e2e", "failed"], ["scan", "failed"], ["sec/deps", "passed"], ["docs", "failed"]]);
    const before = stub.requests.length;
    await prsView("widgets", 11912, { json: "title" });
    expect(stub.requests.length).toBe(before + 1);
  });
});

describe("pr-get --checks on GitHub", () => {
  let dir = "";
  /** Runs pr-get with a gh that answers with these fields, and gives back its result and what gh was asked. */
  const get = (answer: Record<string, unknown>, ...args: string[]): { status: number | null; stdout: string; stderr: string } => {
    writeFileSync(join(dir, "answer.json"), JSON.stringify(answer));
    writeFileSync(join(dir, "bin", "gh"), `#!/usr/bin/env bash\n[ "$1" = auth ] && exit 0\nprintf '%s\\n' "$*" >> "${dir}/gh.log"\ncat "${dir}/answer.json"\n`);
    chmodSync(join(dir, "bin", "gh"), 0o755);
    return runTool("pr-get", ["7", ...args], { env: { PATH: `${dir}/bin:${process.env["PATH"] ?? ""}`, DEVENV_REPO: "acme/app" } });
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pr-get-"));
    mkdirSync(join(dir, "bin"));
  });

  const answer = { number: 7, title: "feat: x", state: "OPEN", isDraft: false, baseRefName: "main", mergeable: "MERGEABLE", mergeStateStatus: "UNSTABLE" };

  it("gives each check, who requested changes, and what follows from it", () => {
    const r = get({
      ...answer,
      reviews: [
        { author: { login: "ana" }, state: "CHANGES_REQUESTED" }, { author: { login: "ana" }, state: "COMMENTED" },
        { author: { login: "bo" }, state: "CHANGES_REQUESTED" }, { author: { login: "bo" }, state: "APPROVED" },
      ],
      statusCheckRollup: [
        { name: "test", workflowName: "ci", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://x/1" }, { name: "docs", workflowName: "ci", status: "COMPLETED", conclusion: "SKIPPED" },
        { name: "e2e", workflowName: "ci", status: "COMPLETED", conclusion: "CANCELLED", startedAt: "2026-01-01T00:00:00Z" }, { name: "e2e", workflowName: "ci", status: "IN_PROGRESS", conclusion: "", startedAt: "2026-01-01T00:01:00Z" },
        { name: "stopped", workflowName: "ci", status: "COMPLETED", conclusion: "CANCELLED", startedAt: "2026-01-01T00:00:00Z" }, { context: "legacy", state: "ERROR", targetUrl: "https://x/2" },
      ],
    }, "--checks");
    expect(r.stderr).toBe("");
    const got = JSON.parse(r.stdout) as MergeFacts & { title: string; merge: { state: string; reasons: string[] }; statusCheckRollup?: unknown };
    expect(got.title).toBe("feat: x");
    expect(got.statusCheckRollup).toBeUndefined();
    expect(got.checks.map((c) => [c.name, c.state])).toEqual([["test", "passed"], ["docs", "passed"], ["e2e", "running"], ["stopped", "failed"], ["legacy", "failed"]]);
    expect(got.changesRequestedBy).toEqual([{ login: "ana" }]);
    expect(got.merge).toEqual({ state: "hold", reasons: ["changes are requested by ana", "checks failed: stopped, legacy"] });
  });

  it("says ready when nothing is in the way, and leaves the plain call as it was", () => {
    const passed = { ...answer, mergeStateStatus: "CLEAN", reviews: [], statusCheckRollup: [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }] };
    expect(JSON.parse(get(passed, "--checks").stdout)).toMatchObject({ merge: { state: "ready", reasons: [] } });
    expect(JSON.parse(get(answer).stdout)).toEqual(answer);
  });
});
