// guard scope: which repository a git command acts on, and whether that is the workspace's.
// The resolver is a pure function with the file system passed in, so most of this file is
// tables: a command shape in, the directories it acts on out, and a verdict for each. A few
// tests at the end drive the same shapes through the real engine, parser and tier rule.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");

interface Invocation {
  program: string;
  args: string[];
  cwd: { path?: string; unresolvable?: boolean } | null;
  env: Record<string, string>;
}
interface ScopePolicy {
  workspaceRoot: string;
  outsideWorkspace: string;
  unresolvableTarget: string;
  insideSubpaths: string[];
}
interface Workspace {
  root: string;
  realRoot: string;
}
const scope = require(join(GUARD_DIR, "scope.cjs")) as {
  gitTargets: (inv: Invocation, startDir?: string) => { paths: string[]; unresolvable: boolean };
  classify: (
    inv: Invocation,
    ctx: { workspace: Workspace | null; startDir?: string | undefined; policy: ScopePolicy; realpath: (p: string) => string },
  ) => { inside: boolean; why: string };
  isInside: (p: string, root: string, realRoot: string, subs: string[], realpath: (p: string) => string) => boolean;
  realPathOf: (p: string, realpath: (p: string) => string) => string;
  deriveWorkspaceRoot: (guardDir: string, realpath: (p: string) => string) => Workspace | null;
};
const engine = require(join(GUARD_DIR, "engine.cjs")) as {
  run: (input: string, options?: Record<string, unknown>) => { exitCode: number; stdout: string; stderr: string };
};
const { loadPolicy } = require(join(GUARD_DIR, "policy-schema.cjs")) as { loadPolicy: () => { scope: ScopePolicy } & Record<string, unknown> };
const { parseCommand } = require(join(GUARD_DIR, "parse.cjs")) as {
  parseCommand: (text: string) => { invocations: Invocation[] };
};

const inv = (args: string[], extra: Partial<Invocation> = {}): Invocation => ({ program: "git", args, cwd: null, env: {}, ...extra });

// A small file system for the resolver: the directories that exist, and the links among them.
function fakeFs(dirs: string[], links: Record<string, string> = {}): (p: string) => string {
  const exists = new Set(dirs);
  return (p: string): string => {
    let current = p;
    for (let hops = 0; hops < 20; hops++) {
      const link = Object.keys(links).find((l) => current === l || current.startsWith(`${l}/`));
      if (link === undefined) break;
      current = (links[link] as string) + current.slice(link.length);
    }
    if (!exists.has(current)) {
      const err = new Error(`ENOENT: ${p}`) as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    }
    return current;
  };
}

const DIRS = [
  "/",
  "/ws",
  "/ws/repos",
  "/ws/repos/x",
  "/ws/repos/y",
  "/ws/tmp",
  "/ws/tmp/s",
  "/scratch",
  "/scratch/inside-link-target",
  "/tmp",
  "/tmp/a",
  "/data",
  "/data/ext",
  "/home",
  "/home/u",
  "/mnt",
  "/mnt/ws",
  "/mnt/ws/repos",
  "/mnt/ws/repos/x",
];
const LINKS = {
  "/ws/tmp/s": "/scratch/inside-link-target", // a workspace scratch folder that lives elsewhere
  "/home/u/into": "/ws/repos/x", // a link from outside into the workspace
  "/ws/repos/ext": "/data/ext", // a link from the workspace to somewhere else
};
const POLICY: ScopePolicy = { workspaceRoot: "derived", outsideWorkspace: "allow", unresolvableTarget: "inside", insideSubpaths: ["tmp"] };
const WS: Workspace = { root: "/ws", realRoot: "/ws" };
const realpath = fakeFs(DIRS, LINKS);
// `null` is "no starting directory"; omitting the argument is the workspace root.
const where = (i: Invocation, startDir: string | null = "/ws", policy: ScopePolicy = POLICY, workspace: Workspace | null = WS) =>
  scope.classify(i, { workspace, startDir: startDir ?? undefined, policy, realpath });

