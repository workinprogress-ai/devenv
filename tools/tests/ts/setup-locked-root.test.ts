// setup against a toolbox root that an earlier container left locked. The real orchestrator runs the real lock and
// directory steps against a temporary root; every other step is a stub, and the knowledge sync stub writes into the
// toolbox the way the real one does. Nothing real is touched.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lockTrees, stateDir, unlockTrees, withUnlocked } from "../../lib/domain/guard-lock.ts";
import { ROOT_RUNTIME_DIRS } from "../../lib/domain/guard-lock-set.ts";
import { runTool, toolScript } from "./harness/index.ts";

const TOOLS = join(import.meta.dirname, "..", "..");
const STEPS_DIR = join(TOOLS, "ts", "setup-steps");
const LOCK_LIB = join(TOOLS, "lib", "domain");
const REAL_STEPS = ["guard-open", "directories", "guard-lock"];

let base: string;
let root: string;
let steps: string;

const writable = (p: string): boolean => (statSync(p).mode & 0o222) !== 0;

function step(name: string, body: string): void {
  writeFileSync(join(steps, `${name}.ts`), body);
}

const setupEnv = (): Record<string, string> => ({
  DEVENV_SETUP_STEPS_DIR: steps,
  DEVENV_TOOLBOX_ROOT: root,
  DEVENV_GUARD_LOCK_HELD: "",
  HOME: join(base, "home"),
  PATH: `${join(base, "bin")}:${process.env.PATH ?? ""}`,
});
const setup = (args: string[], env: Record<string, string> = {}): ReturnType<typeof runTool> => runTool("setup", args, { env: { ...setupEnv(), ...env } });

const codeFile = (): string => join(root, "tools", "ts", "t.ts");
const isLocked = (): boolean => !writable(root) && !writable(codeFile()) && !existsSync(join(stateDir(root), "writer.lock.d"));
/** A step that writes where only an open toolbox allows it: the root itself and a code tree. */
const WRITES_INTO_TOOLBOX = `import { writeFileSync } from "node:fs";
const root = process.env.DEVENV_TOOLBOX_ROOT ?? "";
writeFileSync(root + "/late-root", "x");
writeFileSync(root + "/tools/ts/late.ts", "x");
`;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "setup-locked-")));
  root = join(base, "toolbox");
  steps = join(base, "steps");
  for (const dir of [root, steps, join(base, "home"), join(base, "bin")]) mkdirSync(dir, { recursive: true });
  // The steps under test must not reach the machine: no sysctl change, no dotnet tool install.
  for (const name of ["sudo", "dotnet"]) {
    writeFileSync(join(base, "bin", name), "#!/bin/bash\nexit 0\n");
    chmodSync(join(base, "bin", name), 0o755);
  }
  for (const line of runTool("setup", ["--list"]).stdout.trim().split("\n")) step(line.split(/\s+/)[0] ?? "", "");
  for (const name of REAL_STEPS) step(name, `await import(${JSON.stringify(join(STEPS_DIR, `${name}.ts`))});\n`);
  step(
    "knowledge-sync",
    `import { writeFileSync } from "node:fs";
import { realSetFs, writeToolboxSync } from ${JSON.stringify(join(LOCK_LIB, "guard-lock.ts"))};
import { resolveToolboxLockRoot } from ${JSON.stringify(join(LOCK_LIB, "guard-lock-set.ts"))};
const root = process.env.DEVENV_TOOLBOX_ROOT ?? "";
writeToolboxSync(resolveToolboxLockRoot(process.env, root, realSetFs), undefined, () => writeFileSync(root + "/copilot/synced", "x"));
`,
  );

  mkdirSync(join(root, "tools", "ts"), { recursive: true });
  writeFileSync(codeFile(), "x");
  mkdirSync(join(root, "copilot"));
  mkdirSync(join(root, ".runtime"));
  mkdirSync(join(root, ".debug", "data"), { recursive: true });
  mkdirSync(join(root, ".debug", "config"));
  lockTrees(root);
});

