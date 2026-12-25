// The stand-in: what runs in place of a program with a prohibited form. Every program here is a fake
// that reports how it was started, the environment is built from nothing, and the agent hosts are
// processes that carry a host's name, so no test depends on the session it runs in.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const TOOLS = join(import.meta.dirname, "..", "..");
let base: string; // everything below
let ws: string; // the workspace the copied guard protects
let standIns: string;
let bin: string; // the fake programs
let config: string;
let policyText: string;
let tiersText: string;

const inWs = (...p: string[]): string => join(ws, ...p);
const writeExecutable = (file: string, text: string): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, 0o755);
};
const setRefuse = (refuse: unknown): void => writeFileSync(inWs("tools/guard/policy.json"), JSON.stringify({ ...JSON.parse(policyText), standIns: { refuse } }));
const recordPaths = (paths: Record<string, string>): void =>
  writeFileSync(join(standIns, ".paths"), Object.entries(paths).map(([k, v]) => `${k}=${v}\n`).join(""));

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "stand-in-")));
  ws = join(base, "ws");
  bin = join(base, "bin");
  standIns = inWs("tools/stand-ins");
  config = join(base, "config");
  for (const d of [bin, standIns, inWs("repos/x"), join(base, "elsewhere"), join(config, "devenv")]) mkdirSync(d, { recursive: true });
  cpSync(join(TOOLS, "guard"), inWs("tools/guard"), { recursive: true });
  for (const f of ["guard-lock-set.ts", "tier-resolve.ts"]) cpSync(join(TOOLS, "lib/domain", f), inWs("tools/lib/domain", f));
  writeFileSync(inWs("package.json"), JSON.stringify({ type: "module" }));
  policyText = readFileSync(inWs("tools/guard/policy.json"), "utf8");
  tiersText = readFileSync(inWs("tools/guard/tiers.json"), "utf8");

  const fake = `#!/bin/sh\nprintf 'REAL %s' "\${0##*/}"\nfor a; do printf ' [%s]' "$a"; done\necho\nexit "\${FAKE_EXIT:-0}"\n`;
  for (const name of ["git", "gh", "kubectl", "devenv-stand-in-canary"]) {
    writeExecutable(join(bin, name), fake);
    symlinkSync("../guard/stand-in.sh", join(standIns, name));
  }
  writeExecutable(join(bin, "script.sh"), "#!/bin/bash\ngit commit -m x\n");
  writeExecutable(join(bin, "tool.cjs"), "#!/usr/bin/env node\nrequire('node:child_process').execFileSync('git', ['commit', '-m', 'x'], { stdio: 'inherit' });\n");
  writeExecutable(join(bin, "tool-shell.cjs"), "#!/usr/bin/env node\nrequire('node:child_process').execSync('git commit -m x; true', { stdio: 'inherit' });\n");
  writeFileSync(join(base, "shellIntegration-bash.sh"), "");
  symlinkSync(process.execPath, join(bin, "node"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));
beforeEach(() => {
  setRefuse("all");
  writeFileSync(inWs("tools/guard/tiers.json"), tiersText);
  recordPaths({ node: process.execPath, git: join(bin, "git"), gh: join(bin, "gh"), kubectl: join(bin, "kubectl"), "devenv-stand-in-canary": join(bin, "devenv-stand-in-canary") });
  rmSync(join(config, "devenv/guard-disabled"), { force: true });
  rmSync(join(base, "state"), { recursive: true, force: true });
});

interface Result { status: number | null; stdout: string; stderr: string }
interface Options { env?: Record<string, string>; cwd?: string; host?: string; input?: string }