describe("guard/scope: the directories a git command acts on", () => {
  // `null` is "no starting directory"; omitting the argument is the workspace repository x.
  const targets = (i: Invocation, start: string | null = "/ws/repos/x") => scope.gitTargets(i, start ?? undefined);

  it("is the directory it runs in", () => {
    expect(targets(inv(["push"]))).toEqual({ paths: ["/ws/repos/x"], unresolvable: false });
    expect(targets(inv(["push"]), null).unresolvable).toBe(true);
    expect(targets(inv(["push"]), "relative/dir").unresolvable).toBe(true);
  });

  it("follows cd, which the parser tracks", () => {
    expect(targets(inv(["push"], { cwd: { path: "repos/y" } }), "/ws").paths).toEqual(["/ws/repos/y"]);
    expect(targets(inv(["push"], { cwd: { path: "/tmp/a" } }), "/ws").paths).toEqual(["/tmp/a"]);
    expect(targets(inv(["push"], { cwd: { path: "/tmp/a" } }), null).paths).toEqual(["/tmp/a"]);
    expect(targets(inv(["push"], { cwd: { path: "../y" } }), "/ws/repos/x").paths).toEqual(["/ws/repos/y"]);
    expect(targets(inv(["push"], { cwd: { unresolvable: true } })).unresolvable).toBe(true);
    expect(targets(inv(["push"], { cwd: { path: "relative" } }), null).unresolvable).toBe(true);
  });

  it("follows -C, one after another, and skips other options' values", () => {
    expect(targets(inv(["-C", "repos/y", "push"]), "/ws").paths).toEqual(["/ws/repos/y"]);
    expect(targets(inv(["-C", "/tmp/a", "push"]), "/ws").paths).toEqual(["/tmp/a"]);
    expect(targets(inv(["-C", "repos", "-C", "x", "push"]), "/ws").paths).toEqual(["/ws/repos/x"]);
    expect(targets(inv(["-c", "core.x=1", "-C", "/tmp/a", "push"])).paths).toEqual(["/tmp/a"]);
    expect(targets(inv(["--namespace", "n", "--no-pager", "-C", "/tmp/a", "push"])).paths).toEqual(["/tmp/a"]);
    expect(targets(inv(["-C", "$d", "push"])).unresolvable).toBe(true);
    expect(targets(inv(["-C", "~/x", "push"])).unresolvable).toBe(true);
    expect(targets(inv(["-C"])).unresolvable).toBe(true);
  });

  it("adds --git-dir and --work-tree, in either spelling, and GIT_DIR and GIT_WORK_TREE", () => {
    expect(targets(inv(["--git-dir=/other/.git", "push"]), "/tmp/a").paths).toEqual(["/tmp/a", "/other/.git"]);
    expect(targets(inv(["--git-dir", "/other/.git", "push"]), "/tmp/a").paths).toEqual(["/tmp/a", "/other/.git"]);
    expect(targets(inv(["--work-tree=/w", "push"]), "/tmp/a").paths).toEqual(["/tmp/a", "/w"]);
    expect(targets(inv(["--work-tree", "/w", "push"]), "/tmp/a").paths).toEqual(["/tmp/a", "/w"]);
    // Relative ones are read against the directory git ends up in, after every -C.
    expect(targets(inv(["--git-dir=.git", "-C", "/tmp/a", "push"]), "/ws").paths).toEqual(["/tmp/a", "/tmp/a/.git"]);
    expect(targets(inv(["push"], { env: { GIT_DIR: "/g/.git" } }), "/tmp/a").paths).toEqual(["/tmp/a", "/g/.git"]);
    expect(targets(inv(["push"], { env: { GIT_WORK_TREE: "/w" } }), "/tmp/a").paths).toEqual(["/tmp/a", "/w"]);
    expect(targets(inv(["--git-dir=$G", "push"]), "/tmp/a").unresolvable).toBe(true);
  });

  it("acts, for a clone, on the directory it creates", () => {
    expect(targets(inv(["clone", "u", "/tmp/new"]), "/ws").paths).toEqual(["/tmp/new"]);
    expect(targets(inv(["clone", "u", "new"]), "/tmp/a").paths).toEqual(["/tmp/a/new"]);
    expect(targets(inv(["clone", "u"]), "/tmp/a").paths).toEqual(["/tmp/a"]);
    expect(targets(inv(["clone", "-q", "--depth", "1", "-b", "main", "--branch", "x", "u", "/tmp/new"]), "/ws").paths).toEqual(["/tmp/new"]);
    expect(targets(inv(["clone", "--", "u", "/tmp/new"]), "/ws").paths).toEqual(["/tmp/new"]);
    expect(targets(inv(["-C", "/tmp/a", "clone", "u", "new"]), "/ws").paths).toEqual(["/tmp/a/new"]);
    expect(targets(inv(["clone", "u", "$D"]), "/ws").unresolvable).toBe(true);
  });

  it("acts, for an init, on the directory it creates", () => {
    expect(targets(inv(["init"]), "/tmp/a").paths).toEqual(["/tmp/a"]);
    expect(targets(inv(["init", "-q", "sub"]), "/tmp/a").paths).toEqual(["/tmp/a/sub"]);
    expect(targets(inv(["init", "-b", "main", "/tmp/x"]), "/ws").paths).toEqual(["/tmp/x"]);
    expect(targets(inv(["init", "--template", "t", "-q"]), "/tmp/a").paths).toEqual(["/tmp/a"]);
  });

  it("acts, for `worktree add`, on the repository it runs in, wherever the worktree goes", () => {
    expect(targets(inv(["worktree", "add", "/tmp/wt"]), "/ws/repos/x").paths).toEqual(["/ws/repos/x"]);
    expect(targets(inv(["worktree", "add", "../wt", "-b", "n"]), "/tmp/a").paths).toEqual(["/tmp/a"]);
  });
});

