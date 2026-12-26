// install-extras copies the folder named after an extra into tools/custom/, and the doctl extra logs
// in with a saved token. Everything runs in a temp DEVENV_ROOT with stubs: nothing real is installed.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool } from "./harness/index.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const scratch = mkdtempSync(join(tmpdir(), "key-command-extras-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fixture() {
  const dir = mkdtempSync(join(scratch, "case-"));
  const bin = join(dir, "bin");
  const root = join(dir, "root");
  const log = join(dir, "calls.log");
  mkdirSync(bin);
  mkdirSync(join(root, ".setup"), { recursive: true });
  const stub = (name: string, body: string): void => {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const run = (extra: string) =>
    spawnSync("/bin/bash", [join(REPO, ".devcontainer", "install-extras", extra)], {
      encoding: "utf8",
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, DEVENV_ROOT: root },
    });
  return { dir, root, stub, run, calls: () => (existsSync(log) ? readFileSync(log, "utf8") : ""), log };
}

describe("install extras that ship commands", () => {
  it("the doctl and tailscale folders carry their key command", () => {
    for (const [extra, name] of [["doctl", "digital-ocean-key-update"], ["tailscale", "tailscale-key-update"]] as const) {
      const file = join(REPO, ".devcontainer", "install-extras", extra, `${name}.sh`);
      expect(statSync(file).mode & 0o111, file).not.toBe(0);
    }
  });

  it.each([
    ["exit 0", true],
    ["exit 1", false],
  ])("an extra ending in '%s' installs its folder's commands: %s", (ending, installed) => {
    const root = mkdtempSync(join(scratch, "root-"));
    const extras = join(root, ".devcontainer", "install-extras");
    mkdirSync(join(extras, "demo"), { recursive: true });
    mkdirSync(join(root, "tools"));
    cpSync(join(REPO, ".devcontainer", "entry-stubs-sync.sh"), join(root, ".devcontainer", "entry-stubs-sync.sh"));
    writeFileSync(join(extras, "demo.sh"), `#!/usr/bin/env bash\n${ending}\n`);
    writeFileSync(join(extras, "demo", "demo-command.sh"), "#!/usr/bin/env bash\necho ran-demo\n");
    const r = runTool("install-extras", ["demo"], { env: { DEVENV_ROOT: root } });
    expect(r.status === 0, r.output).toBe(installed);
    expect(existsSync(join(root, "tools", "custom", "demo-command.sh"))).toBe(installed);
    expect(existsSync(join(root, "tools", "demo-command"))).toBe(installed);
    if (installed) expect(spawnSync(join(root, "tools", "demo-command"), { encoding: "utf8" }).stdout).toBe("ran-demo\n");
  }, 60_000);

  it("doctl.sh logs in with a saved token", () => {
    const f = fixture();
    const sums = readFileSync(join(REPO, ".devcontainer", "tool-versions.bash"), "utf8");
    const amd = sums.match(/^export DOCTL_SHA256_AMD64="([^"]+)"/m)![1];
    f.stub("uname", "echo x86_64");
    f.stub("curl", "exit 0");
    f.stub("gpg", "cat >/dev/null");
    f.stub("sudo", "cat >/dev/null 2>&1 </dev/null; exit 0");
    f.stub("dpkg", "echo amd64");
    f.stub("sha256sum", `echo "${amd}  $1"`);
    f.stub("doctl", `echo "doctl $* env=\${DIGITALOCEAN_ACCESS_TOKEN:-}" >> "${f.log}"`);
    writeFileSync(join(f.root, ".setup", "digitalocean_token.txt"), "saved-token\n");
    const r = f.run("doctl.sh");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(f.calls()).toContain("doctl auth init env=saved-token");
  }, 60_000);
});
