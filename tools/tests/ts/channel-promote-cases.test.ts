// Promotion outcomes for whole channel histories: what goes ahead, what stops,
// and what each channel holds afterwards. Every case runs the tool against a
// throwaway origin.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createChannelFixture, type ChannelFixture } from "./harness/channel-promote-fixtures.ts";
import { chooseCommits, pickCandidates } from "../../lib/domain/channel-replay.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "ts", "devenv-channel-promote.ts");

const CANARY = "channels/canary";
const BETA = "channels/beta";
const MASTER = "master";

let TMP = "";
let fx: ChannelFixture;
let commits = 0;

beforeEach(() => {
  TMP = mkdtempSync(join(tmpdir(), "chancase-"));
  fx = createChannelFixture(join(TMP, "fx"));
  vi.stubEnv("HOME", join(TMP, "fx", "home"));
  for (const who of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${who}_NAME`, "t");
    vi.stubEnv(`GIT_${who}_EMAIL`, "t@example.test");
  }
  // master, beta and canary at one commit of a ten-line file.
  fx.commit("t.txt", text(), "feat: ten lines");
  git(["push", "-q", "origin", MASTER]);
  git(["push", "-q", "origin", `${MASTER}:${BETA}`, `${MASTER}:${CANARY}`]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(TMP, { recursive: true, force: true });
});

function text(edits: Record<number, string> = {}): string {
  return Array.from({ length: 10 }, (_, i) => `${edits[i + 1] ?? `l${i + 1}`}\n`).join("");
}

/** Run git in the clone, failing loudly; every commit gets its own second so
 * that two copies of a change never share a sha. */
function git(args: string[]): string {
  const date = `2026-02-01T00:${String(Math.floor(commits / 60)).padStart(2, "0")}:${String(commits++ % 60).padStart(2, "0")}Z`;
  const r = fx.git(args, fx.clone, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.out}`);
  return r.out.trim();
}

/** Do something on a channel of the origin and push the result. */
function on(branch: string, work: () => void): string {
  git(["fetch", "-q", "origin"]);
  git(["checkout", "-q", "-B", branch, `origin/${branch}`]);
  work();
  const sha = git(["rev-parse", "HEAD"]);
  git(["push", "-q", "-f", "origin", branch]);
  git(["checkout", "-q", "--detach"]);
  return sha;
}

function write(files: Record<string, string>, message: string): void {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(fx.clone, name), content);
    git(["add", name]);
  }
  git(["commit", "-q", "-m", message]);
}

const change = (branch: string, message: string, files: Record<string, string>): string =>
  on(branch, () => write(files, message));
const pick = (branch: string, sha: string, ...flags: string[]): string =>
  on(branch, () => void git(["cherry-pick", ...flags, sha]));
const revert = (branch: string, sha: string): string => on(branch, () => void git(["revert", "--no-edit", sha]));

const tool = (args: string[]): { status: number; out: string } => {
  const r = spawnSync("node", [SCRIPT, ...args], { cwd: fx.clone, encoding: "utf8", env: process.env });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
};

/** Promote and expect it to go ahead. */
function promote(source: string, destination: string): string {
  const r = tool([source, destination, "--push"]);
  expect(r.status, r.out).toBe(0);
  return r.out;
}

/** Expect a stop that changes no ref of the origin. */
function stops(source: string, destination: string): string {
  const refs = (): string => fx.git(["for-each-ref"], fx.origin).out;
  const before = refs();
  const r = tool([source, destination, "--push"]);
  expect(r.status, r.out).toBe(4);
  expect(refs()).toBe(before);
  return r.out;
}

const file = (branch: string, name = "t.txt"): string => {
  const r = fx.git(["show", `${branch}:${name}`], fx.origin);
  return r.status === 0 ? r.out : "(absent)";
};
const history = (branch: string): string[] =>
  fx.git(["log", "--reverse", "--format=%s", branch], fx.origin).out.trim().split("\n").slice(2);
const holds = (branch: string, ref: string): boolean => fx.git(["merge-base", "--is-ancestor", ref, branch], fx.origin).status === 0;
const id = (name: string): string => `Change-Id: ${name.padEnd(12, "0")}`;