describe("guard/scope: inside or outside the workspace", () => {
  it("is inside for anything under the workspace root, and outside for the rest", () => {
    expect(where(inv(["push"]), "/ws").inside).toBe(true);
    expect(where(inv(["push"]), "/ws/repos/x").inside).toBe(true);
    expect(where(inv(["push"]), "/tmp/a").inside).toBe(false);
    expect(where(inv(["push"]), "/home/u").inside).toBe(false);
  });

  it("does not mistake a sibling with the same prefix for the workspace", () => {
    const fs = fakeFs([...DIRS, "/ws-other", "/ws-other/x", "/wsx"]);
    const w = (p: string) => scope.classify(inv(["push"]), { workspace: WS, startDir: p, policy: POLICY, realpath: fs }).inside;
    expect(w("/ws-other/x")).toBe(false);
    expect(w("/wsx")).toBe(false);
    expect(w("/ws")).toBe(true);
  });

  it("resolves a path that does not exist yet through its nearest existing parent", () => {
    expect(where(inv(["init"]), "/ws/repos/brand-new/deeper").inside).toBe(true);
    expect(where(inv(["init"]), "/tmp/a/new/deeper").inside).toBe(false);
    expect(where(inv(["init"], { cwd: { path: "/nowhere/at/all" } }), "/ws").inside).toBe(false);
  });

  it("follows links: one from outside into the workspace is inside", () => {
    expect(where(inv(["push"]), "/home/u/into").inside).toBe(true);
    expect(where(inv(["push"]), "/home/u/into/sub/not-yet").inside).toBe(true);
    expect(where(inv(["-C", "/home/u/into", "push"]), "/tmp/a").inside).toBe(true);
    expect(where(inv(["init", "/home/u/into/fresh"]), "/tmp/a").inside).toBe(true);
  });

  it("follows links: one from the workspace to somewhere else resolves to where it goes", () => {
    // The decision is made on the real path, so a repository the workspace reaches through a link
    // to elsewhere is not the workspace's own. (tmp is the policy's explicit exception, below.)
    expect(where(inv(["push"]), "/ws/repos/ext").inside).toBe(false);
  });

  it("keeps the policy's inside subpaths inside by name, even when the folder is a link elsewhere", () => {
    expect(realpath("/ws/tmp/s")).toBe("/scratch/inside-link-target");
    expect(where(inv(["push"]), "/ws/tmp/s").inside).toBe(true);
    expect(where(inv(["init"]), "/ws/tmp/not-yet").inside).toBe(true);
    expect(where(inv(["push"]), "/ws/tmp/s", { ...POLICY, insideSubpaths: [] }).inside).toBe(false);
    expect(where(inv(["push"]), "/scratch/inside-link-target").inside).toBe(false);
  });

  it("is inside when ANY directory the command acts on is inside", () => {
    expect(where(inv(["--git-dir=/ws/repos/y/.git", "commit"]), "/tmp/a").inside).toBe(true);
    expect(where(inv(["--work-tree=/ws/repos/y", "commit"]), "/tmp/a").inside).toBe(true);
    expect(where(inv(["--git-dir=/tmp/a/.git", "add", "-A"]), "/ws/repos/x").inside).toBe(true);
    expect(where(inv(["commit"], { env: { GIT_DIR: "/ws/repos/y/.git" } }), "/tmp/a").inside).toBe(true);
    expect(where(inv(["--git-dir=/tmp/a/.git", "commit"]), "/tmp/a").inside).toBe(false);
  });

  it("treats a command that cannot be worked out as inside, as the policy says", () => {
    expect(where(inv(["-C", "$d", "push"]), "/tmp/a").inside).toBe(true);
    expect(where(inv(["push"], { cwd: { unresolvable: true } }), "/tmp/a").inside).toBe(true);
    expect(where(inv(["push"]), null).inside).toBe(true);
    expect(where(inv(["-C", "/tmp/a", "push"]), null).inside).toBe(false);
    expect(where(inv(["clone", "u", "$D"]), "/tmp/a").inside).toBe(true);
    // The policy can say the opposite; a directory that is known to be inside still wins.
    const lenient: ScopePolicy = { ...POLICY, unresolvableTarget: "outside" };
    expect(where(inv(["-C", "$d", "push"]), "/tmp/a", lenient).inside).toBe(false);
    expect(where(inv(["-C", "$d", "--git-dir=/ws/repos/x/.git", "push"]), "/tmp/a", lenient).inside).toBe(true);
  });

  it("fails closed when the workspace root could not be determined: nothing is outside", () => {
    expect(where(inv(["push"]), "/tmp/a", POLICY, null).inside).toBe(true);
    expect(where(inv(["push"]), "/tmp/a", POLICY, null).why).toMatch(/could not be determined/);
  });

  it("explains itself", () => {
    expect(where(inv(["push"]), "/ws/repos/x").why).toContain("inside the workspace");
    expect(where(inv(["push"]), "/tmp/a").why).toContain("outside the workspace");
    expect(where(inv(["-C", "$d", "push"]), "/tmp/a").why).toContain("cannot be worked out");
  });

  it("compares real paths, so a workspace reached through a mount is the same workspace", () => {
    const w: Workspace = { root: "/ws", realRoot: "/mnt/ws" };
    const fs = fakeFs(DIRS, { "/ws": "/mnt/ws" });
    const c = (start: string) => scope.classify(inv(["push"]), { workspace: w, startDir: start, policy: POLICY, realpath: fs }).inside;
    expect(c("/ws/repos/x")).toBe(true);
    expect(c("/mnt/ws/repos/x")).toBe(true);
    expect(c("/tmp/a")).toBe(false);
  });

  it("realPathOf climbs to the nearest existing parent and puts the rest back", () => {
    expect(scope.realPathOf("/home/u/into/a/b", realpath)).toBe("/ws/repos/x/a/b");
    expect(scope.realPathOf("/tmp/a", realpath)).toBe("/tmp/a");
    expect(scope.realPathOf("/never/there", () => { throw new Error("x"); })).toBe("/never/there");
  });
});

