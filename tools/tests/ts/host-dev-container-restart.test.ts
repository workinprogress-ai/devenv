// Tests for .host/host-dev-container-restart.sh against stub podman and docker
// programs. No real container runtime is ever reachable: PATH holds only the
// stubs and the few system tools the script needs.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const SCRIPT = join(REPO, ".host", "host-dev-container-restart.sh");

let tmp: string;
let bin: string;
let checkout: string;
let log: string;

type Fake = { containers?: Record<string, string>; psFails?: boolean; restartFails?: boolean };

// A stub runtime: `ps` lists the ids, `inspect` prints an id's folder label,
// `restart` records the call.
function runtime(name: "podman" | "docker", fake: Fake = {}): void {
  const containers = Object.entries(fake.containers ?? {});
  const file = join(bin, name);
  writeFileSync(
    file,
    [
      "#!/bin/bash",
      'case "$1" in',
      `  ps) ${fake.psFails ? "echo broken >&2; exit 1" : containers.map(([id]) => `echo ${id};`).join(" ") || ":"} ;;`,
      '  inspect) case "${!#}" in',
      ...containers.map(([id, folder]) => `    ${id}) printf '%s\\n' '${folder}' ;;`),
      "    *) exit 1 ;; esac ;;",
      `  restart) echo "${name} restart $2" >> "${log}"; exit ${fake.restartFails ? 1 : 0} ;;`,
      "  *) exit 9 ;;",
      "esac",
      "",
    ].join("\n"),
  );
  chmodSync(file, 0o755);
}

function run(args: string[] = [], env: Record<string, string> = {}): { status: number | null; out: string } {
  const r = spawnSync("/bin/bash", [join(checkout, ".host", "host-dev-container-restart.sh"), ...args], {
    encoding: "utf8",
    env: { PATH: bin, HOME: tmp, ...env },
  });
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

const restarts = (): string => (existsSync(log) ? readFileSync(log, "utf8").trim() : "");

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "host-restart-")));
  bin = join(tmp, "bin");
  checkout = join(tmp, "forks", "devenv");
  log = join(tmp, "restarts.log");
  mkdirSync(bin);
  mkdirSync(join(checkout, ".host"), { recursive: true });
  copyFileSync(SCRIPT, join(checkout, ".host", "host-dev-container-restart.sh"));
  symlinkSync("/usr/bin/dirname", join(bin, "dirname"));
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("host-dev-container-restart", () => {
  it.each(["podman", "docker"] as const)("restarts this checkout's container with %s", (name) => {
    runtime(name, { containers: { aaa: checkout } });
    const r = run();
    expect(r.status, r.out).toBe(0);
    expect(restarts()).toBe(`${name} restart aaa`);
  });

  it("restarts only the exact folder when forks with the same name are running", () => {
    runtime("podman", { containers: { other: "/elsewhere/devenv", mine: checkout, third: "/x/acme-devenv" } });
    const r = run();
    expect(r.status, r.out).toBe(0);
    expect(restarts()).toBe("podman restart mine");
  });

  it("uses the runtime that has the container when both are installed", () => {
    runtime("podman", { containers: { other: "/elsewhere/project" } });
    runtime("docker", { containers: { mine: checkout } });
    const r = run();
    expect(r.status, r.out).toBe(0);
    expect(restarts()).toBe("docker restart mine");
  });

  it("prefers an exact match in docker over a same-named folder in podman", () => {
    runtime("podman", { containers: { other: "/elsewhere/devenv" } });
    runtime("docker", { containers: { mine: checkout } });
    run();
    expect(restarts()).toBe("docker restart mine");
  });

  it("restarts once when docker is an alias for podman", () => {
    runtime("podman", { containers: { mine: checkout } });
    runtime("docker", { containers: { mine: checkout } });
    run();
    expect(restarts()).toBe("podman restart mine");
  });

  it("goes on to docker when podman does not answer", () => {
    runtime("podman", { psFails: true });
    runtime("docker", { containers: { mine: checkout } });
    const r = run();
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("'podman ps' failed");
    expect(restarts()).toBe("docker restart mine");
  });

  it("matches a checkout reached through a symlink", () => {
    const link = join(tmp, "link");
    symlinkSync(checkout, link);
    runtime("podman", { containers: { mine: checkout } });
    const real = checkout;
    checkout = link;
    const r = run();
    checkout = real;
    expect(r.status, r.out).toBe(0);
    expect(restarts()).toBe("podman restart mine");
  });

  it.each(["/mnt/moved/devenv", "C:\\work\\devenv"])("falls back to the folder name: %s", (folder) => {
    runtime("docker", { containers: { mine: folder, other: "/x/acme-devenv" } });
    const r = run();
    expect(r.status, r.out).toBe(0);
    expect(restarts()).toBe("docker restart mine");
  });

  it("never restarts a same-named fork that is another folder on this host", () => {
    const fork = join(tmp, "more-forks", "devenv");
    mkdirSync(fork, { recursive: true });
    runtime("podman", { containers: { other: fork } });
    const r = run();
    expect(r.status).toBe(1);
    expect(r.out).toContain(fork);
    expect(restarts()).toBe("");
  });

  it("matches a container opened through a symlink with another name", () => {
    const link = join(tmp, "my-link");
    symlinkSync(checkout, link);
    runtime("podman", { containers: { mine: link } });
    const r = run();
    expect(r.status, r.out).toBe(0);
    expect(restarts()).toBe("podman restart mine");
  });

  it("restarts nothing when the folder name matches more than one container", () => {
    runtime("podman", { containers: { one: "/a/devenv", two: "/b/devenv" } });
    const r = run();
    expect(r.status).toBe(1);
    expect(r.out).toContain("/a/devenv");
    expect(r.out).toContain("/b/devenv");
    expect(r.out).toContain("podman restart <id>");
    expect(restarts()).toBe("");
  });

  it("restarts nothing when no container matches, and lists the running ones", () => {
    runtime("podman", { containers: { other: "/x/acme-devenv" } });
    const r = run();
    expect(r.status).toBe(1);
    expect(r.out).toContain("no running dev container");
    expect(r.out).toContain("/x/acme-devenv");
    expect(restarts()).toBe("");
  });

  it("says so when neither runtime is installed", () => {
    const r = run();
    expect(r.status).toBe(1);
    expect(r.out).toContain("neither podman nor docker");
  });

  it("fails when the restart fails", () => {
    runtime("podman", { containers: { mine: checkout }, restartFails: true });
    const r = run();
    expect(r.status).not.toBe(0);
    expect(r.out).not.toContain("Done.");
  });

  it("refuses to run inside the dev container", () => {
    runtime("docker", { containers: { mine: checkout } });
    const r = run([], { DEVCONTAINER: "true" });
    expect(r.status).toBe(1);
    expect(r.out).toContain("on the host");
    expect(restarts()).toBe("");
  });

  it("prints help without restarting, and rejects unknown options", () => {
    runtime("docker", { containers: { mine: checkout } });
    expect(run(["--help"]).status).toBe(0);
    expect(run(["--nope"]).status).toBe(2);
    expect(restarts()).toBe("");
  });
});
