// Architecture contract for .devcontainer/install-extras/*.sh.
//
// Every extra either installs on both x86_64 and aarch64 or fails loudly for the
// architecture it cannot do. Extras that need no architecture logic (apt, npm or a
// vendor install script picks the right build) are named in ARCH_INDEPENDENT; any
// other script must reject an unknown `uname -m` before it downloads anything or
// calls sudo. A new extra that is neither fails this suite until it declares itself.
//
// Each run happens on a PATH holding only stubs and a few base tools: uname is
// faked and curl/wget/sudo/apt-get/... only log their call, so nothing is
// downloaded or installed.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rmrf, stubCalls, stubCli, tmpDir } from "./harness/index.ts";

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const EXTRAS = join(ROOT, ".devcontainer", "install-extras");

// Scripts whose architecture handling is delegated: apt/npm resolve the right package,
// the vendor script (tailscale) picks its own build, kubernetes-tools only calls other extras.
const ARCH_INDEPENDENT = new Set([
  "chromium.sh",
  "claude.sh",
  "dns-hijack.sh",
  "firefox.sh",
  "flatpak.sh",
  "kubernetes-tools.sh",
  "tailscale.sh",
  "zsh.sh",
]);

// Arch-dependent scripts that deliberately do not support one of the two architectures.
const X86_ONLY = new Set(["mongo-compass.sh"]);

const BASE_TOOLS = ["bash", "cat", "cp", "dirname", "basename", "grep", "sed", "awk", "mktemp", "rm", "mkdir", "ls", "head", "tr", "sort", "cut", "env", "readlink", "tee", "sha256sum"];
const NETWORK_AND_INSTALL_STUBS = ["curl", "wget", "sudo", "apt-get", "apt", "tar", "unzip", "install", "npm", "dpkg", "flatpak", "chsh"];

const ARCH_ERROR = /unsupported architecture|only available for x86_64/i;

const allScripts = readdirSync(EXTRAS).filter((f) => f.endsWith(".sh")).sort();
const archDependent = allScripts.filter((f) => !ARCH_INDEPENDENT.has(f));

let tmp = "";
let stubs = "";
let base = "";

function link(dir: string, name: string): void {
  for (const d of ["/usr/bin", "/bin"]) {
    if (existsSync(join(d, name))) {
      symlinkSync(join(d, name), join(dir, name));
      return;
    }
  }
}

function run(script: string, arch: string) {
  stubCli(stubs, "uname", `#!/bin/bash\n[ "\${1:-}" = "-m" ] && echo ${arch} || echo Linux\n`);
  return spawnSync("bash", [join(EXTRAS, script)], {
    cwd: tmp,
    encoding: "utf8",
    env: { PATH: `${stubs}:${base}`, HOME: tmp, DEVENV_ROOT: tmp, USER: "tester", devenv: tmp },
    timeout: 30_000,
  });
}

beforeEach(() => {
  tmp = tmpDir("install-extras-arch");
  stubs = join(tmp, "stubs");
  base = join(tmp, "base");
  mkdirSync(stubs, { recursive: true });
  mkdirSync(base, { recursive: true });
  for (const t of BASE_TOOLS) link(base, t);
  // Every network/installer stub records its call and fails, so a script that gets past the
  // architecture check stops at its first download instead of installing anything.
  for (const n of NETWORK_AND_INSTALL_STUBS) {
    stubCli(stubs, n, `#!/bin/bash\nprintf '%s %s\\n' "${n}" "$*" >> "${join(stubs, "calls.log")}"\nexit 1`);
  }
});

afterEach(() => rmrf(tmp));

describe("install-extras architecture contract", () => {
  it("covers every script: each is declared architecture-independent or is tested below", () => {
    expect(allScripts.length).toBeGreaterThan(0);
    for (const name of ARCH_INDEPENDENT) expect(allScripts, `${name} is declared but missing`).toContain(name);
  });

  describe.each(archDependent)("%s", (script) => {
    it("fails loudly on an unknown architecture, before any download or sudo", () => {
      const r = run(script, "riscv64");
      expect(r.status, `${r.stdout}${r.stderr}`).not.toBe(0);
      expect(`${r.stdout}${r.stderr}`).toMatch(ARCH_ERROR);
      expect(stubCalls(stubs), "no installer or network command may run").toEqual([]);
    });

    it("gets past the architecture check on x86_64", () => {
      const r = run(script, "x86_64");
      expect(`${r.stdout}${r.stderr}`).not.toMatch(ARCH_ERROR);
    });

    it(X86_ONLY.has(script) ? "refuses aarch64 loudly" : "gets past the architecture check on aarch64", () => {
      const r = run(script, "aarch64");
      if (X86_ONLY.has(script)) {
        expect(r.status, `${r.stdout}${r.stderr}`).not.toBe(0);
        expect(`${r.stdout}${r.stderr}`).toMatch(ARCH_ERROR);
        expect(stubCalls(stubs)).toEqual([]);
      } else {
        expect(`${r.stdout}${r.stderr}`).not.toMatch(ARCH_ERROR);
      }
    });
  });
});
