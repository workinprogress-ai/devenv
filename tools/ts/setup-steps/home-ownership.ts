#!/usr/bin/env node
// home-ownership.ts — install step: reclaim root-owned home subtrees.
//
// A container rebuild can leave home subtrees root-owned (an install or
// runtime that ran as root at image-build time — observed Dec 2026 with
// ~/.local after a rebuild). Every user-mode tool that writes there then
// fails with EACCES: k9s (install-extras k9s.sh installs to ~/.local/bin),
// uv (cache + ~/.local/bin fallback), sops/age (~/.config defaults).
//
// Same doctrine as node-globals' pnpm reclaim: walk the WHOLE tree, not
// just the top level (a dir can be user-owned at top while nested
// subtrees stay root-owned). chown only when a subtree is actually
// ROOT-owned; a healthy machine runs this step as a no-op.
//
// Backing-service data is excluded by that root-only rule: the backing
// containers (mongo, redis, nats) run as their in-image uids (mongo = 999)
// and legitimately own their data trees under ~/.local/share/<app>/backing/
// — that ownership is correct, not damage, and chowning it would break the
// running service's access to its own data.
//
// Idempotent: convergent by construction (nothing root-owned → nothing to
// do).

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { home as homeDir } from "./lib.ts";

const home = homeDir();
const me = process.env.USER ?? "vscode";

function hasRootOwnedEntry(path: string): boolean {
  // find <dir> -uid 0 -print -quit: uid 0 (root) is the rebuild-damage
  // signature; backing-service uids under share/<app>/backing/ do not
  // match and are left alone.
  const r = spawnSync("find", [path, "-uid", "0", "-print", "-quit"], {
    encoding: "utf8",
  });
  return r.status === 0 && (r.stdout ?? "").trim() !== "";
}

let reclaimed = 0;
for (const subtree of [`${home}/.local`, `${home}/.cache`, `${home}/.config`]) {
  if (!existsSync(subtree)) continue;
  if (!hasRootOwnedEntry(subtree)) continue; // clean (or only legit owners)

  const r = spawnSync("sudo", ["chown", "-R", `${me}:${me}`, subtree], {
    stdio: "inherit",
  });
  if ((r.status ?? 1) === 0) {
    console.log(`home-ownership: reclaimed ${subtree}`);
    reclaimed += 1;
  } else {
    console.error(`home-ownership: WARNING — chown of ${subtree} failed.`);
    console.error(`  fix manually:  sudo chown -R ${me}:${me} ${subtree}`);
  }
}

if (reclaimed === 0) console.log("home-ownership: ok (no root-owned home subtrees)");
else console.log(`home-ownership: ok (${reclaimed} subtree(s) reclaimed)`);
