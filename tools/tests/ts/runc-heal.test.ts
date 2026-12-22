// Behaviour of .devcontainer/runc-heal.sh, which clears dead /dev bind mounts and acts as the nested Docker's
// OCI runtime. Every run uses a fixture mountinfo, a scratch device folder, a stubbed `umount` and a fake runc,
// so nothing outside the temp directory is mounted, unmounted or removed.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALLS_LOG_NAME, pathWithStubs, REPO_ROOT, rmrf, stubCli, tmpDir } from "./harness/index.ts";

const SCRIPT = join(REPO_ROOT, ".devcontainer", "runc-heal.sh");

let dir = "";
let devDir = "";
let mountinfo = "";
let runcLog = "";
let heal: (args: string[], extra?: Record<string, string>, input?: string) => { status: number | null; stdout: string; stderr: string };

// One mountinfo line: a bind mount of a host devtmpfs node, optionally deleted on the host.
const line = (id: number, name: string, deleted: boolean, mountPoint = join(devDir, name)): string =>
  `${id} 3663 0:7 /${name}${deleted ? "//deleted" : ""} ${mountPoint} rw,nosuid,noexec,relatime master:2 - devtmpfs udev rw,size=29802012k,mode=755`;

const writeMountinfo = (...lines: string[]): void => writeFileSync(mountinfo, lines.join("\n") + "\n");
const umountCalls = (): string[] => {
  const log = join(dir, CALLS_LOG_NAME);
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("umount ")).map((l) => l.slice(7)) : [];
};

