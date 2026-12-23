// Temporary directories are removed on every way out of a tool, and the run's own temp root notices what escapes it.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diskTempBase, removeTree, scopedTempDir } from "../../lib/core/temp-dir.ts";
import { stemOf, strayEntries } from "./harness/temp-root.ts";
import { tmpDir } from "./harness/index.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const LIB = join(REPO, "tools", "lib", "core", "temp-dir.ts");
let base = "";
beforeEach(() => {
  base = tmpDir("temp-dir");
});
// A script killed by a signal leaves its directory, read-only part included.
afterEach(() => removeTree(base));

/** A script that makes a temp directory holding a read-only one, then runs the given body. */
function script(body: string, signals = false): string {
  const file = join(base, "script.ts");
  const out = join(base, "out");
  mkdirSync(out, { recursive: true });
  writeFileSync(
    file,
    `import { mkdirSync, writeFileSync } from "node:fs";
import { scopedTempDir } from ${JSON.stringify(LIB)};
const temp = scopedTempDir("t-", ${JSON.stringify(out)}, { signals: ${signals} });
mkdirSync(temp.path + "/ro");
writeFileSync(temp.path + "/ro/f", "x");
(await import("node:fs")).chmodSync(temp.path + "/ro", 0o500);
${body}
`,
  );
  return file;
}
const left = (): string[] => readdirSync(join(base, "out")).filter((n) => n !== "ready");

describe("scopedTempDir", () => {
  it.each([
    ["cleanup()", "temp.cleanup();", 0],
    ["the end of the script", "", 0],
    ["process.exit", "process.exit(3);", 3],
    ["an uncaught error", 'throw new Error("boom");', 1],
  ])("removes the directory at %s", (_name, body, status) => {
    expect(spawnSync(process.execPath, [script(body)]).status).toBe(status);
    expect(left()).toEqual([]);
  });

  it.each(["SIGINT", "SIGHUP"] as const)("when asked to, removes the directory on %s and still dies of it", async (signal) => {
    const ready = join(base, "out", "ready");
    const child = spawn(process.execPath, [script(`writeFileSync(${JSON.stringify(ready)}, ""); setInterval(() => {}, 1000);`, true)], { stdio: "ignore" });
    const closed = new Promise<NodeJS.Signals | null>((resolve) => child.once("close", (_code, sig) => resolve(sig)));
    await expect.poll(() => existsSync(ready), { timeout: 10_000 }).toBe(true);
    child.kill(signal);
    expect(await closed).toBe(signal);
    expect(left()).toEqual([]);
  });

  // A handler cannot run while the script waits for a child, so by default none is installed: Ctrl-C (the whole process
  // group gets it) must end the tool, not only the child it waits for.
  it.each(["SIGINT", "SIGHUP"] as const)("by default %s ends a tool that is waiting for a child", async (signal) => {
    const ready = join(base, "out", "ready");
    const body = `const { spawnSync } = await import("node:child_process");
spawnSync("bash", ["-c", 'touch "$1"; sleep 30', "x", ${JSON.stringify(ready)}]);
writeFileSync(${JSON.stringify(join(base, "carried-on"))}, "");`;
    const child = spawn(process.execPath, [script(body)], { stdio: "ignore", detached: true });
    const closed = new Promise<NodeJS.Signals | null>((resolve) => child.once("close", (_code, sig) => resolve(sig)));
    await expect.poll(() => existsSync(ready), { timeout: 10_000 }).toBe(true);
    process.kill(-(child.pid as number), signal);
    expect(await closed).toBe(signal);
    expect(existsSync(join(base, "carried-on"))).toBe(false);
  });

  it("stops listening once nothing is left to remove", () => {
    const count = (): number => process.listenerCount("exit") + process.listenerCount("SIGINT");
    const start = count();
    const a = scopedTempDir("a-", base, { signals: true });
    const b = scopedTempDir("b-", base, { signals: true });
    expect(count()).toBe(start + 2);
    a.cleanup();
    b.cleanup();
    expect(count()).toBe(start);
  });
});

describe("removeTree", () => {
  it("removes read-only directories and leaves what a link points at", () => {
    const outside = join(base, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep"), "x");
    chmodSync(outside, 0o500);
    const tree = join(base, "tree");
    mkdirSync(join(tree, "a", "b"), { recursive: true });
    writeFileSync(join(tree, "a", "b", "f"), "x");
    symlinkSync(outside, join(tree, "a", "link"));
    chmodSync(join(tree, "a", "b"), 0o000);
    chmodSync(join(tree, "a"), 0o500);
    removeTree(tree);
    expect(existsSync(tree)).toBe(false);
    expect(existsSync(join(outside, "keep"))).toBe(true);
    chmodSync(outside, 0o700);
  });
});

describe("where temporary data goes", () => {
  it("follows TMPDIR, and is on disk without it", () => {
    expect(diskTempBase()).toBe(tmpdir());
    const env = { ...process.env };
    delete env["TMPDIR"];
    const r = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(LIB)}).then((m) => console.log(m.diskTempBase()))`], { env, encoding: "utf8" });
    expect(r.stdout.trim()).toBe("/var/tmp");
  });

  it("installers download outside /tmp and remove what they downloaded on every way out", () => {
    const dir = join(REPO, ".devcontainer", "install-extras");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".sh"))) {
      const text = readFileSync(join(dir, name), "utf8");
      const calls = text.split("\n").filter((l) => /\$\(mktemp/.test(l));
      if (calls.length === 0) continue;
      expect(text, name).toMatch(/^\s*trap .* EXIT$/m);
      // A signing key is a few kilobytes; everything else is a download or an archive.
      if (name !== "az-cli.sh") for (const line of calls) expect(line, name).toContain('-p "${TMPDIR:-/var/tmp}"');
    }
  });
});

describe("the run's temp root", () => {
  it("is where this suite writes", () => {
    expect(tmpdir()).toMatch(/\/dvt-[A-Za-z0-9]{6}$/);
  });

  it("recognises the suite's own names in the shared /tmp and nothing else", () => {
    expect(stemOf("kubeguard-Ab3dE9")).toBe("kubeguard-");
    expect(stemOf("tmp.Ab3dE9xYz0")).toBeNull();
    const after = ["old-Aaaaa1", "kubeguard-Zz9yY8", "repo-commit-msg-Qq1Ww2", "vscode-ipc-1234.sock", "tmp.Zz9yY8abcd"];
    expect(strayEntries(["old-Aaaaa1"], after, ["old-Bbbbb2", "kubeguard-Ab3dE9", "tmp.Ab3dE9xYz0"])).toEqual(["kubeguard-Zz9yY8", "repo-commit-msg-Qq1Ww2"]);
  });
});
