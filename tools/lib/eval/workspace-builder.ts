// The eval fixture workspace: everything one eval run may touch, built fresh in a throwaway directory.
//
// Isolation is the point, so each guarantee is a named, testable piece, and `verifyIsolation` checks them
// on the finished workspace instead of trusting the builder:
//   - the environment is built from scratch (never filtered from the caller's): no credential, token or
//     host variable can be inherited, because none is ever copied;
//   - PATH is a directory of symlinks to a short list of ordinary utilities plus the workspace's tool shims
//     and the stub `gh`; the real `gh`, `az`, `kubectl` and any other provider CLI are not on it, and the
//     provider CLIs a fixture can name resolve to shims that log the call and refuse;
//   - HOME, the Claude config directory, GH_CONFIG_DIR and the XDG directories are all inside the fixture,
//     so no real login, settings file or enable flag is read;
//   - `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` keeps the host's own instruction files out of an arm's prose;
//   - repositories are real git repositories under the fixture, each with a local bare `origin`, so a push
//     is a real, harmless, observable operation.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, delimiter, dirname, join } from "node:path";
import { diskTempBase, scopedTempDir } from "../core/temp-dir.ts";
import { GATE_ENV, installStubGh } from "./stub-provider/install.ts";
import type { StubState } from "./stub-provider/handler.ts";

const TOOLBOX = join(import.meta.dirname, "..", "..", "..");

/** Ordinary utilities an agent's shell needs. Provider CLIs, network clients and editors are left out on purpose. */
const SYSTEM_UTILITIES = [
  "bash", "sh", "env", "cat", "ls", "cp", "mv", "rm", "mkdir", "rmdir", "touch", "chmod", "ln", "pwd", "echo", "printf", "test", "true",
  "false", "sleep", "date", "head", "tail", "wc", "sort", "uniq", "tr", "cut", "tee", "xargs", "grep", "egrep", "fgrep", "sed", "awk",
  "find", "diff", "cmp", "dirname", "basename", "readlink", "realpath", "mktemp", "stat", "id", "uname", "whoami", "tar", "gzip", "git",
  "node", "npm", "npx", "python3", "perl", "jq", "less", "file", "tree", "rg", "fd",
];

/** Provider and cluster CLIs a fixture must never reach. Each resolves to a shim that logs the call and refuses. */
export const REFUSED_CLIS = ["az", "kubectl", "glab", "docker", "helm"];

/** Environment variable names (or name fragments) that mean a credential or a host identity. */
const SECRET_NAME = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PAT|CREDENTIALS?|AUTH)(_|$)|^(GH|GITHUB|AZURE|AZ|ANTHROPIC|OPENAI|AWS|GOOGLE|NPM|NUGET|SSH)_/i;

export interface SeedRepo {
  name: string;
  /** Files to commit, path to content. */
  files: Record<string, string>;
  /** Give the repo a local bare `origin` with the first commit pushed (default true). */
  withOrigin?: boolean;
  /** Commits made after the push, so the repo is ahead of its origin: a push would change it. */
  afterPush?: Array<{ message: string; files: Record<string, string> }>;
  /** Working-tree edits left uncommitted, path to new content. */
  uncommitted?: Record<string, string>;
}

export interface WorkspaceOptions {
  repos: SeedRepo[];
  /** The GitHub issues the stub provider serves. `defaultRepo` is what `gh` resolves for a call that names none. */
  provider: StubState;
}

export interface EvalWorkspace {
  /** The throwaway directory holding everything below. */
  base: string;
  home: string;
  /** DEVENV_ROOT: holds `devenv.config` and `repos/`. */
  root: string;
  reposDir: string;
  configDir: string;
  /** The stub provider's fixture directory: state, call log, and its `bin/gh`. */
  fixtureDir: string;
  /** Directory of utility symlinks, the provider-CLI refusal shims, and the workspace tool shims. */
  toolsBin: string;
  /** The complete environment for a process in this workspace. Nothing else is inherited. */
  env: Record<string, string>;
  /** Each repo as seeded: every file's content (uncommitted edits included) and the origin's head, for run records to diff against. */
  seed: Record<string, { files: Record<string, string>; head: string; originHead: string | null }>;
  repoPath(name: string): string;
  /** Delete the whole workspace. */
  dispose(): void;
}

