# Developing Devenv Itself (Nested Clone Workflow)

This guide covers the supported workflow for making changes to the devenv
environment while running inside it: working in the nested clone under
`repos/devenv/` (or opening that clone in a second VS Code window), running its
tests, and pushing changes for a PR.

## Why work in a nested clone?

Editing the running environment in place means every change takes effect under
you immediately — a broken script can break your own tooling mid-edit. The
nested clone at `repos/devenv/` isolates your work: you edit, test, and commit
there, then push a branch and open a PR. The running environment only picks up
your changes after they merge.

```bash
repo-get devenv   # clone devenv into repos/devenv/ like any other repo
cd repos/devenv
```

## What the running environment keeps read-only

The running environment is locked on purpose, so a session cannot change the tools and rules it is
running on. Container start locks it (the user can lift and restore the lock with
`devenv-guard-lock unlock` and `lock`; agents cannot run it). The lock removes the write bits
from:

- the code and rule trees: the code subdirectories of `tools/` (not `tools/cache/`, `tools/custom/`
  or `tools/node_modules/`), `copilot/skills/` and the two machine-managed imports
  `copilot/knowledge/` and `copilot/engineering/`;
- the folders `.devcontainer/`, `.husky/`, `.host/`, `.github/`, `.vscode/` and `docs/`, whole,
  except `.husky/_`, which husky rewrites on every `pnpm install` and cannot relocate, and
  `.devcontainer/devcontainer-lock.json`, which the host's Dev Containers tooling rewrites (the command guard still refuses
  shell writes to both, because git runs what the first holds and the host tooling does not pass the guard);
- the root directory itself and each file directly in it (`package.json`, `devenv.config`,
  `README.md`, and so on), without their children.

Locking the root directory means nothing can be added to, renamed in or deleted from the root, and
no root file can change. The directories under the root keep their own permissions, so the ones
tools write to stay writable: `repos/`, `tmp/`, `playground/`, `.runtime/`, `.local-artifacts/`,
`.local-memory/`, `.prompts/`, `.debug/`, `.cache/`, `.installs/`, `.setup/`, `mnt/`,
`node_modules/`, `.pnpm-store/` and `.git/`. Setup creates these while the environment is open (the
`guard-open` and `directories` setup steps, and the lock step before it locks); the lock tool never creates anything. A new root-level runtime directory
therefore has to be added to `ROOT_RUNTIME_DIRS` in
[guard-lock-set.ts](../tools/lib/domain/guard-lock-set.ts), which the setup step and the
agent guard both read.

Machine-local files that used to sit under `.devcontainer/` live under `.runtime/` now:
`.runtime/config/dns-mapping.cfg` (see [Additional-Tooling.md](Additional-Tooling.md)) and
`.runtime/user-custom/` (the user-custom startup and bootstrap scripts, see
[Bootstrap-Customization.md](Bootstrap-Customization.md)). Setup moves a file left at the old place
the first time it runs. The one write into `.devcontainer/` that remains is the generated
autoApprove block of `devcontainer.json`, written by `devenv-generate-descriptor-outputs --write`
with the lock opened for the duration.

The agent guard enforces the same set, so a shell command from an agent that writes into these
paths, or that grants write on the root directory (`chmod u+w .`, `chattr -i .`, `setfacl`), is
refused with a message that points here. See [Command-Guard.md](Command-Guard.md) for the rules.
The way to change any of it is this nested clone: edit, test and commit in `repos/devenv/`, and the
running environment picks the change up after it merges and syncs.

The clone itself is not protected: the lock never applies to it, and the agent guard treats a
checkout under `repos/` as editable, shell and file-edit tools alike, `tools/guard/` included. It
still protects the running environment that holds the clone, and the few files that can switch the
guard off (the project settings files, the guard's state and grant files, the Copilot hooks
directory). If the user-level hook runs the clone's own engine, an edit to `tools/guard/` takes
effect for the running session at once. See the clone entry in [Command-Guard.md](Command-Guard.md).

