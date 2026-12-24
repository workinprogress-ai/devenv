// The doctor's stand-in checks, against a temporary toolbox that holds the real guard and fake programs. The live
// check is driven with stub hosts that run the command they are asked for, or only say that they did.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveCheck, liveStandInCheck, standInsCheck, startEnvOf, type DoctorContext } from "../../lib/domain/guard-doctor.ts";
import { standInsDir, syncStandIns } from "../../lib/domain/guard-stand-ins.ts";

const TOOLS = join(import.meta.dirname, "..", "..");
let base: string;
let root: string;
let bin: string;
let path: string;
let savedPath: string | undefined;

const program = (file: string, text = "#!/bin/sh\n"): void => {
  writeFileSync(file, text);
  chmodSync(file, 0o755);
};
const context = (over: Partial<DoctorContext> = {}): DoctorContext => ({
  home: join(base, "home"),
  root,
  env: { HOME: join(base, "home"), PATH: path, DEVENV_TOOLBOX_ROOT: root, DEVENV_IN_TOOL: "1" },
  now: Date.now(),
  callerEnv: {},
  ...over,
});
const setRefuse = (refuse: unknown): void => {
  const file = join(root, "tools/guard/policy.json");
  const policy = JSON.parse(spawnSync("cat", [join(TOOLS, "guard/policy.json")], { encoding: "utf8" }).stdout) as object;
  writeFileSync(file, JSON.stringify({ ...policy, standIns: { refuse } }));
};

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "doctor-stand-ins-")));
  root = join(base, "toolbox");
  bin = join(base, "bin");
  path = `${join(root, "tools/stand-ins")}:${bin}:/usr/bin:/bin`;
  for (const d of [bin, join(base, "home"), join(root, "tools/lib/domain")]) mkdirSync(d, { recursive: true });
  cpSync(join(TOOLS, "guard"), join(root, "tools/guard"), { recursive: true });
  for (const f of ["guard-lock-set.ts", "tier-resolve.ts"]) cpSync(join(TOOLS, "lib/domain", f), join(root, "tools/lib/domain", f));
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  const commands = { git: { tier: "prohibited", layer: "curated" }, gh: { tier: "prohibited", layer: "curated" } };
  writeFileSync(join(root, "tools/guard/tiers.json"), JSON.stringify({ schema: 1, commands }));
  for (const name of ["git", "gh"]) program(join(bin, name));
  syncStandIns(root, path, (change) => change());
  savedPath = process.env["PATH"];
});
afterEach(() => {
  process.env["PATH"] = savedPath;
  rmSync(base, { recursive: true, force: true });
});

describe("the doctor's stand-ins line", () => {
  it("passes when they are in place and refuse the canary, and names the mode", () => {
    setRefuse([]);
    expect(standInsCheck(context())).toEqual({ id: "stand-ins", ok: true, detail: "in place and answering, logging only" });
    setRefuse(["git"]);
    expect(standInsCheck(context()).detail).toContain("refusing git, logging the rest");
    setRefuse("all");
    expect(standInsCheck(context()).detail).toMatch(/refusing$/);
  });

  const dir = (): string => standInsDir(root);
  it.each<[string, () => Partial<DoctorContext> | void, string]>([
    ["the folder is empty", () => rmSync(dir(), { recursive: true }), "there are no stand-ins"],
    ["one is missing", () => rmSync(join(dir(), "gh")), "missing: gh"],
    ["a program was removed", () => rmSync(join(bin, "gh")), "broken or left over: gh"],
    ["a file that is no stand-in is there", () => program(join(dir(), "zzprobe")), "broken or left over: zzprobe"],
    ["a program is found before its stand-in", () => ({ env: { ...context().env, PATH: `${bin}:${path}` } }), "not found first on PATH: gh, git"],
    ["the folder is not on PATH", () => ({ env: { ...context().env, PATH: `${bin}:/usr/bin:/bin` } }), "not found first on PATH: devenv-stand-in-canary, gh, git"],
    ["the caller's session has the tool marker", () => ({ callerEnv: { DEVENV_IN_TOOL: "1" } }), "DEVENV_IN_TOOL is set in the session"],
    ["the check does not answer", () => writeFileSync(join(root, "tools/guard/stand-in-check.ts"), "throw 1"), "was not refused"],
    ["the table cannot be read", () => writeFileSync(join(root, "tools/guard/tiers.json"), "{"), "cannot be checked"],
  ])("warns, and never fails, when %s", (_, breakIt, detail) => {
    const over = breakIt() ?? {};
    const check = standInsCheck(context(over));
    expect(check).toMatchObject({ ok: true, warn: true, detail: expect.stringContaining(detail), fix: expect.any(String) });
  });

  it("has nothing to say when the user switched the guard off, or for a clone", () => {
    mkdirSync(join(base, "home/.config/devenv"), { recursive: true });
    writeFileSync(join(base, "home/.config/devenv/guard-disabled"), "");
    expect(standInsCheck(context())).toEqual({ id: "stand-ins", ok: true, detail: "off by choice, with the guard" });
    mkdirSync(join(root, ".devcontainer"));
    const clone = join(root, "repos/devenv");
    mkdirSync(clone, { recursive: true });
    expect(standInsCheck(context({ root: clone, env: { ...context().env, DEVENV_TOOLBOX_ROOT: clone } }))).toMatchObject({ ok: true, detail: expect.stringContaining("skipped") });
  });

  it("reads the environment a process started with", () => {
    const script = `import { startEnvOf } from ${JSON.stringify(join(TOOLS, "lib/domain/guard-doctor.ts"))}; console.log(startEnvOf(process.ppid).DEVENV_IN_TOOL);`;
    const r = spawnSync("bash", ["-c", 'node --input-type=module -e "$1"; exit $?', "_", script], { encoding: "utf8", env: { PATH: savedPath, DEVENV_IN_TOOL: "leaked" } });
    expect(r.stdout.trim()).toBe("leaked");
    expect(startEnvOf(2 ** 30)).toEqual({});
  });
});

describe("the doctor's live checks and the stand-ins", () => {
  // A host that runs the command out of its prompt, from a process with the host's name, like the real one.
  const HOST = `#!/bin/bash\nc=\${2#*nothing else: }\nCLAUDECODE=1 exec -a claude bash -c "\${c%%. Then stop.*}; true" 2>&1\n`;
  beforeEach(() => {
    program(join(bin, "claude"), HOST);
    symlinkSync(process.execPath, join(bin, "node"));
    process.env["PATH"] = path;
  });

  it("passes when a real call to the canary is refused, and warns when it ran", () => {
    expect(liveStandInCheck("claude")).toMatchObject({ ok: true, detail: expect.stringContaining("was refused by its stand-in") });
    expect(liveStandInCheck("claude")).not.toHaveProperty("warn");
    program(join(bin, "claude"), "#!/bin/sh\necho done\n");
    expect(liveStandInCheck("claude")).toMatchObject({ ok: true, warn: true });
  });

  it("does not take a stand-in's refusal for the hook's", () => {
    setRefuse("all");
    expect(liveCheck("claude")).toMatchObject({ ok: false, detail: expect.stringContaining("the hook is not active in the host") });
  });
});