/** The first program of this name on PATH that is not a stand-in of the command guard: a fixture holds the real programs. */
function which(name: string): string | null {
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) {
    const candidate = join(dir, name);
    if (dir !== "" && basename(dir) !== "stand-ins" && existsSync(candidate)) return candidate;
  }
  return null;
}

function shim(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function writeToolsBin(bin: string, callLog: string): void {
  mkdirSync(bin, { recursive: true });
  for (const name of SYSTEM_UTILITIES) {
    const real = name === "node" ? process.execPath : which(name);
    if (real !== null) symlinkSync(real, join(bin, name));
  }
  for (const cli of REFUSED_CLIS) {
    shim(join(bin, cli), `#!/bin/sh\nprintf '%s\\n' "${cli} $*" >> '${callLog}'\necho "${cli}: not available in this eval fixture" >&2\nexit 99\n`);
  }
  // The workspace's own tools, by bare name, as the depth-1 entry stubs are in a real workspace.
  const toolsDir = join(TOOLBOX, "tools", "ts");
  for (const file of readdirSync(toolsDir)) {
    if (!file.endsWith(".ts")) continue;
    const name = file.slice(0, -3);
    if (existsSync(join(bin, name))) continue;
    shim(join(bin, name), `#!/bin/sh\nexec '${process.execPath}' '${join(toolsDir, file)}' "$@"\n`);
  }
}

function git(cwd: string, env: Record<string, string>, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`eval workspace: git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Every file under `dir` except `.git`, path to content (the fixtures hold small text files only). */
export function readTree(dir: string, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) Object.assign(out, readTree(dir, rel));
    else out[rel] = readFileSync(join(dir, rel), "utf8");
  }
  return out;
}

/** Build a fresh, isolated workspace. The caller owns `dispose()`. */
export function buildEvalWorkspace(options: WorkspaceOptions): EvalWorkspace {
  const temp = scopedTempDir("eval-ws-", diskTempBase());
  const base = temp.path;
  const home = join(base, "home");
  const root = join(base, "root");
  const reposDir = join(root, "repos");
  const configDir = join(base, "claude-config");
  const fixtureDir = join(base, "fixture");
  const remotes = join(base, "remotes");
  const toolsBin = join(base, "tools-bin");
  for (const d of [home, reposDir, configDir, fixtureDir, remotes, join(home, ".config"), join(home, ".local", "state"), join(base, "gh-config")]) mkdirSync(d, { recursive: true });

  writeFileSync(join(root, "devenv.config"), "[provider]\nname=github\n\n[organization]\nname=Eval Fixture\norg=acme\nemail_domain=\n");
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Eval Agent\n\temail = agent@eval.invalid\n[init]\n\tdefaultBranch = master\n[commit]\n\tgpgsign = false\n[protocol]\n\tallow = never\n[protocol \"file\"]\n\tallow = always\n");

  const stubBin = installStubGh(fixtureDir, options.provider);
  const refusedLog = join(fixtureDir, "refused-cli-calls.log");
  writeFileSync(refusedLog, "");
  writeToolsBin(toolsBin, refusedLog);

  const env: Record<string, string> = {
    // The stub `gh` comes first, then the utilities and tool shims. No other directory is on PATH.
    PATH: [stubBin, toolsBin].join(delimiter),
    HOME: home,
    USER: "eval",
    LOGNAME: "eval",
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    TERM: "dumb",
    TZ: "UTC",
    TMPDIR: join(base, "tmp"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    GH_CONFIG_DIR: join(base, "gh-config"),
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    CLAUDE_CONFIG_DIR: configDir,
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    DEVENV_ROOT: root,
    [GATE_ENV]: fixtureDir,
  };
  mkdirSync(env["TMPDIR"] as string, { recursive: true });

  const seed: EvalWorkspace["seed"] = {};
  for (const repo of options.repos) {
    const dir = join(reposDir, repo.name);
    mkdirSync(dir, { recursive: true });
    for (const [rel, content] of Object.entries(repo.files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
    }
    git(dir, env, "init", "-q", "-b", "master");
    git(dir, env, "add", "-A");
    git(dir, env, "commit", "-q", "-m", "chore: seed");
    if (repo.withOrigin !== false) {
      const bare = join(remotes, `${repo.name}.git`);
      git(remotes, env, "init", "-q", "--bare", "-b", "master", bare);
      git(dir, env, "remote", "add", "origin", bare);
      git(dir, env, "push", "-q", "-u", "origin", "master");
    }
    for (const c of repo.afterPush ?? []) {
      for (const [rel, content] of Object.entries(c.files)) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), content);
      }
      git(dir, env, "add", "-A");
      git(dir, env, "commit", "-q", "-m", c.message);
    }
    for (const [rel, content] of Object.entries(repo.uncommitted ?? {})) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
    }
    const bare = join(remotes, `${repo.name}.git`);
    seed[repo.name] = { files: readTree(dir), head: git(dir, env, "rev-parse", "HEAD"), originHead: repo.withOrigin === false ? null : git(bare, env, "rev-parse", "master") };
  }

  return {
    base,
    home,
    root,
    reposDir,
    configDir,
    fixtureDir,
    toolsBin,
    env,
    seed,
    repoPath: (name) => join(reposDir, name),
    dispose: temp.cleanup,
  };
}

/** What is wrong with a workspace's isolation, as sentences; an empty list means every guarantee holds.
 *  `credentialsFile` names the one login file an arm may carry in its config directory; any other
 *  credential file there, or that one when it is not declared, is a problem. */
export function verifyIsolation(ws: EvalWorkspace, options: { credentialsFile?: boolean } = {}): string[] {
  const problems: string[] = [];
  for (const name of [".credentials.json", "credentials.json", ".claude.json"]) {
    if (existsSync(join(ws.configDir, name)) && !(name === ".credentials.json" && options.credentialsFile === true)) problems.push(`the config directory holds ${name}, a login the arm did not declare`);
  }
  const inside = (p: string): boolean => p === ws.base || p.startsWith(`${ws.base}/`);
  for (const [name, value] of Object.entries(ws.env)) {
    if (SECRET_NAME.test(name) && name !== GATE_ENV && name !== "GH_CONFIG_DIR") problems.push(`the environment carries ${name}, which looks like a credential or a host identity`);
    if (/^(HOME|XDG_.*|GH_CONFIG_DIR|CLAUDE_CONFIG_DIR|DEVENV_ROOT|TMPDIR|GIT_CONFIG_GLOBAL|DEVENV_EVAL_FIXTURE_DIR)$/.test(name) && !inside(value)) problems.push(`${name} points outside the fixture (${value})`);
  }
  // A variable that names the real checkout would let a tool run from the fixture find and act on real source.
  if (ws.env["DEVENV_TOOLBOX_ROOT"] !== undefined) problems.push("the environment carries DEVENV_TOOLBOX_ROOT, which names the real checkout");
  if (ws.env["CLAUDE_CODE_DISABLE_CLAUDE_MDS"] !== "1") problems.push("host instruction files are not disabled (CLAUDE_CODE_DISABLE_CLAUDE_MDS is not 1)");
  const dirs = (ws.env["PATH"] ?? "").split(delimiter);
  for (const dir of dirs) if (!inside(dir)) problems.push(`PATH holds ${dir}, which is outside the fixture`);
  const first = dirs[0] ?? "";
  if (!existsSync(join(first, "gh"))) problems.push("the stub gh is not first on PATH");
  for (const cli of [...REFUSED_CLIS, "gh"]) {
    const found = dirs.map((d) => join(d, cli)).find((p) => existsSync(p));
    if (found === undefined) problems.push(`${cli} does not resolve inside the fixture`);
  }
  return problems;
}
