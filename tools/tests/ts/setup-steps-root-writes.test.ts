// A setup step that writes a file directly under the toolbox root fails once the root is locked.
// Steps run in the unlocked window, but a re-run on a locked root meets the lock, so a step keeps its
// scratch files in a temporary directory or under a runtime directory.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const STEPS_DIR = join(import.meta.dirname, "..", "..", "ts", "setup-steps");
// Root entries a step may name: directories, and the config file steps only read.
const ALLOWED = "tools|copilot|repos|docs|mnt|tmp|playground|node_modules|devenv\\.config";
// A file directly under the root, written as `${TOOLBOX}/name` ...
const TEMPLATE_FORM = new RegExp(`\\$\\{TOOLBOX\\}/(?![.]|(?:${ALLOWED})(?![A-Za-z0-9_-]))[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9]+)?(?![A-Za-z0-9_/-])`);
// ... or as the only segment joined onto the root: join(root, "name"), join(toolbox(), "name"), join(TOOLBOX, "name").
const JOIN_FORM = new RegExp(`join\\(\\s*(?:root|ROOT|TOOLBOX|toolbox\\(\\))\\s*,\\s*"(?![.]|(?:${ALLOWED})")[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9]+)?"\\s*\\)`);
// A download or install started with the toolbox as its working directory.
const ROOT_CWD = /cwd:\s*(?:TOOLBOX|toolbox\(\))/;

const rootFileReference = (text: string): string | undefined => text.match(TEMPLATE_FORM)?.[0] ?? text.match(JOIN_FORM)?.[0];

describe("the root-file patterns", () => {
  it.each([
    "const f = `${TOOLBOX}/dotnet-install.sh`;",
    'const f = join(root, "installer.sh");',
    'const f = join(toolbox(), "scratch.tmp");',
    'const f = join(TOOLBOX, "out");',
  ])("flag %s", (line) => {
    expect(rootFileReference(line)).toBeDefined();
  });

  it.each([
    'join(root, ".runtime", "x")',
    'join(root, ".devcontainer")',
    'join(root, "tools", "custom")',
    'join(toolbox(), "devenv.config")',
    'join(root, "repos")',
    "`${TOOLBOX}/tools/ts`",
  ])("let %s through", (line) => {
    expect(rootFileReference(line)).toBeUndefined();
  });
});

describe("setup steps and the toolbox root", () => {
  const steps = readdirSync(STEPS_DIR).filter((f) => f.endsWith(".ts"));

  it("finds the step modules", () => {
    expect(steps.length).toBeGreaterThan(10);
  });

  it.each(steps)("%s names no file directly under the toolbox root", (step) => {
    const text = readFileSync(join(STEPS_DIR, step), "utf8");
    expect(rootFileReference(text)).toBeUndefined();
  });

  it("the .NET installer is fetched from its temporary directory, not the toolbox root", () => {
    expect(readFileSync(join(STEPS_DIR, "dotnet.ts"), "utf8")).not.toMatch(ROOT_CWD);
  });
});
