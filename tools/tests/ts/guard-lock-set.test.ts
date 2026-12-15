// The lock set is resolved from the directories that exist: every real subdirectory of tools/ except the three
// that stay writable and any dot-directory, plus the locked copilot trees that are present. A clone under
// repos/ is refused as a root.
import { describe, expect, it } from "vitest";
import {
  COPILOT_LOCKED_DIRS,
  IMPORT_DIRS,
  lockSet,
  resolveLockRoot,
  resolveToolboxLockRoot,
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