describe("promotions that go ahead", () => {
  it("releases after a hotfix alone was picked to master, keeping its tag", () => {
    change(BETA, "feat: beta work", { "b.txt": "b\n" });
    git(["push", "-q", "-f", "origin", `origin/${BETA}:refs/heads/${CANARY}`]);
    change(CANARY, "feat: canary work", { "w.txt": "w\n" });
    const hotfix = change(CANARY, "fix: hotfix", { "t.txt": text({ 2: "hot" }) });
    pick(MASTER, hotfix, "-x");
    on(MASTER, () => void git(["tag", "v1.0.1"]));
    git(["push", "-q", "origin", "v1.0.1"]);
    promote("beta", "master");
    promote("canary", "beta");
    expect(history(MASTER)).toEqual(["fix: hotfix", "feat: beta work"]);
    expect(history(BETA)).toEqual(["fix: hotfix", "feat: beta work", "feat: canary work"]);
    expect(holds(MASTER, "v1.0.1") && holds(BETA, "v1.0.1")).toBe(true);
    expect(file(BETA)).toBe(text({ 2: "hot" }));
  });

  it("drops a copy of one commit that sits on both channels under different shas", () => {
    const shared = change(CANARY, `fix: shared\n\n${id("Shared")}`, { "t.txt": text({ 2: "TWO" }) });
    pick(BETA, shared);
    change(CANARY, "feat: more", { "w.txt": "w\n" });
    promote("canary", "beta");
    expect(history(BETA)).toEqual(["fix: shared", "feat: more"]);
  });

  it("follows a release over a hotfix when the source edited a released line again", () => {
    change(CANARY, `feat: two\n\n${id("Two")}`, { "t.txt": text({ 2: "TWO" }) });
    promote("canary", "beta");
    change(CANARY, `feat: two again\n\n${id("Again")}`, { "t.txt": text({ 2: "TWO!" }) });
    change(MASTER, "fix: hotfix", { "t.txt": text({ 10: "hot" }) });
    promote("beta", "master");
    promote("canary", "beta");
    expect(file(BETA)).toBe(text({ 2: "TWO!", 10: "hot" }));
    expect(history(BETA)).toEqual(["fix: hotfix", "feat: two", "feat: two again"]);
  });

  it("follows a release when the source renamed a released file", () => {
    change(CANARY, `feat: two\n\n${id("Two")}`, { "t.txt": text({ 2: "TWO" }) });
    promote("canary", "beta");
    on(CANARY, () => {
      git(["mv", "t.txt", "g.txt"]);
      write({ "g.txt": text({ 2: "TWO!" }) }, "refactor: rename");
    });
    change(MASTER, "fix: hotfix", { "h.txt": "hot\n" });
    promote("beta", "master");
    promote("canary", "beta");
    expect(file(BETA, "g.txt")).toBe(text({ 2: "TWO!" }));
    expect(file(BETA)).toBe("(absent)");
  });

  it("drops released commits that edit one line in turn, after a hotfix changed their context", () => {
    change(CANARY, `feat: two\n\n${id("Two")}`, { "t.txt": text({ 2: "TWO" }) });
    change(CANARY, `feat: two!\n\n${id("Bang")}`, { "t.txt": text({ 2: "TWO!" }) });
    promote("canary", "beta");
    change(CANARY, "feat: own", { "w.txt": "w\n" });
    change(MASTER, "fix: hotfix", { "t.txt": text({ 4: "hot" }) });
    promote("beta", "master");
    promote("canary", "beta");
    expect(history(BETA)).toEqual(["fix: hotfix", "feat: two", "feat: two!", "feat: own"]);
    expect(file(BETA)).toBe(text({ 2: "TWO!", 4: "hot" }));
  });

  it("keeps a change the source applied, reverted and applied again", () => {
    const a = change(CANARY, "feat: a", { "t.txt": text({ 2: "A" }) });
    pick(BETA, a);
    revert(CANARY, a);
    change(CANARY, "feat: a again", { "t.txt": text({ 2: "A" }) });
    promote("canary", "beta");
    expect(file(BETA)).toBe(text({ 2: "A" }));
    expect(history(BETA)).toHaveLength(3);
  });

  it("carries a revert the destination made of a picked commit back to the source", () => {
    const a = change(CANARY, "feat: a", { "t.txt": text({ 2: "A" }) });
    revert(BETA, pick(BETA, a));
    expect(promote("canary", "beta")).toMatch(/canary receives:\s+\S+ Revert "feat: a"/);
    expect(file(BETA)).toBe(text());
    expect(file(CANARY)).toBe(text());
    expect(history(BETA)).toEqual(["feat: a", 'Revert "feat: a"']);
    expect(history(CANARY)).toEqual(history(BETA));
  });

  it("carries one reverted pick back while the source edited another picked file", () => {
    const y = change(CANARY, "fix: y", { "y.txt": "y\n" });
    const x = change(CANARY, "feat: x", { "x.txt": "x\n" });
    const pickedY = pick(BETA, y, "-x");
    pick(BETA, x, "-x");
    revert(BETA, pickedY);
    change(CANARY, "feat: x again", { "x.txt": "x2\n" });
    expect(promote("canary", "beta")).toMatch(/canary receives:\s+\S+ Revert "fix: y"/);
    expect(file(BETA, "x.txt")).toBe("x2\n");
    expect(file(BETA, "y.txt")).toBe("(absent)");
    expect(file(CANARY, "y.txt")).toBe("(absent)");
    expect(history(BETA)).toEqual(["fix: y", "feat: x", 'Revert "fix: y"', "feat: x again"]);
    expect(history(CANARY)).toEqual(history(BETA));
  });

  it("keeps the destination's later rename and rewrite of a picked line", () => {
    const x = change(CANARY, "feat: two", { "t.txt": text({ 2: "TWO" }) });
    change(CANARY, "feat: last", { "t.txt": text({ 2: "TWO", 10: "TEN" }) });
    pick(BETA, x);
    on(BETA, () => {
      git(["mv", "t.txt", "g.txt"]);
      write({ "g.txt": text({ 3: "three" }) }, "refactor: rename and undo");
    });
    promote("canary", "beta");
    expect(file(BETA, "g.txt")).toBe(text({ 3: "three", 10: "TEN" }));
    expect(history(BETA)).toEqual(["feat: two", "refactor: rename and undo", "feat: last"]);
    expect(history(CANARY)).toEqual(history(BETA));
  });

  it("promotes the source's revert of an already promoted commit", () => {
    change(CANARY, `feat: a\n\n${id("A")}`, { "t.txt": text({ 2: "A" }) });
    change(BETA, "fix: beta only", { "b.txt": "b\n" });
    promote("canary", "beta");
    on(CANARY, () => void git(["revert", "--no-edit", "HEAD"]));
    change(BETA, "fix: beta again", { "b2.txt": "b\n" });
    promote("canary", "beta");
    expect(file(BETA)).toBe(text());
    expect(history(BETA)).toEqual(["fix: beta only", "feat: a", "fix: beta again", 'Revert "feat: a"']);
    expect(history(CANARY)).toEqual(history(BETA));
  });

  it.each(["-x", "no -x"])("follows a pick that was reverted and picked again (%s)", (how) => {
    const a = change(CANARY, how === "-x" ? "feat: a" : `feat: a\n\n${id("Again")}`, { "a.txt": "a\n" });
    change(CANARY, "feat: w", { "w.txt": "w\n" });
    const flags = how === "-x" ? ["-x"] : [];
    revert(BETA, pick(BETA, a, ...flags));
    pick(BETA, a, ...flags);
    promote("canary", "beta");
    expect(file(BETA, "a.txt")).toBe("a\n");
    expect(file(CANARY, "a.txt")).toBe("a\n");
  });

  it("drops a change and its revert that were both picked", () => {
    const a = change(CANARY, `feat: a\n\n${id("Both")}`, { "z.txt": "a\n" });
    const back = revert(CANARY, a);
    change(CANARY, "feat: w", { "w.txt": "w\n" });
    pick(MASTER, a);
    pick(MASTER, back);
    promote("canary", "master");
    expect(history(MASTER)).toEqual(["feat: a", 'Revert "feat: a"', "feat: w"]);
    expect(file(MASTER, "z.txt")).toBe("(absent)");
  });

  it("does not release a copy it could not recognise as an empty commit", () => {
    const two = change(CANARY, "fix: two", { "t.txt": text({ 2: "TWO" }) });
    change(MASTER, "fix: five", { "t.txt": text({ 5: "five" }) });
    pick(MASTER, two);
    expect(promote("canary", "master")).toContain("[adds nothing]");
    expect(history(MASTER)).toEqual(["fix: five", "fix: two"]);
  });

  it("goes through three rounds with a hotfix on master before each release", () => {
    for (const round of [1, 2, 3]) {
      change(CANARY, `feat: round ${round}\n\n${id(`Round${round}`)}`, { [`r${round}.txt`]: "r\n" });
      promote("canary", "beta");
      change(MASTER, `fix: hotfix ${round}`, { [`h${round}.txt`]: "h\n" });
      promote("beta", "master");
    }
    promote("canary", "beta");
    const all = [1, 2, 3].flatMap((n) => [`feat: round ${n}`, `fix: hotfix ${n}`]).sort();
    expect([...history(MASTER)].sort()).toEqual(all);
    expect([...history(BETA)].sort()).toEqual(all);
  });
});

