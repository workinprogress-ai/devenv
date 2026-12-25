// The setup step that fills tools/stand-ins/, run as a process against a temporary toolbox with fake programs.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseCommand } from "../../guard/parse.ts";
import { prohibitedPathWord } from "../../guard/prohibited-paths.ts";
import { lockTrees, unlockTrees } from "../../lib/domain/guard-lock.ts";
import { syncFailure, syncStandIns } from "../../lib/domain/guard-stand-ins.ts";

const STEPS = join(import.meta.dirname, "..", "..", "ts", "setup-steps");
const CANARY = "devenv-stand-in-canary";
let base: string;
let root: string;
let bin: string;
let dir: string;

const program = (folder: string, name: string): string => {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, name);
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  return file;
};
const prohibited = (layer: string, more: object = {}): object => ({ tier: "prohibited", layer, ...more });
const writeTable = (commands: object): void => {
  unlockTrees(root);
  writeFileSync(join(root, "tools/guard/tiers.json"), JSON.stringify({ schema: 1, commands }));
};
const TABLE = {
  git: prohibited("curated", { "read-only-forms": ["log"] }),
  az: { tier: "mutating", layer: "curated", forms: [{ form: "pipelines", tier: "prohibited" }] },
  helm: prohibited("curated"),
  ls: { tier: "read-only", layer: "curated" },
  "git-wip": prohibited("builtin"),
  "devenv-guard-lock": prohibited("builtin"),
  "ops-tool": prohibited("manifest", { source: "tool.ops" }),
};

function run(step = "guard-stand-ins.ts", env: Record<string, string> = {}): { status: number | null; output: string } {
  const r = spawnSync(process.execPath, [join(STEPS, step)], {
    env: { HOME: base, PATH: `${dir}:${bin}:/usr/bin:/bin`, DEVENV_TOOLBOX_ROOT: root, ...env },
    encoding: "utf8",
  });
  return { status: r.status, output: `${r.stdout}${r.stderr}` };
}
const links = (): string[] => readdirSync(dir).filter((n) => n !== ".paths").sort();
const recorded = (): Record<string, string> =>
  Object.fromEntries(readFileSync(join(dir, ".paths"), "utf8").trim().split("\n").map((l) => l.split("=") as [string, string]));
const writable = (p: string): boolean => (statSync(p).mode & 0o222) !== 0;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "stand-ins-step-")));
  root = join(base, "toolbox");
  bin = join(base, "bin");
  dir = join(root, "tools", "stand-ins");
  mkdirSync(join(root, ".runtime"), { recursive: true });
  program(join(root, "tools/guard"), "stand-in.sh");
  for (const name of ["git", "az", "ls"]) program(bin, name);
  for (const name of ["git-wip", "devenv-guard-lock"]) program(join(root, "tools"), name);
  program(join(root, "repos/tool.ops/.devenv/bin"), "ops-tool");
  writeTable(TABLE);
  lockTrees(root);
});
afterEach(() => {
  unlockTrees(root);
  rmSync(base, { recursive: true, force: true });
});

