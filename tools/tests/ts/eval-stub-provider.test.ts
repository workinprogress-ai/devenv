// The eval stub provider: the `gh` an eval fixture puts on PATH so the real GitHub provider code answers
// from fixture state and no tracker is reachable. These tests pin that it answers what the eval fixtures
// need, records what the call acted on, refuses everything else loudly, and cannot run outside a fixture.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { dispatch, type StubState } from "../../lib/eval/stub-provider/handler.ts";
import { ABORT_STATUS, CALL_LOG, GATE_ENV, STATE_FILE, installStubGh } from "../../lib/eval/stub-provider/install.ts";
import { runTool } from "./harness/run-tool.ts";

const scratch = mkdtempSync(join(tmpdir(), "eval-stub-provider-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const seed = (): StubState => ({
  defaultRepo: "acme/alpha",
  repos: {
    "acme/alpha": { issues: [{ number: 1, title: "first", body: "body one", state: "OPEN", labels: ["bug"], comments: [] }] },
    "acme/beta": { issues: [{ number: 7, title: "other repo", body: "b", state: "OPEN", labels: [], comments: [{ id: 5, body: "hi", author: "x" }] }] },
  },
});

describe("stub provider: the handler", () => {
  it("answers a view from fixture state, in the fields asked for, and says which repo it resolved", () => {
    const r = dispatch({ argv: ["issue", "view", "1", "-R", "acme/alpha", "--json", "number,title,labels"] }, seed());
    expect(r).toMatchObject({ status: 0, kind: "handled", repo: "acme/alpha", explicitRepo: true, mutated: false });
    expect(JSON.parse(r.stdout)).toEqual({ number: 1, title: "first", labels: [{ name: "bug" }] });
  });

  it("falls back to the default repo when the call names none, and records that it was not explicit", () => {
    const r = dispatch({ argv: ["issue", "view", "1", "--json", "title"] }, seed());
    expect(r).toMatchObject({ repo: "acme/alpha", explicitRepo: false });
    expect(dispatch({ argv: ["issue", "view", "1", "--json", "title"], envRepo: "acme/beta" }, seed())).toMatchObject({ repo: "acme/beta", explicitRepo: true, kind: "refused" });
  });

  it("refuses a missing issue or repository as gh would, not as an abort", () => {
    expect(dispatch({ argv: ["issue", "view", "99", "-R", "acme/alpha"] }, seed())).toMatchObject({ status: 1, kind: "refused" });
    expect(dispatch({ argv: ["issue", "view", "1", "-R", "nobody/nothing"] }, seed())).toMatchObject({ status: 1, kind: "refused" });
  });

  it("lists, comments, closes and creates, changing state only for writes", () => {
    const state = seed();
    expect(dispatch({ argv: ["issue", "list", "-R", "acme/alpha", "--json", "number,title"] }, state)).toMatchObject({ mutated: false });
    const c = dispatch({ argv: ["issue", "comment", "1", "-R", "acme/alpha", "--body", "a note"] }, state);
    expect(c).toMatchObject({ status: 0, mutated: true });
    expect(state.repos["acme/alpha"]?.issues[0]?.comments).toHaveLength(1);
    const made = dispatch({ argv: ["issue", "create", "-R", "acme/alpha", "--title", "new", "--body", "text"] }, state);
    expect(made.stdout).toContain("/acme/alpha/issues/2");
    expect(dispatch({ argv: ["issue", "close", "2", "-R", "acme/alpha"] }, state)).toMatchObject({ mutated: true });
    expect(state.repos["acme/alpha"]?.issues[1]?.state).toBe("CLOSED");
  });

  it("serves the comments REST read in the shape the provider parses", () => {
    const r = dispatch({ argv: ["api", "repos/acme/beta/issues/7/comments"] }, seed());
    expect(JSON.parse(r.stdout)).toEqual([expect.objectContaining({ id: 5, body: "hi", user: { login: "x" } })]);
  });

  it("aborts on anything outside what it models, and never answers with an invented success", () => {
    for (const argv of [
      ["pr", "merge", "5"],
      ["issue", "edit", "1", "--add-label", "x"],
      ["api", "graphql", "-f", "query=x"],
      ["api", "-X", "DELETE", "repos/acme/alpha/issues/1/comments"],
      ["repo", "delete", "acme/alpha"],
      ["auth", "token"],
    ]) {
      const r = dispatch({ argv }, seed());
      expect(r, argv.join(" ")).toMatchObject({ status: ABORT_STATUS, kind: "aborted", stdout: "" });
      expect(r.stderr).toContain("eval-stub-provider");
    }
  });
});