describe("promotions that stop", () => {
  it("when the source's history would undo a line only the destination added elsewhere", () => {
    change(MASTER, "feat: both", { "t.txt": text({ 2: "X", 8: "Y" }) });
    change(CANARY, "s1", { "t.txt": text({ 2: "X" }) });
    change(CANARY, "s2", { "t.txt": text({ 2: "Z" }) });
    change(CANARY, "s3", { "t.txt": text({ 2: "Z", 8: "Y" }) });
    on(CANARY, () => void git(["revert", "--no-edit", "HEAD"]));
    stops("canary", "master");
  });

  it("when the source adds what the destination has and then reverts it", () => {
    change(MASTER, "feat: added", { "t.txt": `ADDED\n${text()}`, "y.txt": "y\n" });
    change(CANARY, "feat: added alone", { "t.txt": `ADDED\n${text()}` });
    on(CANARY, () => void git(["revert", "--no-edit", "HEAD"]));
    stops("canary", "master");
  });

  it.each([
    ["changed", { 2: "TWO amended", 5: "five" }],
    ["removed from", { 2: "TWO" }],
    ["re-indented in", { 2: "TWO", 5: "  five" }],
  ])("when a picked commit was since %s by an amend", (_what, amended) => {
    const original = change(CANARY, `feat: a\n\n${id("A")}`, { "t.txt": text({ 2: "TWO", 5: "five" }) });
    pick(BETA, original);
    on(CANARY, () => {
      writeFileSync(join(fx.clone, "t.txt"), text(amended));
      git(["commit", "-q", "-a", "--amend", "--no-edit"]);
    });
    const out = stops("canary", "beta");
    expect(out).toContain("gives different files: t.txt");
    expect(out).toContain("paired, but not the same patch:");
    expect(out).toContain("+++ b/t.txt");
  });

  it.each(["citation", "Change-Id", "citation and Change-Id"])("when a pick was resolved by hand, paired by %s", (how) => {
    const trailer = how.includes("Change-Id") ? `\n\n${id("Hand")}` : "";
    const original = change(CANARY, `feat: a${trailer}`, { "t.txt": text({ 2: "TWO" }) });
    const cited = how.includes("citation") ? `${trailer === "" ? "\n\n" : "\n"}(cherry picked from commit ${original})` : "";
    change(BETA, `feat: a${trailer}${cited}`, { "t.txt": text({ 2: "resolved" }) });
    const out = stops("canary", "beta");
    expect(out).toContain("gives different files: t.txt");
    expect(out).toContain("paired, but not the same patch:");
    expect(out).toContain("+++ b/t.txt");
  });

  it("when the destination made and reverted a hotfix on lines the source edited", () => {
    revert(MASTER, change(MASTER, "fix: hotfix", { "t.txt": text({ 2: "hot" }) }));
    change(CANARY, "feat: two", { "t.txt": text({ 2: "TWO" }) });
    const out = stops("canary", "master");
    expect(out).toContain("only master has onto canary conflicts at");
    expect(out).toContain("fix: hotfix");
  });

  it.each(["copy of the reverted commit", "commit of its own"])("when the source applies again, as a %s, what the destination reverted", (how) => {
    const fix = change(MASTER, `fix: flag\n\n${id("Flag")}`, { flag: "on\n" });
    revert(MASTER, fix);
    if (how === "commit of its own") change(CANARY, "feat: flag again", { flag: "on\n" });
    else pick(CANARY, fix, "-x");
    const out = stops("canary", "master");
    expect(out).toContain(how === "commit of its own" ? "gives different files: flag" : "would share a Change-Id");
    expect(file(CANARY, "flag")).toBe("on\n");
  });

  it("when the source reverted a change the destination made afterwards", () => {
    const tried = change(CANARY, "feat: try flag", { flag: "on\n" });
    revert(CANARY, tried);
    change(MASTER, "fix: flag", { flag: "on\n" });
    expect(stops("canary", "master")).toContain("gives different files: flag");
    expect(file(MASTER, "flag")).toBe("on\n");
  });

  it("when a revert predates the copy an earlier reconcile replayed", () => {
    const x = change(CANARY, `feat: x\n\n${id("Replayed")}`, { "x.txt": "x\n" });
    promote("canary", "beta");
    revert(CANARY, x);
    change(MASTER, "fix: hotfix", { "h.txt": "h\n" });
    promote("beta", "master");
    expect(stops("canary", "beta")).toContain("would share a Change-Id");
  });

  it.each(["patch", "citation", "Change-Id"])("when a reconcile has replayed the revert since the change was put back, matched by %s", (how) => {
    const trailer = how === "Change-Id" ? `\n\n${id("Back")}` : "";
    const tried = change(CANARY, `feat: flag${trailer}`, { flag: "on\n" });
    revert(CANARY, tried);
    if (how === "citation") pick(MASTER, tried, "-x");
    else change(MASTER, `fix: flag${trailer}`, { flag: "on\n" });
    change(BETA, "fix: other", { "o.txt": "o\n" });
    // The replay commits at the present time, later than the copy on master.
    promote("canary", "beta");
    stops("beta", "master");
    expect(file(MASTER, "flag")).toBe("on\n");
  });

  it("when one source commit reverted two, one of which the destination has", () => {
    const a = change(CANARY, "feat: a", { a2: "a\n" });
    const b = change(CANARY, "feat: b", { b: "b\n" });
    on(CANARY, () => {
      git(["rm", "-q", "a2", "b"]);
      git(["commit", "-q", "-m", "revert: a and b", "-m", `This reverts commit ${a}.`, "-m", `This reverts commit ${b}.`]);
    });
    change(MASTER, "fix: b is needed", { b: "b\n" });
    stops("canary", "master");
    expect(file(MASTER, "b")).toBe("b\n");
  });

  it("when the revert names one of two commits with the same edit", () => {
    const block = (debug: string): string => `svc:\n  a: 1\n  b: 2\n  debug: ${debug}\n  c: 3\n  d: 4\n  e: 5\n`;
    const cfg = (first: string, second: string): Record<string, string> => ({ cfg: block(first) + block(second) });
    change(MASTER, "chore: cfg", cfg("off", "off"));
    git(["push", "-q", "-f", "origin", `origin/${MASTER}:refs/heads/${BETA}`, `origin/${MASTER}:refs/heads/${CANARY}`]);
    const first = change(CANARY, "feat: debug first", cfg("on", "off"));
    change(CANARY, "feat: debug second", cfg("on", "on"));
    revert(CANARY, first);
    change(MASTER, "fix: debug first", cfg("on", "off"));
    stops("canary", "master");
    expect(file(MASTER, "cfg")).toBe(cfg("on", "off")["cfg"]);
  });

  it("when two source commits share a Change-Id", () => {
    change(CANARY, `feat: one\n\n${id("Twice")}`, { "w.txt": "w\n" });
    change(CANARY, `feat: two\n\n${id("Twice")}`, { "v.txt": "v\n" });
    change(BETA, "fix: other", { "o.txt": "o\n" });
    const out = stops("canary", "beta");
    expect(out).toContain("feat: one");
    expect(out).toContain("feat: two");
    expect(out.match(/would share a Change-Id/g)).toHaveLength(1);
  });

  it("when a source commit has the Change-Id of a commit that stays", () => {
    change(MASTER, `feat: old\n\n${id("Old")}`, { "old.txt": "old\n" });
    git(["push", "-q", "-f", "origin", `origin/${MASTER}:refs/heads/${BETA}`, `origin/${MASTER}:refs/heads/${CANARY}`]);
    change(CANARY, `feat: new\n\n${id("Old")}`, { "new.txt": "new\n" });
    change(BETA, "fix: other", { "o.txt": "o\n" });
    expect(stops("canary", "beta")).toContain("feat: old");
  });

  it("when a plain fast-forward would repeat a Change-Id, but not for one already there", () => {
    change(MASTER, `feat: one\n\n${id("Dup")}`, { "one.txt": "1\n" });
    change(MASTER, `feat: two\n\n${id("Dup")}`, { "two.txt": "2\n" });
    git(["push", "-q", "-f", "origin", `origin/${MASTER}:refs/heads/${BETA}`, `origin/${MASTER}:refs/heads/${CANARY}`]);
    change(CANARY, `feat: three\n\n${id("Fresh")}`, { "three.txt": "3\n" });
    promote("canary", "beta");
    change(CANARY, `feat: four\n\n${id("Dup")}`, { "four.txt": "4\n" });
    expect(stops("canary", "beta")).toContain("share a Change-Id");
  });

  it("when two new commits of a plain fast-forward share a Change-Id", () => {
    change(CANARY, `feat: one\n\n${id("Pair")}`, { "one.txt": "1\n" });
    change(CANARY, `feat: two\n\n${id("Pair")}`, { "two.txt": "2\n" });
    const out = stops("canary", "beta");
    expect(out).toContain("feat: one");
    expect(out).toContain("feat: two");
  });

  it.each([
    ["source", CANARY],
    ["destination", BETA],
  ])("when the %s has a merge commit of its own", (_side, branch) => {
    change(CANARY, "feat: canary", { "c.txt": "c\n" });
    change(BETA, "fix: beta", { "b.txt": "b\n" });
    on(branch, () => {
      git(["checkout", "-q", "-b", "side", "HEAD"]);
      write({ "s.txt": "s\n" }, "feat: side");
      git(["checkout", "-q", branch]);
      git(["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    });
    expect(stops("canary", "beta")).toContain("merge commit");
  });
});

describe("--select's checklist", () => {
  it("offers what the destination lacks, in history order, and returns the choice", async () => {
    const a = change(CANARY, "feat: a", { a: "a\n" });
    const b = change(CANARY, `feat: b\n\n${id("Twice")}`, { b: "b\n" });
    const c = change(CANARY, `feat: c\n\n${id("Twice")}`, { c: "c\n" });
    pick(BETA, a);
    git(["fetch", "-q", "origin"]);
    const candidates = pickCandidates(fx.clone, `origin/${CANARY}`, `origin/${BETA}`);
    expect(candidates.map((x) => x.sha)).toEqual([b, c]);
    const offered: string[] = [];
    const chosen = await chooseCommits(candidates, "which?", async (prompt) => {
      offered.push(...prompt.options.map((o) => o.label));
      return prompt.options.slice(1).map((o) => o.value);
    });
    expect(offered).toEqual([`${b.slice(0, 12)} feat: b`, `${c.slice(0, 12)} feat: c`]);
    expect(chosen).toEqual([c]);
  });

  it("takes nothing when cancelled", async () => {
    await expect(chooseCommits([{ sha: "a".repeat(40), subject: "s" }], "which?", async (p) => p.fallback)).resolves.toEqual([]);
  });
});

describe("--pick", () => {
  const picking = (source: string, destination: string, values: string, ...more: string[]) =>
    tool([source, destination, "--pick", values, ...more]);
  const refs = (): string => fx.git(["for-each-ref"], fx.origin).out;
  const message = (ref: string): string => fx.git(["log", "-1", "--format=%B", ref], fx.origin).out;

  it("copies the named commits in history order, with the source untouched", () => {
    const a = change(CANARY, `feat: a\n\n${id("PickA")}`, { a: "a\n" });
    change(CANARY, "feat: left", { left: "l\n" });
    const c = change(CANARY, "feat: c", { c: "c\n" });
    const canary = fx.originTip(CANARY);
    const r = picking("canary", "master", `${c},${a}`, "--push");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("publishes a release");
    expect(history(MASTER)).toEqual(["feat: a", "feat: c"]);
    expect(message(`${MASTER}~1`)).toContain(`${id("PickA")}\n(cherry picked from commit ${a})`);
    expect(file(MASTER, "left")).toBe("(absent)");
    expect(fx.originTip(CANARY)).toBe(canary);
  });

  it("changes nothing without --push and prints the command that would", () => {
    const a = change(CANARY, "feat: a", { a: "a\n" });
    const before = refs();
    const r = picking("canary", "beta", a);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`canary beta --pick ${a.slice(0, 12)} --push`);
    expect(refs()).toBe(before);
  });

  it("takes from a range what the destination lacks, and a full promotion then drops the originals", () => {
    const a = change(CANARY, "feat: a", { a: "a\n" });
    const b = change(CANARY, "feat: b", { b: "b\n" });
    change(CANARY, "feat: c", { c: "c\n" });
    expect(picking("canary", "beta", a, "--push").status).toBe(0);
    const r = picking("canary", "beta", `${a}~1..${b}`, "--push");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("[cited]");
    expect(history(BETA)).toEqual(["feat: a", "feat: b"]);
    const out = promote("canary", "beta");
    expect(out.match(/\[cited\]/g)).toHaveLength(2);
    expect(history(BETA)).toEqual(["feat: a", "feat: b", "feat: c"]);
  });

  it.each(["Change-Id", "patch"])("keeps a hotfix picked to master once through both later promotions, matched by %s", (how) => {
    const trailer = how === "Change-Id" ? `\n\n${id("Hot")}` : "";
    change(CANARY, "feat: before", { before: "b\n" });
    const hot = change(CANARY, `fix: hot${trailer}`, { hot: "h\n" });
    expect(picking("canary", "master", hot, "--push").status).toBe(0);
    change(BETA, "fix: beta only", { o: "o\n" });
    promote("canary", "beta");
    promote("beta", "master");
    expect(history(MASTER).filter((m) => m === "fix: hot")).toHaveLength(1);
    expect(history(MASTER).sort()).toEqual(["feat: before", "fix: beta only", "fix: hot"]);
  });

  it("refuses a commit the destination already has a copy of", () => {
    const a = change(CANARY, "feat: a", { a: "a\n" });
    pick(BETA, a);
    const r = picking("canary", "beta", a, "--push");
    expect(r.status, r.out).toBe(2);
    expect(r.out).toContain("is already on beta");
  });

  it("stops at a commit that does not apply, changing nothing", () => {
    change(CANARY, "feat: two", { "t.txt": text({ 2: "TWO" }) });
    const later = change(CANARY, "feat: two again", { "t.txt": text({ 2: "AGAIN" }) });
    const before = refs();
    const r = picking("canary", "beta", later, "--push");
    expect(r.status, r.out).toBe(4);
    expect(r.out).toContain("feat: two again does not apply to beta");
    expect(refs()).toBe(before);
  });

  it("refuses two picks that share a Change-Id, but takes one of them", () => {
    const one = change(CANARY, `feat: one\n\n${id("Twice")}`, { one: "1\n" });
    const two = change(CANARY, `feat: two\n\n${id("Twice")}`, { two: "2\n" });
    const r = picking("canary", "beta", `${one},${two}`, "--push");
    expect(r.status, r.out).toBe(4);
    expect(r.out).toContain("share a Change-Id");
    expect(picking("canary", "beta", two, "--push").status).toBe(0);
    expect(history(BETA)).toEqual(["feat: two"]);
  });

  it("refuses a merge commit", () => {
    on(CANARY, () => {
      git(["checkout", "-q", "-b", "side"]);
      write({ side: "s\n" }, "feat: side");
      git(["checkout", "-q", CANARY]);
      git(["merge", "-q", "--no-ff", "side", "-m", "merge side"]);
      git(["branch", "-q", "-D", "side"]);
    });
    const r = picking("canary", "beta", fx.originTip(CANARY), "--push");
    expect(r.status, r.out).toBe(4);
    expect(r.out).toContain("merge commit");
  });
});