beforeEach(() => {
  dir = tmpDir("runc-heal");
  devDir = join(dir, "dev");
  mkdirSync(devDir, { recursive: true });
  mountinfo = join(dir, "mountinfo");
  runcLog = join(dir, "runc-argv.log");
  // umount succeeds unless the path ends in "-busy"; every call is logged.
  stubCli(dir, "umount", ["#!/usr/bin/env bash", `printf 'umount %s\\n' "$*" >> "${join(dir, CALLS_LOG_NAME)}"`, 'case "$1" in *-busy) exit 32 ;; esac', "exit 0"].join("\n"));
  // The fake runc records each argument in brackets, then exits with FAKE_RUNC_EXIT (default 0).
  stubCli(dir, "fake-runc", ["#!/usr/bin/env bash", `for a in "$@"; do printf '[%s]' "$a" >> "${runcLog}"; done; printf '\\n' >> "${runcLog}"`, '[ -n "${FAKE_RUNC_STDIN:-}" ] && cat > "$FAKE_RUNC_STDIN"', '[ -n "${FAKE_RUNC_CWD:-}" ] && pwd > "$FAKE_RUNC_CWD"', 'echo "runc-stdout"', 'echo "runc-stderr" >&2', 'exit "${FAKE_RUNC_EXIT:-0}"'].join("\n"));
  heal = (args, extra = {}, input = "") => {
    const r = spawnSync("bash", [SCRIPT, ...args], {
      encoding: "utf8",
      input,
      timeout: 20_000,
      env: {
        ...process.env,
        PATH: pathWithStubs(dir),
        RUNC_HEAL_MOUNTINFO: mountinfo,
        RUNC_HEAL_RUNC: join(dir, "fake-runc"),
        RUNC_HEAL_LOG: join(dir, "heal.log"),
        RUNC_HEAL_LOCK: join(dir, "heal.lock"),
        RUNC_HEAL_LOCK_WAIT: "1",
        RUNC_HEAL_DEV: devDir,
        ...extra,
      },
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
});

afterEach(() => rmrf(dir));

describe("runc-heal.sh file", () => {
  it("is executable", () => {
    expect(statSync(SCRIPT).mode & 0o111).toBeGreaterThan(0);
  });
});

describe("--check", () => {
  it("lists only dead mounts under the device folder and exits 1", () => {
    writeMountinfo(line(1, "hidraw0", false), line(2, "hidraw7", true), line(3, "event26", true), `9 1 0:50 /x//deleted ${join(dir, "elsewhere")} rw - tmpfs t rw`);
    const r = heal(["--check"]);
    expect(r.status).toBe(1);
    expect(r.stdout.trim().split("\n")).toEqual([join(devDir, "hidraw7"), join(devDir, "event26")]);
    expect(umountCalls()).toEqual([]);
  });

  it("prints nothing and exits 0 when no mount is dead", () => {
    writeMountinfo(line(1, "hidraw0", false));
    const r = heal(["--check"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("treats a missing mountinfo as nothing dead", () => {
    expect(heal(["--check"]).status).toBe(0);
  });
});

describe("--heal", () => {
  it("unmounts each dead mount and removes its placeholder file", () => {
    const a = join(devDir, "hidraw7");
    writeFileSync(a, "");
    writeMountinfo(line(1, "hidraw0", false), line(2, "hidraw7", true));
    // After a successful umount the dead entry no longer appears in mountinfo.
    stubCli(dir, "umount", ["#!/usr/bin/env bash", `printf 'umount %s\\n' "$*" >> "${join(dir, CALLS_LOG_NAME)}"`, `printf '%s\\n' '${line(1, "hidraw0", false)}' > "${mountinfo}"`, "exit 0"].join("\n"));
    const r = heal(["--heal"]);
    expect(r.status).toBe(0);
    expect(umountCalls()).toEqual([a]);
    expect(existsSync(a)).toBe(false);
    expect(r.stdout).toContain(`healed ${a}`);
  });

  it("keeps the placeholder of a mount it could not unmount, and exits 1", () => {
    const busy = join(devDir, "event-busy");
    writeFileSync(busy, "");
    writeMountinfo(line(1, "event-busy", true));
    const r = heal(["--heal"]);
    expect(r.status).toBe(1);
    expect(existsSync(busy)).toBe(true);
    expect(r.stdout).toContain(`could not unmount ${busy}`);
  });

  it("does nothing when no mount is dead", () => {
    writeMountinfo(line(1, "hidraw0", false));
    expect(heal(["--heal"]).status).toBe(0);
    expect(umountCalls()).toEqual([]);
  });
});

describe("--heal placeholder guard", () => {
  it("leaves a directory and a symlink alone where a placeholder would be", () => {
    const folder = join(devDir, "dir-node");
    const target = join(dir, "link-target");
    const link = join(devDir, "link-node");
    mkdirSync(folder);
    writeFileSync(target, "");
    symlinkSync(target, link);
    writeMountinfo(line(1, "dir-node", true), line(2, "link-node", true));
    heal(["--heal"]);
    expect(umountCalls()).toEqual([folder, link]);
    expect(statSync(folder).isDirectory()).toBe(true);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(true);
  });
});

describe("runtime mode", () => {
  const dead = (): void => writeMountinfo(line(1, "hidraw7", true));

  it("heals before create, then runs runc with the arguments unchanged and passes its output and exit code through", () => {
    dead();
    const args = ["--root", "/run/docker/runtime-runc/moby", "--log", "/x/log.json", "--log-format", "json", "create", "--bundle", "/b", "--pid-file", "/p", "abc123"];
    const r = heal(args, { FAKE_RUNC_EXIT: "7" });
    expect(r.status).toBe(7);
    expect(r.stdout).toBe("runc-stdout\n");
    expect(r.stderr).toBe("runc-stderr\n");
    expect(umountCalls()).toEqual([join(devDir, "hidraw7")]);
    expect(readFileSync(runcLog, "utf8")).toBe(args.map((a) => `[${a}]`).join("") + "\n");
  });

  it("heals before run", () => {
    dead();
    heal(["run", "abc123"]);
    expect(umountCalls()).toHaveLength(1);
  });

  it.each([["start", "abc"], ["state", "abc"], ["kill", "abc", "9"], ["delete", "abc"], ["--version"], ["list"]])("passes %s straight through without healing", (...args) => {
    dead();
    const r = heal(args);
    expect(r.status).toBe(0);
    expect(umountCalls()).toEqual([]);
    expect(readFileSync(runcLog, "utf8")).toBe(args.map((a) => `[${a}]`).join("") + "\n");
  });

  it("does not mistake a global flag value named create for the subcommand", () => {
    dead();
    heal(["--root", "create", "state", "abc"]);
    expect(umountCalls()).toEqual([]);
  });

  it("still runs runc when healing fails", () => {
    writeMountinfo(line(1, "event-busy", true));
    const r = heal(["create", "abc"]);
    expect(r.status).toBe(0);
    expect(readFileSync(runcLog, "utf8")).toBe("[create][abc]\n");
  });

  it("still runs runc when the lock file cannot be opened", () => {
    dead();
    const r = heal(["create", "abc"], { RUNC_HEAL_LOCK: join(dir, "no-such-folder", "heal.lock") });
    expect(r.status).toBe(0);
    expect(umountCalls()).toHaveLength(1);
    expect(readFileSync(runcLog, "utf8")).toBe("[create][abc]\n");
  });

  it("still runs runc when the log cannot be written", () => {
    dead();
    const r = heal(["create", "abc"], { RUNC_HEAL_LOG: join(dir, "no-such-folder", "heal.log") });
    expect(r.status).toBe(0);
    expect(readFileSync(runcLog, "utf8")).toBe("[create][abc]\n");
  });

  it("returns at once, passing the arguments through, when a value-taking global flag comes last", () => {
    dead();
    const r = heal(["--root"]);
    expect(r.status).toBe(0);
    expect(umountCalls()).toEqual([]);
    expect(readFileSync(runcLog, "utf8")).toBe("[--root]\n");
  });

  it("recognises create after a global flag written with =", () => {
    dead();
    heal(["--root=/x", "create", "abc"]);
    expect(umountCalls()).toHaveLength(1);
    expect(readFileSync(runcLog, "utf8")).toBe("[--root=/x][create][abc]\n");
  });

  it("does not heal for another subcommand after a global flag written with =", () => {
    dead();
    heal(["--root=/x", "state", "abc"]);
    expect(umountCalls()).toEqual([]);
  });

  it("passes an empty argument through unchanged", () => {
    dead();
    heal(["state", ""]);
    expect(readFileSync(runcLog, "utf8")).toBe("[state][]\n");
  });

  it("passes stdin and the working directory through to runc after healing", () => {
    dead();
    const stdinFile = join(dir, "stdin.out");
    const cwdFile = join(dir, "cwd.out");
    const r = heal(["create", "abc"], { FAKE_RUNC_STDIN: stdinFile, FAKE_RUNC_CWD: cwdFile }, "payload-from-containerd");
    expect(r.status).toBe(0);
    expect(readFileSync(stdinFile, "utf8")).toBe("payload-from-containerd");
    expect(readFileSync(cwdFile, "utf8").trim()).toBe(process.cwd());
  });

  it("gives up on an unmount that hangs and still runs runc", () => {
    stubCli(dir, "umount", ["#!/usr/bin/env bash", "sleep 30"].join("\n"));
    writeMountinfo(line(1, "hidraw7", true));
    const started = Date.now();
    const r = heal(["create", "abc"], { RUNC_HEAL_UMOUNT_TIMEOUT: "1" });
    expect(r.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(readFileSync(runcLog, "utf8")).toBe("[create][abc]\n");
    expect(readFileSync(join(dir, "heal.log"), "utf8")).toContain("timed out; giving up");
  });

  it("kills an unmount that ignores TERM and gives up on the remaining mounts after that timeout", () => {
    stubCli(dir, "umount", ["#!/usr/bin/env bash", `printf 'umount %s\\n' "$*" >> "${join(dir, CALLS_LOG_NAME)}"`, 'trap "" TERM', "exec sleep 30"].join("\n"));
    writeMountinfo(line(1, "hidraw7", true), line(2, "event26", true), line(3, "event27", true));
    const started = Date.now();
    const r = heal(["create", "abc"], { RUNC_HEAL_UMOUNT_TIMEOUT: "1" });
    expect(r.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(umountCalls()).toEqual([join(devDir, "hidraw7")]);
    expect(readFileSync(join(dir, "heal.log"), "utf8")).toContain("timed out; giving up");
    expect(readFileSync(runcLog, "utf8")).toBe("[create][abc]\n");
  });

  it("writes nothing of its own to stdout or stderr when it heals", () => {
    dead();
    const r = heal(["create", "abc"]);
    expect(r.stdout).toBe("runc-stdout\n");
    expect(r.stderr).toBe("runc-stderr\n");
  });
});