describe("guard/scope: the workspace root is derived, never configured", () => {
  const real = fakeFs(["/a", "/a/b", "/a/b/tools", "/a/b/tools/guard", "/m", "/m/ws"], { "/a/b": "/m/ws" });

  it("is two folders above the guard, as resolved", () => {
    expect(scope.deriveWorkspaceRoot("/a/b/tools/guard", fakeFs(["/a/b"]))).toEqual({ root: "/a/b", realRoot: "/a/b" });
    expect(scope.deriveWorkspaceRoot("/a/b/tools/guard", real)).toEqual({ root: "/a/b", realRoot: "/m/ws" });
  });

  it("is undeterminable, so closed, when the guard is not in <root>/tools/guard or the root cannot be resolved", () => {
    expect(scope.deriveWorkspaceRoot("/a/b/hooks", real)).toBeNull();
    expect(scope.deriveWorkspaceRoot("/guard", real)).toBeNull();
    expect(scope.deriveWorkspaceRoot("/x/y/tools/guard", real)).toBeNull(); // root does not exist
    expect(scope.deriveWorkspaceRoot("/a/b/tools/guard", () => "relative/root")).toBeNull();
    expect(scope.deriveWorkspaceRoot("/a/b/tools/guard", () => { throw new Error("boom"); })).toBeNull();
  });

  it("the real guard derives this checkout", () => {
    const w = scope.deriveWorkspaceRoot(GUARD_DIR, (p) => require("node:fs").realpathSync(p));
    expect(w?.root).toBe(join(GUARD_DIR, "..", ".."));
  });
});

// ── through the real engine ──────────────────────────────────────────────────────

