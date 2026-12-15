#!/usr/bin/env node
// apt-packages-extra.ts — install step: the packages that come from the
// specialized repository added by apt-repos (kubectl).
//
// Idempotent: apt install on installed packages is a no-op.

import { execFileSync } from "node:child_process";

function apt(args: string[]): void {
  execFileSync("sudo", ["apt", ...args], {
    stdio: "inherit",
    env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" },
  });
}

apt(["update"]);
apt(["install", "-y", "kubectl"]);
console.log("apt-packages-extra: ok");