A commit never happens in the running environment itself. The git hooks (`pre-commit` and
`prepare-commit-msg`) run `tools/git-hooks/outer-devenv-gate.sh` first and refuse every commit in a
devenv checkout that sits directly under `/workspaces`, which the dev container layout fixes for the
running environment. Nothing lifts that refusal: `DEVENV_GIT_DISABLE_CHECKS` and the WIP lane do not
apply. A clone under `repos/` is never refused, so commits there work as usual.

For the user, the lock has these consequences:

- A raw `git pull`, `git checkout` or `pnpm install` run in the running environment (not in a clone)
  can fail on a locked path, as it already could under `tools/`. Update the environment through its
  update flow, or `devenv-guard-lock unlock` first and `devenv-guard-lock lock` after.
- File modes live on the checked-out folder, so they survive a rebuild. The first step of a setup run
  (`guard-open`) opens the locked set and the last (`guard-lock`) locks it again, so a rebuild's bootstrap
  writes as on a first create. Rebuild, rather than restart, after the toolbox itself changed: only the
  bootstrap moves the legacy personal files, creates the runtime directories and reinstalls the guard hook.
- `tools/stand-ins/` is a generated folder inside the locked set. It comes first on `PATH` and holds one link per installed
  program that has a form prohibited to agents, so the program's real arguments can be checked when it starts. The
  `guard-stand-ins` step writes it in setup and at every container start, with the lock opened for the duration; restart
  the container after installing such a program or changing a descriptor. The folder outlives a rebuild and the programs do
  not, so `guard-open` first removes the links whose program is missing. A clone under `repos/` gets no such folder. The
  shell finds the real programs again as soon as the folder is empty: `devenv-guard-lock unlock`, then delete its contents. In a shell that
  is already open, run `hash -r` too. The next container start fills it again.
- On the host, a locked checkout behaves the same: `git pull`, a branch switch, a stash or deleting the folder to
  clone it again can fail on a read-only path. Run `devenv-guard-lock unlock` in the container first; the next
  container start locks it again.
- If the toolbox is still open at the end of a container start, the start's output ends with a large warning (after a
  setup run, the restart instruction follows it), and every new terminal repeats it until the toolbox is locked. Run
  `devenv-guard-lock lock --force` from your own terminal. New terminals say nothing while a writer such as an update is
  running, or after your own `devenv-guard-lock unlock`. To stay fast they look only at the root and `.devcontainer`, which
  shows an unlocked toolbox and one that a writer left half open; the container start and `devenv-guard-doctor` check
  every locked path.
- `devenv-guard-lock status` lists each locked folder and, last, the root; `devenv-guard-doctor`
  shows the same state on its `lock` and `drift` lines, and reports a changed or newly added root
  file against HEAD. A root file that is a symlink is neither locked nor reported: its target keeps its own
  permissions.
- `.devcontainer/devcontainer-lock.json` is the one file inside the locked folders, besides `.husky/_`, that stays
  writable for a tool: the Dev Containers tooling on the host rewrites it in place on a rebuild. The folder around
  it is locked, so a tool that replaces it by writing a new file and renaming would still fail; unlock first then.
  The command guard still refuses a session's shell write to it.

## Running devenv's own tests

```bash
bash tools/tests/run-devenv-tests.sh
```

Scripts resolve their tools root from their own location (the self-root
contract: self-location wins; an exported `DEVENV_TOOLS`/`DEVENV_ROOT` is
honored only when it points at the same checkout). This means the commands
above always exercise **this checkout**, even though the outer environment
exports `DEVENV_ROOT` pointing at the running environment (`/workspaces/<REPO>`).

## Provisioning targets the running environment

`setup` writes state that every shell in the container shares: `~/.devenvrc` (whose `DEVENV_ROOT`
fallback names the checkout it was run from), `~/.bashrc`, the host integrations under `~/.claude` and
`~/.copilot`. A nested clone has none of the gitignored host seed files in `.setup/`, so a shell that
falls back to the clone loses its prompt identity, prints a false rebuild warning and cannot run
`devenv-update`. Provisioning therefore never targets a nested clone by default:

- Run from a clone without `DEVENV_TOOLBOX_ROOT`, `setup` refuses, writes nothing and names the running
  environment. Run it from the running environment instead (container start and `devenv-update` already
  do). `setup --list` and `--help` still work from a clone.
- `DEVENV_TOOLBOX_ROOT` is the explicit override: when it is set, `setup` does what it says. Tests use
  it with fixture directories.
- The `devenvrc` step also refuses any root that has no `.setup/name.txt`, so even a wrongly set
  override cannot bake a seedless root into the shared rc.
- A step run without `HOME` fails with `HOME-is-unset` instead of falling back to a real home directory.

## Tool entry points: stubs, not symlinks

The short-name commands in `tools/` (e.g. `issue-get`, `plan-parse`) are **generated stub files**, each one line of dispatch to the TypeScript implementation:

```bash
#!/bin/bash
DEVENV_IN_TOOL=1 exec node "$(dirname "$0")/ts/issue-get.ts" "$@"
```

`DEVENV_IN_TOOL=1` marks everything the tool starts as run by a devenv tool. Never set it by hand. A tool that starts an AI agent must remove it from the agent's environment.

They are owned by the idempotent `.devcontainer/entry-stubs-sync.sh`, which bootstrap runs: it creates a stub for every script in `tools/ts/` (the provided tools), `tools/fork/` (a fork's own or overriding tools) and `tools/custom/` (a user's machine-local tools), with a same-named file in a higher folder winning (custom over fork over provided). It skips underscore-prefixed internal scripts (`_*.ts`/`_*.sh`: those are invoked via their path directly and get no depth-1 entry, and stale stubs for them are removed), skips a name that is not a plain tool name or that is an existing `tools/` directory (with a warning), replaces stale symlinks, links the test runner as `tools/run-devenv-tests`, and is a no-op when everything is in sync. Never hand-edit a stub: edit the real script and re-run the sync after adding or removing one.

## Committing

The clone's own `.husky` hooks run markdown lint, script lint, and the full
test suite when you touch `tools/` or `.devcontainer/`, and carry the devenv
wip-gate block. They operate on the checkout you are committing in.

Normal flow:

```bash
git checkout -b my-change
# ...edit, test...
git add -A && git commit   # hooks run here
git push -u origin my-change
# open the PR
```

## Targeting devenv with the issue/PR tools

The `issue-*` / `pr-*` tools guard against accidentally operating on the
devenv repo (they exist to manage *project* repos). To target devenv itself:

```bash
DEVENV_REPO=example-org/devenv issue-list
issue-get 42 --devenv          # or pass the tool's --devenv flag
```

Exception: when working inside a devenv clone nested below a `repos/`
directory (e.g. `$DEVENV_ROOT/repos/devenv`), the guard is satisfied automatically — no `--devenv` flag needed. Being cd'ed into a nested clone is itself the deliberate devenv-target signal.

## Skill and knowledge development caveat

The live Copilot session reads skills and knowledge through `~/.copilot`
symlinks pointing at the **running** environment (`$DEVENV_ROOT/copilot` of the outer shell),
not your clone. Edits to `copilot/skills/` or `copilot/knowledge/` inside
`repos/devenv/` are invisible to the running assistant until they merge and
the canonical copy refreshes (container restart/rebuild). To preview skill
changes, temporarily copy them into the running tree — and revert afterwards.

## Known environment behaviors (by design, not bugs)

- **Update gate prompts target the running environment.** The
  "uncommitted changes / do you want to update?" messages on new shells refer
  to the running environment (`/workspaces/<REPO>`), not your clone.
- **Credentials stay out of clone remotes.** Clones made by the environment's
  tooling use clean remote URLs; the token comes from the provider's credential
  helper (`devenv-update-provider-token` wires it), so `.git/config` holds no secret.
- **Never set a global `core.hooksPath`** pointing at devenv's tools — it
  overrides every repo's own hooks. Repos opt into the wip-gate via the block
  in their own `.husky/pre-commit` instead.

## Related

- Dev container overview: [Dev-container-environment.md](Dev-container-environment.md)
- Tooling standards: [Tooling-Standards.md](Tooling-Standards.md)