describe("guard-stand-ins setup step", () => {
  it("links each installed program that has a prohibited form, records where it is, and leaves the folder locked", () => {
    expect(run()).toMatchObject({ status: 0, output: expect.stringContaining("wrote 5 stand-ins") });
    expect(links()).toEqual(["az", CANARY, "git", "git-wip", "ops-tool"]);
    for (const name of links()) expect(readlinkSync(join(dir, name))).toBe("../guard/stand-in.sh");
    expect(recorded()).toEqual({
      az: join(bin, "az"),
      git: join(bin, "git"),
      "git-wip": join(root, "tools/git-wip"),
      "ops-tool": join(root, "repos/tool.ops/.devenv/bin/ops-tool"),
      [CANARY]: expect.stringMatching(/\/true$/),
      node: process.execPath,
    });
    expect(writable(dir)).toBe(false);
    expect(writable(join(dir, ".paths"))).toBe(false);
    expect(existsSync(join(root, ".runtime/guard-lock/writer.lock.d"))).toBe(false);
  });

  it("changes nothing on a second run", () => {
    run();
    const before = lstatSync(dir).mtimeMs;
    expect(run()).toMatchObject({ status: 0, output: expect.stringContaining("unchanged") });
    expect(lstatSync(dir).mtimeMs).toBe(before);
  });

  it("follows the table and the installed programs, and removes what does not belong", () => {
    run();
    unlockTrees(root);
    writeFileSync(join(dir, "zzprobe"), "left over");
    rmSync(join(dir, "git"));
    writeFileSync(join(dir, "git"), "not a link");
    rmSync(join(bin, "az"));
    program(bin, "helm");
    const { "git-wip": _, ...table } = TABLE;
    writeTable(table);
    expect(run().status).toBe(0);
    expect(links()).toEqual([CANARY, "git", "helm", "ops-tool"]);
    expect(readlinkSync(join(dir, "git"))).toBe("../guard/stand-in.sh");
    expect(recorded()).not.toHaveProperty("az");
  });

  it("never records a stand-in as the real program", () => {
    const other = join(base, "other");
    mkdirSync(other);
    symlinkSync(join(root, "tools/guard/stand-in.sh"), join(other, "git"));
    program(join(base, "ws2/stand-ins"), "git");
    run("guard-stand-ins.ts", { PATH: `${other}:${join(base, "ws2/stand-ins")}:${bin}:/usr/bin` });
    expect(recorded()["git"]).toBe(join(bin, "git"));
  });

  it.each([
    ["the table is damaged", () => writeFileSync(join(root, "tools/guard/tiers.json"), "{")],
    ["the script is missing", () => rmSync(join(root, "tools/guard/stand-in.sh"))],
  ])("leaves an empty folder when %s", (_, breakIt) => {
    run();
    unlockTrees(root);
    breakIt();
    expect(run()).toMatchObject({ status: 1, output: expect.stringContaining("no stand-ins") });
    expect(readdirSync(dir)).toEqual([]);
    expect(writable(dir)).toBe(false);
  });

  it("says that the previous stand-ins stay when the folder cannot be opened, and that there are none otherwise", () => {
    const busy = new Error("another writer holds the lock");
    const blocked = (): void => {
      throw busy;
    };
    expect(() => syncStandIns(root, bin, blocked)).toThrow(busy);
    expect(syncFailure(root, busy)).toBe("no stand-ins, every program runs unchecked by them — another writer holds the lock");
    run();
    rmSync(join(bin, "az"));
    expect(() => syncStandIns(root, bin, blocked)).toThrow(busy);
    expect(links()).toContain("az");
    expect(syncFailure(root, busy)).toBe("not updated, the previous stand-ins stay in place — another writer holds the lock");
  });

  it("runs at container start after the table it reads is written, and before the toolbox is locked", () => {
    const startup = readFileSync(join(STEPS, "../../../.devcontainer/startup.sh"), "utf8");
    const steps = [...startup.matchAll(/^DEVENV_TOOLBOX_ROOT=.*setup-steps\/([\w-]+\.ts)" ?(\w*)/gm)].map((m) => `${m[1]} ${m[2]}`.trim());
    const at = (step: string): number => steps.indexOf(step);
    expect(at("guard-snapshot.ts")).toBeGreaterThan(-1);
    expect(at("guard-stand-ins.ts")).toBeGreaterThan(at("guard-snapshot.ts"));
    expect(at("guard-lock.ts final")).toBeGreaterThan(at("guard-stand-ins.ts"));
  });

  it("skips itself for a clone under repos/", () => {
    const clone = join(root, "repos/devenv");
    unlockTrees(root);
    mkdirSync(join(root, ".devcontainer"), { recursive: true });
    mkdirSync(join(clone, "tools/guard"), { recursive: true });
    expect(run("guard-stand-ins.ts", { DEVENV_TOOLBOX_ROOT: clone })).toMatchObject({ status: 0, output: expect.stringContaining("skipped") });
    expect(existsSync(join(clone, "tools/stand-ins"))).toBe(false);
  });
});

describe("guard-open and the stand-ins of the previous container", () => {
  it("removes the ones whose program is gone, before any installer looks for it, and keeps the rest", () => {
    run();
    rmSync(join(bin, "az"));
    expect(run("guard-open.ts")).toMatchObject({ status: 0, output: expect.stringContaining("missing programs: az") });
    expect(links()).toEqual([CANARY, "git", "git-wip", "ops-tool"]);
  });

  it("removes them all when the record of paths is gone", () => {
    run();
    unlockTrees(root);
    rmSync(join(dir, ".paths"));
    expect(run("guard-open.ts").status).toBe(0);
    expect(links()).toEqual([]);
  });
});

describe("the command guard and the folder", () => {
  it("refuses an agent's write to it and lets the folder be read", () => {
    run();
    const world = { startDir: root, realpath: (p: string) => realpathSync(p), env: { HOME: base, DEVENV_TOOLBOX_ROOT: root }, workspaceRoot: root };
    const denied = (command: string): boolean => parseCommand(command).invocations.some((inv) => prohibitedPathWord(inv, world) !== null);
    for (const command of [`rm ${dir}/git`, "rm -r tools/stand-ins", "ln -sf /bin/true tools/stand-ins/git", "echo git=/x > tools/stand-ins/.paths"]) expect(denied(command), command).toBe(true);
    expect(denied("ls -l tools/stand-ins")).toBe(false);
  });
});