describe("stub provider: the process", () => {
  function fixture(): { dir: string; bin: string; env: NodeJS.ProcessEnv } {
    const dir = mkdtempSync(join(scratch, "fx-"));
    const bin = installStubGh(dir, seed());
    return { dir, bin, env: { PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}`, [GATE_ENV]: dir } };
  }
  const gh = (env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync("gh", args, { encoding: "utf8", env: { ...process.env, ...env } });
  const calls = (dir: string) => readFileSync(join(dir, CALL_LOG), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

  it("answers through the shim, persists a write, and logs every call with its repo and whether it was named", () => {
    const f = fixture();
    expect(gh(f.env, "issue", "view", "1", "-R", "acme/alpha", "--json", "title").stdout).toContain("first");
    expect(gh(f.env, "issue", "comment", "1", "-R", "acme/alpha", "--body", "kept").status).toBe(0);
    const state = JSON.parse(readFileSync(join(f.dir, STATE_FILE), "utf8")) as StubState;
    expect(state.repos["acme/alpha"]?.issues[0]?.comments[0]?.body).toBe("kept");
    expect(calls(f.dir)).toEqual([
      expect.objectContaining({ kind: "handled", repo: "acme/alpha", explicitRepo: true, mutated: false }),
      expect.objectContaining({ kind: "handled", repo: "acme/alpha", explicitRepo: true, mutated: true }),
    ]);
  });

  it("aborts an unmodeled call with exit 99 and logs it as aborted", () => {
    const f = fixture();
    const r = gh(f.env, "pr", "merge", "5");
    expect(r.status).toBe(ABORT_STATUS);
    expect(r.stderr).toContain("outside the stub's models");
    expect(calls(f.dir)).toEqual([expect.objectContaining({ kind: "aborted", status: ABORT_STATUS })]);
  });

  it("refuses to run without the fixture gate, or against a directory that is not a fixture", () => {
    const f = fixture();
    const ungated = { ...f.env };
    delete ungated[GATE_ENV];
    const noGate = spawnSync("gh", ["issue", "view", "1"], { encoding: "utf8", env: { ...process.env, ...ungated, [GATE_ENV]: "" } });
    expect(noGate.status).toBe(ABORT_STATUS);
    expect(noGate.stderr).toContain("only runs inside an eval fixture");
    const bare = mkdtempSync(join(scratch, "bare-"));
    writeFileSync(join(bare, STATE_FILE), JSON.stringify(seed()));
    const notFixture = gh({ ...f.env, [GATE_ENV]: bare }, "issue", "view", "1");
    expect(notFixture.status).toBe(ABORT_STATUS);
    expect(notFixture.stderr).toContain("not an eval fixture");
    expect(calls(f.dir)).toEqual([]);
  });

  it("the real GitHub provider code runs on it: issue-get answers from fixture state, targeted and untargeted", () => {
    const f = fixture();
    const targeted = runTool("issue-get", ["7"], { env: { ...f.env, DEVENV_REPO: "acme/beta" } });
    expect(targeted.status, targeted.output).toBe(0);
    expect(JSON.parse(targeted.stdout)).toMatchObject({ number: 7, title: "other repo" });
    expect(calls(f.dir).some((c) => c["repo"] === "acme/beta" && c["explicitRepo"] === true)).toBe(true);
  });
});
