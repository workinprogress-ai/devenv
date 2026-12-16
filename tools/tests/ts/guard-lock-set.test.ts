// The lock set is resolved from the directories that exist: every real subdirectory of tools/ except the three
// that stay writable and any dot-directory, plus the locked copilot trees that are present. A clone under
// repos/ is refused as a root.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COPILOT_LOCKED_DIRS,
  IMPORT_DIRS,
  LOCKED_TREE_EXCEPTIONS,
  ROOT_LOCKED_DIRS,
  ROOT_RUNTIME_DIRS,
  lockPlan,
  lockSet,
  resolveLockRoot,
  resolveToolboxLockRoot,
  type LockPlanFs,
  type LockRootFs,
  type LockSetFs,
} from "../../lib/domain/guard-lock-set.ts";

function fakeFs(dirs: Record<string, string[]>, present: string[]): LockSetFs {
  return { listDirs: (dir) => dirs[dir] ?? [], exists: (path) => present.includes(path) };
}

describe("lockSet", () => {
  const root = "/box";
  const toolsDirs = ["cache", "config", "custom", "fork", "guard", "lib", "node_modules", "templates", "tests", "ts"];

  it("covers every tools subdirectory except cache, custom and node_modules", () => {
    const set = lockSet(root, fakeFs({ "/box/tools": toolsDirs }, []));
    expect(set).toEqual(["config", "fork", "guard", "lib", "templates", "tests", "ts"].map((n) => `/box/tools/${n}`));
  });

  it("leaves out a dot-directory under tools, which a runtime may create", () => {
    const set = lockSet(root, fakeFs({ "/box/tools": [".cache", ".tmp", "guard"] }, []));
    expect(set).toEqual(["/box/tools/guard"]);
  });

  it("adds the locked copilot trees that exist and leaves out the missing ones", () => {
    const set = lockSet(root, fakeFs({ "/box/tools": ["guard"] }, ["/box/copilot/skills", "/box/copilot/knowledge"]));
    expect(set).toEqual(["/box/copilot/knowledge", "/box/copilot/skills", "/box/tools/guard"]);
  });

  it("is empty when nothing exists", () => {
    expect(lockSet(root, fakeFs({}, []))).toEqual([]);
  });

  it("counts the two imports among the locked copilot trees", () => {
    for (const name of IMPORT_DIRS) expect(COPILOT_LOCKED_DIRS).toContain(name);
    expect(COPILOT_LOCKED_DIRS).toContain("skills");
  });
});

describe("resolveLockRoot", () => {
  // A toolbox at /ws/box with a clone at /ws/box/repos/clone; /ws/box has a .devcontainer.
  const links: Record<string, string> = { "/elsewhere/link-to-clone": "/ws/box/repos/clone" };
  const fs: LockRootFs = {
    exists: (path) => path === "/ws/box/.devcontainer",
    realpath: (path) => links[path] ?? path,
  };

  it("accepts the toolbox instance", () => {
    expect(resolveLockRoot("/ws/box", fs)).toEqual({ ok: true, root: "/ws/box" });
  });

  it("refuses a clone under the toolbox's repos/", () => {
    const result = resolveLockRoot("/ws/box/repos/clone", fs);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("clone");
  });

  it("refuses a clone reached through a symbolic link", () => {
    expect(resolveLockRoot("/elsewhere/link-to-clone", fs).ok).toBe(false);
  });

  it("refuses a clone given with a trailing slash or a dot segment", () => {
    expect(resolveLockRoot("/ws/box/repos/clone/", fs).ok).toBe(false);
    expect(resolveLockRoot("/ws/box/repos/./clone", fs).ok).toBe(false);
  });

  it("refuses an empty root", () => {
    expect(resolveLockRoot("", fs).ok).toBe(false);
  });

  it("accepts a toolbox that lives under some other directory named repos", () => {
    expect(resolveLockRoot("/home/u/repos/devenv", fs).ok).toBe(true);
  });
});

