// The user's personal startup and bootstrap hooks live under .runtime/user-custom/, so .devcontainer/ is never written
// to. Both add-* tools run in a temp DEVENV_ROOT; nothing real is touched.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { rmrf, runTool, tmpDir } from "./harness/index.ts";
import { userCustomBootstrap, userCustomDir, userCustomStartup } from "../../lib/core/user-custom.ts";

let root = "";
beforeEach(() => {
  root = tmpDir("user-custom");
});
afterEach(() => rmrf(root));

describe("user-custom paths", () => {
  it("puts both hooks in .runtime/user-custom under the toolbox root", () => {
    expect(userCustomDir("/box")).toBe("/box/.runtime/user-custom");
    expect(userCustomStartup("/box")).toBe("/box/.runtime/user-custom/user-custom-startup.sh");
    expect(userCustomBootstrap("/box")).toBe("/box/.runtime/user-custom/user-custom-bootstrap.sh");
  });
});

describe("devenv-add-custom-startup", () => {
  it("creates the startup hook under .runtime/user-custom and leaves .devcontainer alone", () => {
    const r = runTool("devenv-add-custom-startup", ["echo hello"], { env: { DEVENV_ROOT: root } });
    expect(r.status).toBe(0);
    const file = userCustomStartup(root);
    expect(readFileSync(file, "utf8")).toContain("echo hello");
    expect(statSync(file).mode & 0o111).not.toBe(0);
    expect(existsSync(join(root, ".devcontainer"))).toBe(false);
  });
});

describe("devenv-add-custom-bootstrap", () => {
  it("creates the bootstrap hook under .runtime/user-custom and leaves .devcontainer alone", () => {
    const r = runTool("devenv-add-custom-bootstrap", ["echo hello"], { env: { DEVENV_ROOT: root } });
    expect(r.status).toBe(0);
    const file = userCustomBootstrap(root);
    expect(readFileSync(file, "utf8")).toContain("echo hello");
    expect(statSync(file).mode & 0o111).not.toBe(0);
    expect(existsSync(join(root, ".devcontainer"))).toBe(false);
  });
});
