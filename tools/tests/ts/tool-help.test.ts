// Every workspace tool's --help is the one sanctioned runtime lookup of its call shape, so it is proven
// here instead of trusted: each depth-1 entry stub runs with --help in a throwaway fixture directory, with
// recording stubs for the backend programs first on PATH and the home and state folders redirected into
// the fixture. A tool is never run bare, which would do its work. The tool list is the entry points the
// depth-1 stubs are generated from (tools/ts/*.ts, internal underscore-prefixed ones excepted, plus the test
// runner's own entry), not the stubs themselves, which a clean checkout does not have; a new tool is covered
// without editing this file.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const TOOLS = join(import.meta.dirname, "..", "..");
const RECORDER = join(import.meta.dirname, "..", "fixtures", "tool-help-backends", "record-and-exit");

/** Programs a tool may call out to. Each is replaced by the recorder for the run. */
const BACKENDS = ["git", "gh", "az", "kubectl", "docker", "dotnet", "curl", "mongosh", "npm", "pnpm"];

/** Environment variables every agent must be able to learn about from --help. A tool that reads one names it. */
const SHARED_ENV = ["DEVENV_REPO"];

interface Entry {
  name: string;
  runner: string;
  script: string;
}
const entries: Entry[] = [
  ...readdirSync(join(TOOLS, "ts"), { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.name.startsWith("_"))
    .map((e) => ({ name: e.name.slice(0, -3), runner: "node", script: join(TOOLS, "ts", e.name) })),
  { name: "run-devenv-tests", runner: "bash", script: join(TOOLS, "tests", "run-devenv-tests.sh") },
].sort((a, b) => a.name.localeCompare(b.name));

let fixture: string;
let record: string;
let env: NodeJS.ProcessEnv;

beforeAll(() => {
  fixture = mkdtempSync(join(tmpdir(), "tool-help-"));
  const bin = join(fixture, "bin");
  const home = join(fixture, "home");
  mkdirSync(bin);
  mkdirSync(join(fixture, "work"));
  for (const d of ["config", "data", "state", "cache"]) mkdirSync(join(home, d), { recursive: true });
  for (const name of BACKENDS) symlinkSync(RECORDER, join(bin, name));
  chmodSync(RECORDER, 0o755);
  record = join(fixture, "backend-calls.log");
  writeFileSync(record, "");
  // node and the shell stay reachable behind the recorders; nothing else of the host's PATH does.
  const hostTools = join(fixture, "host");
  mkdirSync(hostTools);
  for (const name of ["node", "bash", "sh", "env", "dirname", "basename", "cat", "printf"]) {
    const found = (process.env["PATH"] ?? "").split(delimiter).map((d) => join(d, name)).find((p) => existsSync(p));
    if (found !== undefined) symlinkSync(found, join(hostTools, name));
  }
  env = {
    PATH: `${bin}${delimiter}${hostTools}`,
    HOME: home,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_CACHE_HOME: join(home, "cache"),
    TMPDIR: join(fixture, "work"),
    DEVENV_HELP_TEST_RECORD: record,
    LANG: "C.UTF-8",
  };
});

afterAll(() => rmSync(fixture, { recursive: true, force: true }));

/** Where each shared variable is read on a tool's behalf: a tool that calls one of these resolvers reads the
 *  variable without naming it, so its own source is not enough to tell. */
const READ_THROUGH: Record<string, RegExp> = { DEVENV_REPO: /\b(?:providerRepoTarget|requireRepoTarget|checkTargetRepo)\b/ };

/** The name of every shared environment variable the tool reads, in its own source or through a shared module. */
function sharedEnvRead(entry: Entry): string[] {
  const source = readFileSync(entry.script, "utf8");
  return SHARED_ENV.filter((name) => source.includes(name) || READ_THROUGH[name]?.test(source) === true);
}

describe("workspace tools: --help is side-effect free and complete", () => {
  it("covers the tools folder", () => {
    expect(entries.length).toBeGreaterThan(100);
  });

  for (const entry of entries) {
    const stub = entry.name;
    it(stub, () => {
      writeFileSync(record, "");
      const r = spawnSync(entry.runner, [entry.script, "--help"], { cwd: join(fixture, "work"), env, encoding: "utf8", timeout: 20_000, input: "" });
      const text = `${r.stdout}${r.stderr}`;
      const problems: string[] = [];
      if (r.status !== 0) problems.push(`exited ${String(r.status)} (${r.error?.message ?? text.split("\n")[0]})`);
      if (!/^\s*usage\b/im.test(text)) problems.push("no usage line");
      if (text.includes(`${stub}.ts`)) problems.push(`names itself ${stub}.ts: an agent must call ${stub}`);
      const calls = readFileSync(record, "utf8").trim();
      if (calls !== "") problems.push(`reached a backend: ${calls.split("\n")[0]}`);
      for (const name of sharedEnvRead(entry)) if (!text.includes(name)) problems.push(`reads ${name} but --help does not name it`);
      expect(problems.join("; "), stub).toBe("");
    }, 30_000);
  }
});
