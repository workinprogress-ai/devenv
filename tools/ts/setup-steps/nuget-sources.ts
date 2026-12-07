#!/usr/bin/env node
// nuget-sources.ts — provision step: register the local dev NuGet source and
// the provider's package feed.
//
// Contract: the local dev source always registers; the provider feed
// registers only when identity + credentials + feed_url are all present
// (partial config skips with the skip line, never fails). The stored
// password refreshes on an existing source (token rotation).
// Idempotent: list-check before add; update path for credential refresh.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { toolbox } from "./lib.ts";
import { hasForeignOwnership } from "./ownership.ts";
import { packageFeedConfig, providerSecretToken } from "./provider-seam.ts";
import { providerOrgGet, providerUserGet } from "../../lib/providers/provider-core.ts";

const root = toolbox();
// dotnet_cmd parity: resolve on PATH first, fall back to /usr/bin/dotnet —
// never hardcode, or PATH-stubbed environments (tests, custom installs)
// silently bypass the wrapper.
const dotnet = spawnSync("bash", ["-c", "command -v dotnet || echo /usr/bin/dotnet"], { encoding: "utf8" }).stdout?.trim() || "/usr/bin/dotnet";

// The SDK writes vulnerability-data state under ~/.local/share/NuGet; on a
// container whose ~/.local/share was created root-owned (a root-context
// install at container creation), that write fails EACCES and every restore
// reports NU1900. Create the directory user-owned, and reclaim it when a
// root-context install left it foreign-owned — the node-globals step's
// pnpm/ reclaim is the precedent. A user-owned existing tree is untouched.
{
  const nugetState = join(process.env["HOME"] ?? "", ".local", "share", "NuGet");
  mkdirSync(nugetState, { recursive: true });
  const me = spawnSync("whoami", { encoding: "utf8" }).stdout?.trim() ?? "";
  if (me !== "" && hasForeignOwnership(nugetState, me)) {
    spawnSync("sudo", ["chown", "-R", `${me}:${me}`, nugetState], { stdio: "inherit" });
  }
};

function nuget(args: string[]): { status: number; out: string } {
  const r = spawnSync(dotnet, ["nuget", ...args], { encoding: "utf8" });
  return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

function addNugetSourceIfNotExists(name: string, url: string, username: string, password: string): void {
  const listed = nuget(["list", "source"]);
  if (!listed.out.includes(url)) {
    if (username !== "" && password !== "") {
      nuget(["add", "source", url, "-n", name, "-u", username, "-p", password, "--store-password-in-clear-text"]);
      console.log(`NuGet source ${name} with credentials added.`);
    } else {
      nuget(["add", "source", url, "-n", name]);
      console.log(`NuGet source ${name} added.`);
    }
  } else if (username !== "" && password !== "") {
    // The source exists, but its stored password may predate a token rotation.
    nuget(["update", "source", url, "-n", name, "-u", username, "-p", password, "--store-password-in-clear-text"]);
    console.log(`NuGet source ${name} credentials refreshed.`);
  } else {
    console.log(`NuGet source ${name} already exists.`);
  }
}

// Local dev source: always.
const localNugetDev = join(root, ".debug", "local-nuget-dev");
mkdirSync(localNugetDev, { recursive: true });
addNugetSourceIfNotExists("dev", localNugetDev, "", "");

const override = process.env.NUGET_FEED_URL ?? "";
const feed = packageFeedConfig("nuget", override);
if (!feed.configured) {
  console.log(`Skipping NuGet feed registration (${feed.reason})`);
  console.log("nuget-sources: ok");
  process.exit(0);
}
const feedOrg = providerOrgGet();
const feedUser = providerUserGet();
const feedUrl = feed.url.replace(/\$\{PROVIDER_ORG\}/g, feedOrg).replace(/\$\{PROVIDER_USER\}/g, feedUser);

const token = providerSecretToken();
const username = feed.username ?? feedUser;
if (token !== "" && username !== "" && feedUrl !== "") {
  addNugetSourceIfNotExists(feed.sourceName, feedUrl, username, token);
} else {
  console.log(`Skipping ${feed.sourceName} NuGet feed: identity, credentials, or feed_url not fully configured`);
}
console.log("nuget-sources: ok");