describe("guard/scope: through the engine and the tier rule", () => {
  const options = { workspace: WS, realpath };
  const payload = (command: string, cwd?: string): string =>
    JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, ...(cwd === undefined ? {} : { cwd }) });
  // `null` is "the hook payload carries no cwd".
  const denied = (command: string, cwd: string | null = "/ws", extra: Record<string, unknown> = {}): boolean =>
    engine.run(payload(command, cwd ?? undefined), { ...options, ...extra }).exitCode === 2;

  it("denies a git mutation in the workspace and allows it outside", () => {
    expect(denied("git push", "/ws/repos/x")).toBe(true);
    expect(denied("git push", "/tmp/a")).toBe(false);
    expect(denied("git commit -m x", "/ws")).toBe(true);
    expect(denied("cd repos/x && git add -A", "/ws")).toBe(true);
    expect(denied("cd /tmp/a && git add -A", "/ws")).toBe(false);
    expect(denied("cd /tmp/a; cd .. ; git add -A", "/ws")).toBe(false);
    expect(denied("(cd /tmp/a; git push); git push", "/ws")).toBe(true);
    expect(denied("git -C /tmp/a commit -m x", "/ws/repos/x")).toBe(false);
    expect(denied("git -C /ws/repos/y commit -m x", "/tmp/a")).toBe(true);
    expect(denied("bash -c 'cd /tmp/a; git init'", "/ws")).toBe(false);
    expect(denied("env GIT_DIR=/ws/repos/y/.git git commit", "/tmp/a")).toBe(true);
    expect(denied("GIT_DIR=/ws/repos/y/.git git commit", "/tmp/a")).toBe(true);
  });

  it("clones and inits where they put the new repository, and worktrees where they run", () => {
    expect(denied("git clone https://example.com/o/r.git /tmp/new", "/ws")).toBe(false);
    expect(denied("git clone https://example.com/o/r.git repos/new", "/ws")).toBe(true);
    expect(denied("git clone https://example.com/o/r.git", "/tmp/a")).toBe(false);
    expect(denied("git init", "/tmp/a")).toBe(false);
    expect(denied("git init", "/ws/repos/x")).toBe(true);
    expect(denied("git worktree add /tmp/wt", "/ws/repos/x")).toBe(true);
    expect(denied("git worktree add repos/wt2", "/tmp/a")).toBe(false);
  });

  it("denies what it cannot place", () => {
    expect(denied("git push", null)).toBe(true);
    expect(denied("git -C /tmp/a push", null)).toBe(false);
    expect(denied("cd $X && git push", "/tmp/a")).toBe(true);
    expect(denied('git -C "$d" commit -m x', "/tmp/a")).toBe(true);
    expect(denied("cd /tmp/a && git clone u $D", "/tmp/a")).toBe(true);
  });

  it("does not scope a prohibited command that acts on no path", () => {
    expect(denied("gh pr merge 5", "/tmp/a")).toBe(true);
    expect(denied("git-wip", "/tmp/a")).toBe(true);
    expect(denied("setup", "/tmp/a")).toBe(true);
  });

  it("applies no scope when the policy denies outside the workspace too", () => {
    const policy = loadPolicy();
    policy.scope = { ...policy.scope, outsideWorkspace: "deny" };
    expect(denied("git push", "/tmp/a", { policy })).toBe(true);
  });

  it("denies every prohibited git command when the workspace root could not be determined", () => {
    expect(denied("git push", "/tmp/a", { workspace: null })).toBe(true);
    expect(denied("git status", "/tmp/a", { workspace: null })).toBe(false);
  });

  it("judges with the real root and the real file system when no seam is given", () => {
    const run = (cmd: string, cwd: string) => engine.run(payload(cmd, cwd)).exitCode === 2;
    const here = join(GUARD_DIR, "..", "..");
    expect(run("git push", here)).toBe(true);
    expect(run("git push", join(here, "tools"))).toBe(true);
    const outside = mkdtempSync(join(tmpdir(), "guard-scope-"));
    try {
      expect(run("git push", outside)).toBe(false);
      expect(run("git init", outside)).toBe(false);
      // A link from outside into the workspace is the workspace.
      const link = join(outside, "into-ws");
      symlinkSync(here, link);
      expect(run("git push", link)).toBe(true);
      mkdirSync(join(outside, "plain"));
      expect(run("git push", join(outside, "plain"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("agrees with the parser about where a chain of cd's leaves a command", () => {
    const [last] = parseCommand("cd /tmp/a && cd .. && git push").invocations.filter((i) => i.program === "git");
    expect(last?.cwd).toEqual({ path: "/tmp" });
    expect(scope.gitTargets(last as Invocation, "/ws").paths).toEqual(["/tmp"]);
  });
});
