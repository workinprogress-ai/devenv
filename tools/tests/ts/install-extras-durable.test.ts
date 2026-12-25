// install-extras --durable: an extra that declares "# durable: yes" and installs successfully is
// registered in the user custom bootstrap, so it is installed again on every container bootstrap.
// Each extra declares whether it can run durable in its own header; the runner does the work.
//
// Everything runs in a temp DEVENV_ROOT: the extras are fixture scripts and the real
// devenv-add-custom-bootstrap sibling writes into the temp root's bootstrap file, so no real
// install happens and the real bootstrap file is never touched.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pathWithStubs, rmrf, runTool, stubCalls, stubCli, tmpDir } from "./harness/index.ts";
import { drivePty } from "./harness/pty.ts";

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const EXTRAS = join(ROOT, ".devcontainer", "install-extras");

let root = "";
let stubs = "";
let extras = "";

const bootstrapFile = (): string => join(root, ".runtime", "user-custom", "user-custom-bootstrap.sh");
const bootstrapLines = (): string[] => (existsSync(bootstrapFile()) ? readFileSync(bootstrapFile(), "utf8").split("\n") : []);
const entry = (name: string): string => `"\${DEVENV_TOOLS:-}/install-extras" ${name} || echo "WARN: durable extra ${name} failed" >&2`;
const env = (): Record<string, string> => ({ DEVENV_ROOT: root, PATH: pathWithStubs(stubs) });

function extra(name: string, declaration: string | null, body: string): void {
  const p = join(extras, name);
  writeFileSync(p, `#!/usr/bin/env bash\n${declaration === null ? "" : `${declaration}\n`}${body}\n`);
  chmodSync(p, 0o755);
}

beforeEach(() => {
  root = tmpDir("install-extras-durable");
  stubs = join(root, "stubs");
  extras = join(root, ".devcontainer", "install-extras");
  mkdirSync(stubs, { recursive: true });
  mkdirSync(extras, { recursive: true });
  extra("a-ok.sh", "# durable: yes", "exit 0");
  extra("b-ok.sh", "# durable: yes", "exit 0");
  extra("c-fail.sh", "# durable: yes", "exit 1");
  extra("manual.sh", "# durable: no — it needs a human at the keyboard", `touch "${join(root, "manual-ran")}"`);
  extra("silent.sh", null, `touch "${join(root, "silent-ran")}"`);
});

afterEach(() => rmrf(root));

