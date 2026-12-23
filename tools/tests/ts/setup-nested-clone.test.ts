// Provisioning must never target a nested clone by accident. Started from a clone
// under <running>/repos/, setup would rewrite shared home state (~/.devenvrc and
// friends) so it points at a checkout that has no host seed files; every new shell
// then breaks. Without an explicit DEVENV_TOOLBOX_ROOT, setup refuses and names the
// running environment; the explicit override and a standalone checkout still work.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unlockTrees } from "../../lib/domain/guard-lock.ts";

const REAL_ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const STEP_NAMES = ["guard-open", "devenvrc", "guard-lock"];

let scratch: string;
let runningRoot: string; // <scratch>/running — holds .devcontainer, so repos/* are nested clones
let nestedClone: string; // <runningRoot>/repos/devenv
let standalone: string; // <scratch>/standalone/devenv — a checkout outside any running environment
let stubSteps: string; // stub step modules that record where they ran instead of provisioning

function copyCheckout(dest: string): void {
  mkdirSync(dest, { recursive: true });
  cpSync(join(REAL_ROOT, "tools", "ts"), join(dest, "tools", "ts"), { recursive: true });
  cpSync(join(REAL_ROOT, "tools", "lib"), join(dest, "tools", "lib"), { recursive: true });
  cpSync(join(REAL_ROOT, "package.json"), join(dest, "package.json"));
  symlinkSync(join(REAL_ROOT, "node_modules"), join(dest, "node_modules"));
}

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "setup-nested-"));
  runningRoot = join(scratch, "running");
  nestedClone = join(runningRoot, "repos", "devenv");
  standalone = join(scratch, "standalone", "devenv");
  mkdirSync(join(runningRoot, ".devcontainer"), { recursive: true });
  copyCheckout(nestedClone);
  copyCheckout(standalone);
  stubSteps = join(scratch, "stub-steps");
  mkdirSync(stubSteps, { recursive: true });
  for (const name of STEP_NAMES) {
    writeFileSync(
      join(stubSteps, `${name}.ts`),
      `import { writeFileSync } from "node:fs";\nimport { join } from "node:path";\n` +
        `writeFileSync(join(process.env["HOME"] ?? "", "ran-${name}"), process.env["DEVENV_TOOLBOX_ROOT"] ?? "");\n`,
    );
  }
});

afterAll(() => {
  // The run in the standalone checkout ends with that checkout locked.
  unlockTrees(standalone);
  rmSync(scratch, { recursive: true, force: true });
});

function runSetup(checkout: string, args: string[], extraEnv: Record<string, string> = {}): { status: number; out: string; home: string } {
  const home = mkdtempSync(join(scratch, "home-"));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "DEVENV_TOOLBOX_ROOT") env[k] = v;
  env["HOME"] = home;
  env["DEVENV_SETUP_STEPS_DIR"] = stubSteps;
  Object.assign(env, extraEnv);
  const r = spawnSync("node", [join(checkout, "tools", "ts", "setup.ts"), ...args], { encoding: "utf8", env, cwd: scratch });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? ""), home };
}

describe("setup started from a nested clone", () => {
  it("refuses, names the running environment, and writes nothing", () => {
    const r = runSetup(nestedClone, ["devenvrc"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain(realpathSync(runningRoot));
    expect(r.out).toContain("DEVENV_TOOLBOX_ROOT");
    for (const name of STEP_NAMES) expect(existsSync(join(r.home, `ran-${name}`))).toBe(false);
  });

  it("still lists steps (read-only)", () => {
    const r = runSetup(nestedClone, ["--list"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("devenvrc");
  });

  it("runs when DEVENV_TOOLBOX_ROOT is set explicitly", () => {
    const target = join(scratch, "explicit-target");
    mkdirSync(target, { recursive: true });
    const r = runSetup(nestedClone, ["devenvrc"], { DEVENV_TOOLBOX_ROOT: target });
    expect(r.status).toBe(0);
    expect(readFileSync(join(r.home, "ran-devenvrc"), "utf8")).toBe(target);
  });
});

describe("setup started from a standalone checkout", () => {
  it("runs against its own checkout", () => {
    const r = runSetup(standalone, ["devenvrc"]);
    expect(r.status).toBe(0);
    expect(readFileSync(join(r.home, "ran-devenvrc"), "utf8")).toBe(standalone);
  });
});