describe("resolveToolboxLockRoot", () => {
  const fs: LockRootFs = { exists: (path) => path === "/ws/box/.devcontainer", realpath: (path) => path };

  it("uses DEVENV_TOOLBOX_ROOT when it is set", () => {
    expect(resolveToolboxLockRoot({ DEVENV_TOOLBOX_ROOT: "/ws/box" }, "/other", fs)).toEqual({ ok: true, root: "/ws/box" });
  });

  it("falls back when it is unset or empty", () => {
    expect(resolveToolboxLockRoot({}, "/ws/box", fs)).toEqual({ ok: true, root: "/ws/box" });
    expect(resolveToolboxLockRoot({ DEVENV_TOOLBOX_ROOT: "" }, "/ws/box", fs)).toEqual({ ok: true, root: "/ws/box" });
  });

  it("refuses when the declared root is a clone, even if the fallback is the toolbox", () => {
    expect(resolveToolboxLockRoot({ DEVENV_TOOLBOX_ROOT: "/ws/box/repos/clone" }, "/ws/box", fs).ok).toBe(false);
  });
});

describe("lockPlan", () => {
  const root = "/box";
  const planFs = (dirs: Record<string, string[]>, present: string[], files: string[]): LockPlanFs => ({
    listDirs: (dir) => dirs[dir] ?? [],
    exists: (path) => present.includes(path),
    listFiles: (dir) => (dir === root ? files : []),
  });

  it("adds the locked root directories that exist to the existing trees", () => {
    const fs = planFs({ "/box/tools": ["guard"] }, ["/box/copilot/skills", "/box/docs", "/box/.github", "/box/.host"], []);
    expect(lockPlan(root, fs).trees).toEqual(["/box/.github", "/box/.host", "/box/copilot/skills", "/box/docs", "/box/tools/guard"]);
  });

  it("leaves out a locked root directory that does not exist", () => {
    expect(lockPlan(root, planFs({}, ["/box/docs"], [])).trees).toEqual(["/box/docs"]);
  });

  it("covers all six folders when they all exist", () => {
    const present = ROOT_LOCKED_DIRS.map((name) => join(root, name));
    expect(lockPlan(root, planFs({}, present, [])).trees).toEqual([...present].sort());
    expect([...ROOT_LOCKED_DIRS].sort()).toEqual([".devcontainer", ".github", ".host", ".husky", ".vscode", "docs"]);
  });

  it("names the two excepted paths, as absolute paths", () => {
    expect([...LOCKED_TREE_EXCEPTIONS]).toEqual([".husky/_", ".devcontainer/devcontainer-lock.json"]);
    expect(lockPlan(root, planFs({}, [], [])).exceptions).toEqual(["/box/.husky/_", "/box/.devcontainer/devcontainer-lock.json"]);
  });

  it("makes the root directory the first shallow entry, followed by its regular files in order", () => {
    const fs = planFs({}, [], ["package.json", "AGENTS.md", ".gitignore"]);
    expect(lockPlan(root, fs).shallow).toEqual(["/box", "/box/.gitignore", "/box/AGENTS.md", "/box/package.json"]);
  });

  it("has the root directory as its only shallow entry when the root holds no files", () => {
    expect(lockPlan(root, planFs({}, [], [])).shallow).toEqual(["/box"]);
  });

  it("does not change what lockSet returns", () => {
    const dirs = { "/box/tools": ["cache", "guard", "lib"] };
    const present = ["/box/copilot/skills", "/box/docs"];
    expect(lockSet(root, planFs(dirs, present, ["a"]))).toEqual(["/box/copilot/skills", "/box/tools/guard", "/box/tools/lib"]);
  });
});

describe("ROOT_RUNTIME_DIRS", () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

  it("holds every root-level directory the repository ignores", () => {
    const lines = readFileSync(join(repoRoot, ".gitignore"), "utf8").split("\n");
    const ignored = lines.map((l) => /^\/?([A-Za-z0-9._-]+)\/$/.exec(l.trim())?.[1]).filter((n): n is string => n !== undefined);
    expect(ignored.length).toBeGreaterThan(5);
    for (const name of ignored) expect(ROOT_RUNTIME_DIRS, name).toContain(name);
  });

  it("holds the git directory and never overlaps the locked root directories", () => {
    expect(ROOT_RUNTIME_DIRS).toContain(".git");
    for (const name of ROOT_LOCKED_DIRS) expect(ROOT_RUNTIME_DIRS).not.toContain(name);
  });

  it("is sorted and free of duplicates, so a reader can scan it", () => {
    expect([...ROOT_RUNTIME_DIRS]).toEqual([...new Set(ROOT_RUNTIME_DIRS)].sort());
  });
});