describe("install-extras --durable", () => {
  it("registers one guarded bootstrap entry after a successful install", () => {
    const r = runTool("install-extras", ["--durable", "a-ok"], { env: env() });
    expect(r.status, r.output).toBe(0);
    expect(bootstrapLines().filter((l) => l === entry("a-ok.sh"))).toHaveLength(1);
  });

  it("registers nothing when the install fails", () => {
    const r = runTool("install-extras", ["--durable", "c-fail"], { env: env() });
    expect(r.status).not.toBe(0);
    expect(existsSync(bootstrapFile())).toBe(false);
  });

  it("is idempotent: a second run adds no duplicate entry", () => {
    runTool("install-extras", ["--durable", "a-ok"], { env: env() });
    const r = runTool("install-extras", ["--durable", "a-ok"], { env: env() });
    expect(r.status, r.output).toBe(0);
    expect(bootstrapLines().filter((l) => l === entry("a-ok.sh"))).toHaveLength(1);
  });

  it("registers nothing without --durable", () => {
    const r = runTool("install-extras", ["a-ok"], { env: env() });
    expect(r.status, r.output).toBe(0);
    expect(existsSync(bootstrapFile())).toBe(false);
  });

  it("refuses --dir before installing anything", () => {
    const r = runTool("install-extras", ["--durable", "--dir", extras, "a-ok"], { env: env() });
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(/--durable cannot be combined with --dir/);
    expect(existsSync(bootstrapFile())).toBe(false);
  });

  it("refuses an extra that declares '# durable: no', with its reason, before anything runs", () => {
    const r = runTool("install-extras", ["--durable", "manual"], { env: env() });
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(/--durable is not supported for manual\.sh: it needs a human at the keyboard/);
    expect(existsSync(join(root, "manual-ran"))).toBe(false);
    expect(existsSync(bootstrapFile())).toBe(false);
  });

  it("refuses an extra that declares nothing, before anything runs", () => {
    const r = runTool("install-extras", ["--durable", "silent"], { env: env() });
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(/--durable is not supported for silent\.sh: it does not declare durable support/);
    expect(existsSync(join(root, "silent-ran"))).toBe(false);
  });

  it("still installs a '# durable: no' extra when --durable is not given", () => {
    const r = runTool("install-extras", ["manual"], { env: env() });
    expect(r.status, r.output).toBe(0);
    expect(existsSync(join(root, "manual-ran"))).toBe(true);
    expect(existsSync(bootstrapFile())).toBe(false);
  });

  // The registered line must work the way the setup step runs it: a bash hook under set -euo pipefail.
  it("the recorded entry runs the runner by DEVENV_TOOLS, and a missing runner only warns", () => {
    runTool("install-extras", ["--durable", "a-ok"], { env: env() });
    const toolsDir = join(root, "fake-tools");
    mkdirSync(toolsDir, { recursive: true });
    stubCli(toolsDir, "install-extras", `#!/bin/bash\necho "ran $*" >> "${join(root, "runner.log")}"`);
    const hook = `set -euo pipefail\n${bootstrapLines().join("\n")}\necho hook-continued\n`;
    const run = (devenvTools: string | undefined) =>
      spawnSync("bash", ["-c", hook], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", ...(devenvTools ? { DEVENV_TOOLS: devenvTools } : {}) } });

    const withRunner = run(toolsDir);
    expect(withRunner.status, withRunner.stderr).toBe(0);
    expect(readFileSync(join(root, "runner.log"), "utf8")).toContain("ran a-ok.sh");

    const withoutRunner = run(undefined);
    expect(withoutRunner.status, withoutRunner.stderr).toBe(0);
    expect(withoutRunner.stdout).toContain("hook-continued");
    expect(withoutRunner.stderr).toContain("WARN: durable extra a-ok.sh failed");
  });

  // The bootstrap stage has neither tools/ nor ~/.local/bin on PATH; an extra may call programs from both.
  it.each([
    ["a devenv tool", "tools"],
    ["a program in ~/.local/bin", "home/.local/bin"],
  ])("an extra can call %s by name when PATH lacks its folder", (_label, dir) => {
    const bin = join(root, dir);
    mkdirSync(bin, { recursive: true });
    stubCli(bin, "fixture-program", "#!/bin/bash\necho fixture-program-ran");
    extra("d-calls.sh", "# durable: yes", "set -euo pipefail\nfixture-program");
    const r = runTool("install-extras", ["d-calls"], { env: { ...env(), HOME: join(root, "home") } });
    expect(r.status, r.output).toBe(0);
    expect(r.output).toContain("fixture-program-ran");
  });

  // The picker needs a TTY: space toggles a-ok and b-ok (the second after one step down), Enter submits.
  it("registers one entry per extra in multi-select mode", async () => {
    const r = await drivePty("node", [join(ROOT, "tools", "ts", "install-extras.ts"), "-m", "--durable"], {
      keys: ["s", "d", "s", "r"],
      env: env(),
      tailHoldMs: 3_000,
      timeoutMs: 60_000,
    });
    expect(r.status, r.out).toBe(0);
    expect(bootstrapLines()).toContain(entry("a-ok.sh"));
    expect(bootstrapLines()).toContain(entry("b-ok.sh"));
    expect(bootstrapLines()).not.toContain(entry("c-fail.sh"));
  }, 90_000);
});

describe("every real extra declares durable support", () => {
  const declaration = /^# durable: (yes|no — .+)$/m;
  const scripts = readdirSync(EXTRAS).filter((f) => f.endsWith(".sh")).sort();

  it.each(scripts)("%s", (script) => {
    const head = readFileSync(join(EXTRAS, script), "utf8").split("\n").slice(0, 15).join("\n");
    expect(head).toMatch(declaration);
  });

  it.each(["tailscale.sh", "dns-hijack.sh"])("%s declares that it cannot run durable, so the runner refuses it", (script) => {
    // The real script is copied into the fixture tree; network and installer commands are failing
    // stubs, so a refusal that did not fire could not reach anything real.
    copyFileSync(join(EXTRAS, script), join(extras, script));
    for (const n of ["curl", "wget", "sudo", "apt-get", "tailscale", "dnsmasq"]) {
      stubCli(stubs, n, `#!/bin/bash\nprintf '%s %s\\n' "${n}" "$*" >> "${join(stubs, "calls.log")}"\nexit 1`);
    }
    const r = runTool("install-extras", ["--durable", script], { env: env() });
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(new RegExp(`--durable is not supported for ${script.replace(".", "\\.")}`));
    expect(stubCalls(stubs)).toEqual([]);
    expect(existsSync(bootstrapFile())).toBe(false);
  });
});