/** Run a command line the way an agent's host does: from a process named after the host. */
function typed(line: string, { env = {}, cwd = inWs("repos/x"), host = "claude", input = "" }: Options = {}): Result {
  const r = spawnSync("/bin/bash", ["-c", `${line}\nexit $?`], {
    argv0: host,
    cwd,
    input,
    encoding: "utf8",
    env: { PATH: `${standIns}:${bin}:/usr/bin:/bin`, HOME: join(base, "home"), XDG_CONFIG_HOME: config, XDG_STATE_HOME: join(base, "state"), CLAUDECODE: "1", ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const REFUSED = { status: 126, stdout: "" };
const ran = (out: string): Partial<Result> => ({ status: 0, stdout: `${out}\n`, stderr: "" });
const COMMIT = "git commit -m x";
const COMMIT_RAN = ran("REAL git [commit] [-m] [x]");

describe("stand-in: what is refused", () => {
  it("refuses a prohibited form, with the guard's own reason on stderr", () => {
    const r = typed(COMMIT);
    expect(r).toMatchObject(REFUSED);
    expect(r.stderr).toContain("is not available to agents in this workspace");
    expect(r.stderr.trimEnd()).toMatch(/\(Refused by the command stand-in\.\)$/);
  });

  it("runs an allowed form of the same program with its arguments, input and exit code", () => {
    expect(typed(`git log '--format=%h %s' '' '*'`)).toEqual(ran("REAL git [log] [--format=%h %s] [] [*]"));
    expect(typed("git log", { env: { FAKE_EXIT: "42" } }).status).toBe(42);
    writeExecutable(join(base, "reads/git"), "#!/bin/sh\ncat\n");
    expect(typed("git log", { input: "a\nb", env: { PATH: `${standIns}:${join(base, "reads")}:/usr/bin:/bin` } }).stdout).toBe("a\nb");
  });

  it("passes the environment on unchanged and does not run BASH_ENV", () => {
    writeExecutable(join(base, "prints-env/git"), "#!/usr/bin/env node\nconst { _, ...env } = process.env;\nconsole.log(JSON.stringify(env));\n");
    writeFileSync(join(base, "bash-env"), "echo BASH_ENV ran >&2\n");
    const env = { PATH: `${standIns}:${join(base, "prints-env")}:${bin}:/usr/bin:/bin`, NODE_OPTIONS: "--no-warnings", FOO: "a\nb", name: "web", folder: "infra", found: "yes", path: "p", dir: "d", REFUSED: "r" };
    const direct = JSON.parse(typed(`${join(base, "prints-env/git")} log`, { env }).stdout);
    const { DEVENV_STAND_IN, ...received } = JSON.parse(typed("git log", { env }).stdout);
    expect(received).toEqual(direct);
    expect(DEVENV_STAND_IN).toMatch(/^\d+ 0 \/.*\/prints-env\/git$/);
    expect(typed(`BASH_ENV=${join(base, "bash-env")} git log`).stderr).toBe("");
  });

  it("checks a command whatever Node options the session has set", () => {
    expect(typed(COMMIT, { env: { NODE_OPTIONS: "--require /missing.cjs" } })).toMatchObject(REFUSED);
  });

  it("refuses only the programs the policy names, and the canary always", () => {
    const canary = "devenv-stand-in-canary";
    setRefuse([]);
    expect(typed(COMMIT)).toEqual(COMMIT_RAN);
    expect(typed(canary)).toMatchObject(REFUSED);
    setRefuse(["git"]);
    expect(typed(COMMIT)).toMatchObject(REFUSED);
    expect(typed("gh pr merge 1")).toEqual(ran("REAL gh [pr] [merge] [1]"));
    setRefuse("all");
    expect(typed("gh pr merge 1")).toMatchObject(REFUSED);
    expect(typed(canary, { env: { CLAUDECODE: "" } })).toEqual(ran(`REAL ${canary}`));
  });

  it("runs a commit in a repository outside the workspace, and follows -C back in", () => {
    const cwd = join(base, "elsewhere");
    expect(typed(COMMIT, { cwd })).toEqual(COMMIT_RAN);
    expect(typed(`git -C ${inWs("repos/x")} commit -m x`, { cwd })).toMatchObject(REFUSED);
    expect(typed(`GIT_DIR=${inWs(".git")} ${COMMIT}`, { cwd })).toMatchObject(REFUSED);
  });
});

describe("stand-in: changes that apply at once", () => {
  it("a grant opens the command, and its removal closes it", () => {
    const merge = "gh pr merge 1";
    expect(typed(merge)).toMatchObject(REFUSED);
    mkdirSync(join(base, "state/devenv"), { recursive: true });
    const file = join(base, "state/devenv/guard-grants.json");
    writeFileSync(file, JSON.stringify({ schema: 1, grants: [{ unit: "gh", expiresAt: Date.now() + 600_000 }] }));
    expect(typed(merge)).toEqual(ran("REAL gh [pr] [merge] [1]"));
    rmSync(file);
    expect(typed(merge)).toMatchObject(REFUSED);
  });

  it("a changed table changes the answer", () => {
    const table = JSON.parse(tiersText);
    table.commands.git = { tier: "mutating", layer: "curated" };
    writeFileSync(inWs("tools/guard/tiers.json"), JSON.stringify(table));
    expect(typed(COMMIT)).toEqual(COMMIT_RAN);
  });

  it("the guard switched off runs everything", () => {
    writeFileSync(join(config, "devenv/guard-disabled"), "");
    expect(typed(COMMIT)).toEqual(COMMIT_RAN);
    mkdirSync(join(base, "home/.config/devenv"), { recursive: true });
    expect(typed(COMMIT, { env: { XDG_CONFIG_HOME: "" } })).toMatchObject(REFUSED);
    writeFileSync(join(base, "home/.config/devenv/guard-disabled"), "");
    expect(typed(COMMIT, { env: { XDG_CONFIG_HOME: "" } })).toEqual(COMMIT_RAN);
  });
});

describe("stand-in: whose command it is", () => {
  it.each(["CLAUDECODE", "COPILOT_AGENT", "COPILOT_AGENT_SESSION_ID"])("%s marks an agent session", (name) => {
    expect(typed(COMMIT, { env: { CLAUDECODE: "", [name]: "1" } })).toMatchObject(REFUSED);
  });

  it("runs without an agent session, for a host's own calls, and inside a devenv tool", () => {
    expect(typed(COMMIT, { env: { CLAUDECODE: "" } })).toEqual(COMMIT_RAN);
    expect(typed(COMMIT, { env: { CLAUDECODE: "", AI_AGENT: "1" } })).toEqual(COMMIT_RAN);
    expect(typed(COMMIT, { env: { DEVENV_IN_TOOL: "1" } })).toEqual(COMMIT_RAN);
  });

  const HOSTS = [
    "claude",
    "/home/vscode/.vscode-server/extensions/anthropic.claude-code-2.1.357-linux-x64/resources/native-binary/claude",
    "/usr/local/share/nvm/versions/node/v24.18.0/lib/node_modules/@github/copilot/node_modules/@github/copilot-linux-x64/copilot",
    "/vscode/vscode-server/bin/linux-x64/0/node_modules/@microsoft/copilot-sdk-linux-x64/prebuilds/linux-x64/copilot-runtime",
  ];
  // Commands as the hosts were recorded to start them; `; true` keeps a shell from replacing itself.
  const TYPED: [string, string][] = [
    ["directly", COMMIT],
    ["in the host's shell", `/bin/bash -c 'source /dev/null 2>/dev/null || true && eval "${COMMIT}"; exit $?'`],
    ["in the host's shell without start files", `/bin/bash --norc --noprofile -c '${COMMIT}; exit $?'`],
    ["in a second shell", `/bin/bash -c "bash -c '${COMMIT}; exit \\$?'; exit \\$?"`],
    ["from a here-document", `/bin/bash -c "bash <<'EOT'\n${COMMIT}\nexit \\$?\nEOT\nexit \\$?"`],
    ["through timeout", `timeout 20 ${COMMIT}`],
    ["through env, nice and nohup", `env A=1 nice nohup ${COMMIT}`],
    ["in a shell with options", `bash -e -o pipefail -c '${COMMIT}; exit $?'`],
    ["in a shell that reads standard input", `echo '${COMMIT}; exit $?' | bash -eo pipefail -s arg`],
  ];
  for (const host of HOSTS) {
    it.each(TYPED)(`refuses a command typed under ${host.replace(/.*\//, "…/")} %s`, (_, line) => {
      expect(typed(line, { host })).toMatchObject(REFUSED);
    });
  }

  it("refuses through xargs, which reports a failure of its own", () => {
    const r = typed(`echo x | xargs ${COMMIT}`);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("is not available to agents");
  });

  it("refuses in the shell of a VS Code terminal, whatever started it", () => {
    const line = `/usr/bin/bash --init-file ${join(base, "shellIntegration-bash.sh")}`;
    expect(typed(line, { host: "node", input: `${COMMIT}\nexit $?\n` })).toMatchObject(REFUSED);
    expect(typed(line, { host: "node", input: `bash -c '${COMMIT}; exit $?'\nexit $?\n` })).toMatchObject(REFUSED);
  });

  it.each([
    ["a script", () => join(bin, "script.sh")],
    ["bash and a script", () => `bash ${join(bin, "script.sh")}`],
    ["bash -e and a script", () => `bash -e ${join(bin, "script.sh")}`],
    ["bash, an option with a value and a script", () => `bash -eo pipefail +x ${join(bin, "script.sh")}`],
    ["bash -- and a script", () => `bash -- ${join(bin, "script.sh")}`],
    ["a script in a second shell", () => `bash -c '${join(bin, "script.sh")}; exit $?'`],
    ["a Node program", () => join(bin, "tool.cjs")],
    ["a Node program that uses a shell", () => join(bin, "tool-shell.cjs")],
  ])("runs a command that %s starts", (_, line) => {
    expect(typed(line())).toEqual(COMMIT_RAN);
  });

  describe("a script that leaves no process of its own", () => {
    const wrap = (name: string, text: string): string => {
      writeExecutable(join(bin, name), text);
      return join(bin, name);
    };
    const inShell = (command: string): string => `/bin/bash -c 'eval "${command}"; exit $?'`;
    const SCRIPTS: [string, () => string][] = [
      ["ends in exec", () => wrap("ends-in-exec", `#!/bin/bash\nexec ${COMMIT}\n`)],
      ["has no #! line", () => wrap("no-interpreter", `${COMMIT}\n`)],
      ["is read with source", () => `source ${wrap("sourced", `${COMMIT}\n`)}`],
    ];

    it.each(SCRIPTS)("runs its command when it %s", (_, line) => {
      expect(typed(inShell(line()))).toEqual(COMMIT_RAN);
      expect(typed(`bash -c '${inShell(line()).replaceAll("'", `'"'"'`)}; exit $?'`)).toEqual(COMMIT_RAN);
    });

    it("is taken for the agent's when the agent's text names the program too, or when there is no text", () => {
      const script = wrap("ends-in-exec", `#!/bin/bash\nexec ${COMMIT}\n`);
      expect(typed(inShell(`git log >/dev/null; ${script}`))).toMatchObject(REFUSED);
      expect(typed(script)).toMatchObject(REFUSED);
    });

    it("does not take a longer word in the text for the program's name", () => {
      const dir = join(base, "gitops");
      writeExecutable(join(dir, "deploy"), `#!/bin/bash\nexec ${COMMIT}\n`);
      expect(typed(inShell(`cat .gitignore 2>/dev/null; ${dir}/deploy`))).toEqual(COMMIT_RAN);
      for (const line of ["(git commit -m x)", "true;git commit -m x", "command git commit -m x"]) {
        expect(typed(inShell(line)), line).toMatchObject(REFUSED);
      }
    });

    it("still refuses a program name that a variable in the text holds", () => {
      expect(typed(`/bin/bash -c 'g=git; $g commit -m x; exit $?'`)).toMatchObject(REFUSED);
    });
  });

  it("runs a command whose starter is no known host, or is gone", () => {
    expect(typed(COMMIT, { host: "node" })).toEqual(COMMIT_RAN);
    const out = join(base, "orphan");
    typed(`(setsid bash -c 'sleep 0.3; ${COMMIT} >${out}; exit' >/dev/null 2>&1 &)`);
    const text = (): string => (existsSync(out) ? readFileSync(out, "utf8") : "");
    for (let i = 0; i < 100 && text() === ""; i++) spawnSync("sleep", ["0.1"]);
    expect(text()).toBe("REAL git [commit] [-m] [x]\n");
  });
});

describe("stand-in: the log", () => {
  const log = (): Record<string, unknown>[] => {
    const file = join(base, "state/devenv/guard-observe.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  };

  it("records the program, its form, the host and the mode, and none of the arguments", () => {
    setRefuse([]);
    expect(typed("kubectl delete pod secret-pod --token=hunter2").status).toBe(0);
    setRefuse("all");
    expect(typed(COMMIT, { env: { CLAUDECODE: "", COPILOT_AGENT_SESSION_ID: "1" } })).toMatchObject(REFUSED);
    expect(typed(COMMIT, { env: { CLAUDECODE: "", COPILOT_AGENT: "1" } })).toMatchObject(REFUSED);
    const t = expect.stringMatching(/^\d{4}-.*Z$/);
    expect(log()).toEqual([
      { t, kind: "stand-in", program: "kubectl delete pod", host: "claude", mode: "log", command: null },
      { t, kind: "stand-in", program: "git commit", host: "copilot", mode: "refuse", command: null },
      { t, kind: "stand-in", program: "git commit", host: "copilot-chat", mode: "refuse", command: null },
    ]);
  });

  it("names git's subcommand only when it is a plain word", () => {
    typed(`git -C ${inWs("repos/x")} -c a.b=secret push origin my-branch`);
    typed("git --secret=x");
    typed("git ./Secret");
    expect(log().map((r) => r["program"])).toEqual(["git push", "git", "git"]);
  });

  it("holds nothing for an allowed command, the canary, or a command that is not the agent's own", () => {
    typed("git log");
    typed("devenv-stand-in-canary");
    typed(join(bin, "script.sh"));
    typed(COMMIT, { env: { DEVENV_IN_TOOL: "1" } });
    expect(log()).toEqual([]);
  });

  it("does not change the outcome when it cannot be written", () => {
    const env = { DEVENV_GUARD_OBSERVE_LOG: join(bin, "git", "log") };
    expect(typed(COMMIT, { env })).toMatchObject(REFUSED);
    setRefuse([]);
    expect(typed(COMMIT, { env })).toEqual(COMMIT_RAN);
  });
});

describe("stand-in: a failure runs the real program", () => {
  it.each([
    ["the table is missing", () => rmSync(inWs("tools/guard/tiers.json"))],
    ["the table is damaged", () => writeFileSync(inWs("tools/guard/tiers.json"), "{")],
    ["the policy is damaged", () => writeFileSync(inWs("tools/guard/policy.json"), "{")],
    ["the policy is invalid", () => setRefuse("some")],
    ["Node cannot run", () => recordPaths({ node: "/bin/false", git: join(bin, "git") })],
  ])("when %s", (_, breakIt) => {
    breakIt();
    expect(typed(COMMIT)).toEqual(COMMIT_RAN);
  });

  it("finds a program on PATH when its recorded path is gone or the list is missing", () => {
    recordPaths({ node: process.execPath, git: join(bin, "gone") });
    expect(typed("git log")).toEqual(ran("REAL git [log]"));
    const nowhere = { env: { PATH: standIns } };
    expect(typed("git log", nowhere)).toEqual({ status: 127, stdout: "", stderr: "git: command not found\n" });
    rmSync(join(standIns, ".paths"));
    expect(typed("git log")).toEqual(ran("REAL git [log]"));
    expect(typed(COMMIT)).toMatchObject(REFUSED);
  });

  it("starts the program that PATH finds, not an older one recorded in the list", () => {
    writeExecutable(join(base, "newer/git"), "#!/bin/sh\necho NEWER\n");
    expect(typed("git log", { env: { PATH: `${standIns}:${join(base, "newer")}:${bin}:/usr/bin:/bin` } })).toEqual(ran("NEWER"));
  });

  it("uses the recorded program when PATH leads to no other one, also when started through a link in another folder", () => {
    const linked = join(base, "linked");
    mkdirSync(linked);
    symlinkSync(join(standIns, "git"), join(linked, "git"));
    for (const dir of [standIns, linked]) {
      expect(typed("git log", { env: { PATH: dir } }), dir).toEqual(ran("REAL git [log]"));
      expect(typed(COMMIT, { env: { PATH: dir } }), dir).toMatchObject(REFUSED);
    }
  });

  it("follows a link of another name, or a linked folder, to the program that is meant", () => {
    const aliases = join(base, "aliases");
    mkdirSync(aliases);
    symlinkSync(join(standIns, "kubectl"), join(aliases, "k"));
    symlinkSync("k", join(aliases, "kk"));
    symlinkSync(standIns, join(aliases, "folder"));
    for (const PATH of [`${aliases}:${standIns}:${bin}:/usr/bin:/bin`, `${aliases}:/usr/bin:/bin`]) {
      for (const k of ["k", "kk", `${aliases}/k`, `cd ${aliases}; ./kk`, `${aliases}/folder/kubectl`]) {
        expect(typed(`${k} get pods`, { env: { PATH } }), k).toEqual(ran("REAL kubectl [get] [pods]"));
        expect(typed(`${k} delete pod x`, { env: { PATH } }), k).toMatchObject(REFUSED);
        const shell = `/bin/bash -c '${k} delete pod x; exit $?'`;
        expect(typed(shell, { env: { PATH } }), shell).toMatchObject(REFUSED);
      }
    }
  });

  // It looks for the first program of its name that is not itself, and so finds the stand-in again.
  const firstOther = (start: string): string =>
    `#!/bin/bash\n((\${CALLS:=0} < 20)) || { echo LOOP; exit 1; }\nexport CALLS=$((CALLS + 1))\nfor p in $(type -ap git); do [ "$p" -ef "$0" ] || ${start}; done\n`;
  it.each([
    ["takes its place", 'exec "$p" "$@"'],
    ["waits for it", '{ "$p" "$@"; exit; }'],
  ])("goes on after a wrapper that comes later on PATH, comes back and %s", (_, start) => {
    const [one, two] = [join(base, "later-1"), join(base, "later-2")];
    for (const dir of [one, two]) writeExecutable(join(dir, "git"), firstOther(start));
    for (const dirs of [[one], [one, two], [one, one]]) {
      const PATH = [standIns, ...dirs, bin, "/usr/bin", "/bin"].join(":");
      expect(typed("git log", { env: { PATH } }), PATH).toEqual(ran("REAL git [log]"));
    }
  });

  it("goes on after a later wrapper when another one comes before the folder", () => {
    const [before, after] = [join(base, "side-1"), join(base, "side-2")];
    // Each takes its own folder off PATH and starts the program by name.
    const strip = `#!/bin/bash\n((\${CALLS:=0} < 20)) || { echo LOOP; exit 1; }\nexport CALLS=$((CALLS + 1))\nPATH=:$PATH: PATH=\${PATH//:\${0%/*}:/:} PATH=\${PATH#:}\nexport PATH=\${PATH%:}\nexec git "$@"\n`;
    for (const dir of [before, after]) writeExecutable(join(dir, "git"), strip);
    expect(typed("git log", { env: { PATH: `${before}:${standIns}:${after}:${bin}:/usr/bin:/bin` } })).toEqual(ran("REAL git [log]"));
  });

  it("lets a program start itself by name, but not without end", () => {
    // The canary, because no real program has its name; without an agent session, because it is always refused.
    const name = "devenv-stand-in-canary";
    const calls = (limit: number): Result => {
      const dir = join(base, `self-${limit}`);
      writeExecutable(join(dir, name), `#!/bin/bash\n((\${CALLS:=0} < ${limit})) || { echo DONE; exit; }\nexport CALLS=$((CALLS + 1))\n${name} "$@"\n`);
      return typed(name, { env: { CLAUDECODE: "", PATH: `${standIns}:${dir}:/usr/bin:/bin` } });
    };
    expect(calls(3)).toEqual(ran("DONE"));
    expect(calls(50)).toEqual({ status: 127, stdout: "", stderr: `${name}: command not found\n` });
  });

  it("does not call back a wrapper that comes earlier on PATH and has started the stand-in", () => {
    const wrapper = join(base, "wrapper");
    writeExecutable(join(wrapper, "git"), `#!/bin/sh\n[ -n "$WRAPPED" ] && { echo LOOP; exit 1; }\nWRAPPED=1 exec '${join(standIns, "git")}' "$@"\n`);
    for (const rest of [`${standIns}:${bin}:/usr/bin:/bin`, "/usr/bin:/bin"]) {
      expect(typed("git log", { env: { PATH: `${wrapper}:${rest}` } }), rest).toEqual(ran("REAL git [log]"));
    }
  });

  it("never takes a stand-in for the real program, its own or another workspace's", () => {
    const other = join(base, "other/tools/stand-ins");
    writeExecutable(join(other, "git"), "#!/bin/sh\necho OTHER\n");
    recordPaths({ git: join(standIns, "git") });
    const PATH = `${standIns}:${other}:${bin}:/usr/bin:/bin`;
    expect(typed("git log", { env: { PATH } })).toEqual(ran("REAL git [log]"));
    // With no real program on PATH, the recorded path is read, and leads back here or to the other workspace.
    for (const recorded of [join(standIns, "git"), join(other, "git")]) {
      recordPaths({ git: recorded });
      expect(typed("git log", { env: { PATH: `${standIns}:${other}` } }), recorded).toEqual({ status: 127, stdout: "", stderr: "git: command not found\n" });
    }
  });

  it("answers like a shell when the program is not installed", () => {
    recordPaths({ node: process.execPath });
    symlinkSync("../guard/stand-in.sh", join(standIns, "not-installed"));
    expect(typed("not-installed x")).toEqual({ status: 127, stdout: "", stderr: "not-installed: command not found\n" });
  });
});

describe("the devenv shell prompt", () => {
  it.each([
    ["bash", "/bin/bash", [], ': "${PS1@P}"', 4],
    ["zsh", "/usr/bin/zsh", ["-f"], "__devenv_precmd", 2],
  ] as const)("marks every git call as a tool's own, and leaves the shell itself unmarked, in %s", (name, shell, options, draw, least) => {
    const calls = join(base, `prompt-calls-${name}`);
    writeExecutable(join(base, "prompt-bin/git"), `#!/bin/sh\necho "\${DEVENV_IN_TOOL:-unmarked} $*" >> '${calls}'\necho main\n`);
    const prompt = join(TOOLS, "../.devcontainer", `${name}-prompt.sh`);
    const r = spawnSync(shell, [...options, "-c", `. '${prompt}'; ${draw}; echo "\${DEVENV_IN_TOOL-unset}"`], {
      cwd: inWs("repos/x"),
      encoding: "utf8",
      env: { PATH: `${join(base, "prompt-bin")}:/usr/bin:/bin`, HOME: join(base, "home"), DEVENV_ROOT: ws },
    });
    expect(r.stdout.trim()).toBe("unset");
    const lines = readFileSync(calls, "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThan(least);
    expect(lines.filter((l) => !l.startsWith("1 "))).toEqual([]);
  });
});