afterEach(() => {
  unlockTrees(root);
  rmSync(base, { recursive: true, force: true });
});

describe("setup on a locked root", () => {
  it("creates a missing repos/ after an earlier step wrote into the toolbox, and ends locked", () => {
    const r = setup(["--all"]);
    expect(r.output).not.toContain("EACCES");
    expect(r.status).toBe(0);
    expect(existsSync(join(root, "repos"))).toBe(true);
    expect(isLocked()).toBe(true);
  });

  it("keeps the toolbox open for every step after a writing one", () => {
    step("custom-bootstrap", WRITES_INTO_TOOLBOX);
    const r = setup(["--all"]);
    expect(r.output).not.toContain("EACCES");
    expect(r.status).toBe(0);
    expect(existsSync(join(root, "tools", "ts", "late.ts"))).toBe(true);
    expect(isLocked()).toBe(true);
  });

  it("does the same for steps named on the command line", () => {
    step("custom-bootstrap", WRITES_INTO_TOOLBOX);
    expect(setup(["knowledge-sync", "custom-bootstrap"]).status).toBe(0);
    expect(existsSync(join(root, "late-root"))).toBe(true);
    expect(isLocked()).toBe(true);
  });

  it("locks again when a step fails", () => {
    step("docker", "process.exit(3);\n");
    const r = setup(["--all", "--json"]);
    expect(r.status).toBe(1);
    expect((JSON.parse(r.stdout) as { step: string; status: string }[]).find((x) => x.status === "failed")?.step).toBe("docker");
    expect(isLocked()).toBe(true);
  });

  it.each([["SIGTERM", 143], ["SIGHUP", 129]] as const)("locks again and stops the running step on %s", async (signal, status) => {
    const pidFile = join(base, "step.pid");
    step("docker", `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 60_000);\n`);
    const child = spawn(process.execPath, [toolScript("setup"), "docker"], { env: { ...process.env, ...setupEnv() }, stdio: "ignore" });
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, "utf8"), { timeout: 20_000 }).toBeTruthy();
    expect(writable(codeFile())).toBe(true);
    child.kill(signal);
    expect(await closed).toBe(status);
    expect(isLocked()).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8"));
    await expect.poll(() => { try { process.kill(pid, 0); return "alive"; } catch { return "gone"; } }, { timeout: 5_000 }).toBe("gone");
  }, 40_000);

  it("opens nothing while another writer holds the lock", async () => {
    const lock = join(stateDir(root), "writer.lock.d");
    unlockTrees(root);
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "holder"), `${process.pid} 1`);
    lockTrees(root);
    const child = spawn(process.execPath, [toolScript("setup"), "docker"], { env: { ...process.env, ...setupEnv() }, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.setEncoding("utf8").on("data", (c: string) => (err += c));
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    await expect.poll(() => err, { timeout: 20_000 }).toMatch(/wait/i);
    expect(writable(codeFile())).toBe(false);
    unlockTrees(root);
    rmSync(lock, { recursive: true });
    lockTrees(root);
    expect(await closed).toBe(0);
    expect(isLocked()).toBe(true);
  }, 40_000);

  it("holds the toolbox open for every step also where the lock's own directory is missing", () => {
    unlockTrees(root);
    rmSync(join(root, ".runtime"), { recursive: true });
    lockTrees(root);
    step("custom-bootstrap", WRITES_INTO_TOOLBOX);
    const r = setup(["knowledge-sync", "custom-bootstrap"]);
    expect(r.output).not.toContain("without the lock");
    expect(r.status).toBe(0);
    expect(isLocked()).toBe(true);
  });

  it("finishes the relock when a second signal arrives during it", async () => {
    unlockTrees(root);
    for (let i = 0; i < 4000; i++) writeFileSync(join(root, "tools", "ts", `f${i}`), "x");
    const ready = join(base, "ready");
    const script = join(base, "writer.ts");
    writeFileSync(script, `import { writeFileSync } from "node:fs";
import { withUnlocked } from ${JSON.stringify(join(LOCK_LIB, "guard-lock.ts"))};
await withUnlocked(${JSON.stringify(root)}, () => new Promise(() => { writeFileSync(${JSON.stringify(ready)}, ""); setInterval(() => {}, 1000); }));
`);
    lockTrees(root);
    const child = spawn(process.execPath, [script], { env: { ...process.env, ...setupEnv() }, stdio: "ignore" });
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    await expect.poll(() => existsSync(ready), { timeout: 20_000 }).toBe(true);
    child.kill("SIGHUP");
    while (child.exitCode === null && writable(codeFile())) await new Promise((r) => setImmediate(r));
    child.kill("SIGHUP");
    expect(await closed).toBe(129);
    expect(isLocked()).toBe(true);
    expect(writable(join(root, "tools", "ts", "f3999"))).toBe(false);
  }, 40_000);

  it("leaves the relock to an outer writer that already holds the toolbox open", async () => {
    step("custom-bootstrap", WRITES_INTO_TOOLBOX);
    await withUnlocked(root, () => {
      const r = setup(["--all"], { DEVENV_GUARD_LOCK_HELD: process.env["DEVENV_GUARD_LOCK_HELD"] ?? "" });
      expect(r.status).toBe(0);
      expect(writable(codeFile())).toBe(true);
    });
    expect(isLocked()).toBe(true);
  });

  it("leaves the set open when the user unlocked it", () => {
    mkdirSync(stateDir(root), { recursive: true });
    writeFileSync(join(stateDir(root), "user-unlocked"), "5\n");
    expect(setup(["--all"]).status).toBe(0);
    expect(writable(codeFile())).toBe(true);
  });

  it("the open step named on its own leaves the toolbox open", () => {
    expect(setup(["guard-open"]).status).toBe(0);
    expect(writable(codeFile())).toBe(true);
  });
});

describe("runtime directories on a locked root", () => {
  const expected = ROOT_RUNTIME_DIRS.filter((n) => n !== ".git");
  const lockStep = (mode: string[]): ReturnType<typeof spawnSync> => spawnSync(process.execPath, [join(STEPS_DIR, "guard-lock.ts"), ...mode], { env: { ...process.env, ...setupEnv() }, encoding: "utf8" });

  it.each([["the container-start lock", ["final"]], ["the setup lock", []]])("%s creates the missing ones, .runtime included", (_name, mode) => {
    unlockTrees(root);
    rmSync(join(root, ".runtime"), { recursive: true });
    lockTrees(root);
    const r = lockStep(mode);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    for (const name of expected) expect(existsSync(join(root, name)), name).toBe(true);
    expect(isLocked()).toBe(true);
  });

  it("bootstrap.sh starts, writes its log and leaves the root closed", () => {
    unlockTrees(root);
    rmSync(join(root, ".runtime"), { recursive: true });
    mkdirSync(join(root, ".devcontainer"));
    const real = join(TOOLS, "..", ".devcontainer", "bootstrap.sh");
    writeFileSync(join(root, ".devcontainer", "bootstrap.sh"), readFileSync(real));
    writeFileSync(join(root, ".devcontainer", "bootstrap.bash"), 'on_error() { exit 1; }\nrun_bootstrap_tasks() { echo "tasks ran"; }\n');
    lockTrees(root);
    const r = spawnSync("bash", [join(root, ".devcontainer", "bootstrap.sh")], { env: { ...process.env, ...setupEnv() }, encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(readFileSync(join(root, ".runtime", "bootstrap.log"), "utf8")).toContain("tasks ran");
    expect(writable(root)).toBe(false);
  });

  it("repo-get creates repos/ and closes the root again", () => {
    // No provider is configured, so the run stops after the workspace gate that creates the directory.
    const r = runTool("repo-get", ["some-repo"], { env: { ...setupEnv(), DEVENV_ROOT: root } });
    expect(r.output).not.toContain("EACCES");
    expect(existsSync(join(root, "repos"))).toBe(true);
    expect(isLocked()).toBe(true);
  });
});
