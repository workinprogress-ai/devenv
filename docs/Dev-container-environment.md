# The Development Environment

The dev container is a fully functional development environment.  It has all the tools you need to work on the code.  The code is mounted into the container, so any changes you make in the container will be reflected on the host machine.  

When you first bring up the dev environment, it only contains the code that is in the `devenv` repo.  You will need to clone the other repos that you want to work on.  You can do this in the terminal in the dev container.  

When you first open a terminal in the dev container, the current folder will be `/workspaces/<REPO>/repos` (the workspace's repo cache).  The prompt will look something like this:

```bash
@toochevere ➜ /workspaces/<REPO>/repos (<>) $
```

Any repos cloned should be put under the `repos/` folder.  A command line alias (actually it's a bash function but let's not be picky) exists in order to make this easy:  `repo-get`.  Simply use `repo-get` command with the name of the repo you wish to clone:

```bash
@toochevere ➜ /workspaces/<REPO>/repos (<>) $ repo-get devops
```

If the repos is not yet present under the `repos/` folder then it will be cloned.  If it is present, it will be updated.   If the repository contains a `.devenv/bin` directory, that directory is automatically added to the `PATH` variable in every shell and its tools are available.

You can also use `repo-get --select` to see an interactive menu of all repositories in your organization (excluding those already cloned), making it easy to discover and clone new repositories:

```bash
@toochevere ➜ /workspaces/<REPO>/repos (<>) $ repo-get --select
```  

**Note** that part of the setup script asked for an SSH key.  This key is used to clone the private repos.  If you did not provide a key, you will not be able to clone the private repos.

Once you have the repos cloned, you can then open any of them in the dev environment.  This can be done by (in VS Code) opening the command palette and choosing "Open Workspace from file" and selecting the workspace you wish to open.  You can also open the terminal in VS Code, navigate to the folder you want to open, and use the command `code <workspace file or folder>`.  Once you open a project, it will be add to the "Recent" list in VS Code and you can quickly open it in the future.

## Container isolation

The dev container completely isolates the development environment from the host machine.  This means that any changes you make in the container are isolated from the host machine.  You can work on other projects with different dependencies without worrying about conflicts.  It also means that you can work on a project that has dependencies that are not installed on your host machine.  If you break something within the container, it's simply a matter of rebuilding it.  

The only folder that is mapped from the container to the host is the repository folder itself.  See the section below on [the folder structure](#folder-structure-in-the-dev-environment) for more information.

## Using Docker in the container

The configuration for the dev container includes an instance of Docker running within the container itself.  This configuration is referred to as "docker-in-docker".  Remember that anything you do in the container with Docker is isolated from the host.  So for example, if you map folders in `docker-compose.yml`, the paths are actually paths _in the container_, not on the host.

### Privileged containers and unplugged host devices

The container engine fills the dev container's `/dev` once, when the container starts, by bind-mounting each device the host has at that moment.  If a host device is unplugged later (a USB or Bluetooth keyboard, mouse, headset or security key, for example), its entry in `/dev` stays behind pointing at a node that no longer exists.  Every container started with `--privileged` copies all of `/dev`, so the first dead entry makes the start fail with `error creating device nodes: mount src=/dev/<name> ... no such file or directory`.  Non-privileged containers keep working, but k3d nodes are always privileged, so no cluster can be created or restarted.

The nested Docker therefore runs through [`runc-heal.sh`](../.devcontainer/runc-heal.sh) (registered as the `runc-heal` default runtime in `/etc/docker/daemon.json` by the docker setup step).  Just before a container is created it unmounts any dead device mount in `/dev` and then runs the real `runc` unchanged.  Healing is bounded and fails open: each unmount is limited to 10 seconds and the first one that times out ends the pass, a failure is logged to `/tmp/runc-heal.log`, and the container start goes ahead.  (An unmount stuck in an uninterruptible kernel call cannot be interrupted by any wrapper; that case is not expected for a bind mount of a deleted device node.)

Three things to know:

- The runtime is read from `daemon.json` when the Docker daemon starts, so it takes effect after the next container restart (or [`docker-restart`](./Additional-Tooling.md#docker-restart)).
- The registered runtime points at the script in the running workspace.  If that file is removed or loses its executable bit, creating any container fails until it is restored, or until the `runc-heal` runtime and `default-runtime` entries are removed from `/etc/docker/daemon.json` and Docker is restarted.  Re-running the docker setup step does not remove an existing registration; it only declines to register a script that is missing or not executable.
- Docker records the runtime of each container when it is created.  Containers created before the switch, such as an existing k3d cluster, keep the plain `runc` runtime until they are recreated.  For those, clear the dead mounts by hand as described next.

To check for dead device mounts, or to clear them by hand (for a container created before the switch, or if the runtime is not registered), run the script directly from the workspace root:

```bash
bash .devcontainer/runc-heal.sh --check          # list dead device mounts; exit 1 if there are any
sudo bash .devcontainer/runc-heal.sh --heal      # unmount them and remove their placeholder files
```

If Docker is not running the script yet, the same effect is `sudo umount /dev/<name>` for each mount `--check` lists.  Restarting the dev container also clears them, because `/dev` is filled again at start.

## Updating the dev environment

The dev environment will check for updates to its code. This happens periodically. If it finds an update has happened (a new commit has been pushed to the branch the clone tracks in the `devenv` repo) then it will warn the user when a command line is opened. The check works on every branch kind — the released `master` channel, a `channels/beta` or `channels/canary` release channel (see [Channels](./Channels.md)), or a private branch — and the offer message names the kind. The user is given the option to pull the latest changes on that branch. `devenv-update` accepts `--channel <name>` to switch channels: a forward switch (to a more recent channel) is treated exactly like a normal update, while a switch back to a less recent channel always requires a container rebuild (the trailer scan and bootstrap are skipped — the container matches the channel you came from, not the one you went back to). It also accepts `--version <v>` (synonym `--tag`) to pin to a release tag; while pinned, the check prints a one-line pinned notice instead of offering an update, and `--channel <name>` returns to a channel.

Because this repository is a soft fork (see [Forking](./Forking.md)), a maintainer sync brings upstream history into `master` and force-pushes it — the remote history is rewritten. The update check recognizes this shape and still offers the same y/n update: when your clone has no commits of its own, the update resets onto the rewritten `origin/master`; when it does, your commits are replayed on top with rebase (a conflicting rebase aborts with your branch untouched). A dirty working tree is always refused first, and ordinary divergence — local commits that were never on the remote — stays silent, as normal for a fork.

After updating, the update script determines what action — if any — is required from the user. It does this by reading a `Devenv-Action` trailer from the body of every new upstream commit. The highest-priority trailer across all pulled commits wins.

### Devenv-Action commit trailer

Every commit to this repository **must** include a `Devenv-Action` trailer in the commit body. This trailer tells the update script what the consumer needs to do after pulling the change. The commit hook will reject commits that omit it, and so will the `commit-messages` CI job on every pull request (both run `tools/internal/commit-action-check`, so a clone without hooks cannot land a trailer-less commit).

Valid values, in ascending order of severity:

| Trailer value | Meaning |
|---------------|---------|
| `nothing` | No action needed — the update is self-contained |
| `restart` | The dev container must be restarted |
| `bootstrap` | Re-run bootstrap (implies a restart) |
| `recreate` | Rebuild / recreate the dev container (implies bootstrap + restart) |

When multiple commits are pulled at once, the highest-ranked action across all of
them is applied. The scan range after a rewritten-history update is bounded by the
pre-rewrite tip (recorded in the reflog), and a commit the rewrite only replayed
(same patch, author, author date and action as one you already had) is skipped,
so its trailer does not fire a second time. A commit whose patch or action
changed counts as new, and nothing is skipped when the rewrite removed a commit.

**Format** — add the trailer as a standalone line at the end of the commit body, separated from the subject by a blank line:

```text
feat: add redis client tooling

Adds a wrapper script and VS Code extension for the Redis client.

Devenv-Action: nothing
```

```text
fix: update devcontainer base image to bookworm

The previous image reached end-of-life.

Devenv-Action: recreate
```

Use the lowest action that is actually needed. `recreate` forces every user to rebuild their container — reserve it for changes to `devcontainer.json`, base image bumps, or new features. Use `nothing` for documentation, tooling scripts, or any change that takes effect without a container lifecycle event.

## Folder structure in the dev environment

The dev containers extension that is used to run the dev environment has a specific folder structure.  It places the current git repository (the repository of the dev env itself) under `/workspaces`.  So it ends up being something like `/workspaces/<REPO>` (where `<REPO>` is the name of the dev env repository when you first cloned it).  Everything in this folder and under it is mapped to the host machine's repository folder.  So anything you place here will live between instances of the dev container in case for example it gets rebuilt.  

Within this repository, there are a few folders of note:

### `/workspaces/<REPO>` repository folders

- `.devcontainer` This folder contains the configuration for the dev container itself.  It is where the `bootstrap.sh` and `devcontainer.json` files are located.  It also contains a few temporary files that are used by the dev environment to manage the container.
- `tools` This folder contains the workspace's wrapper tools and utility scripts that are intended to be used by the user (depth-1 entry points; implementations in `tools/ts/` for TypeScript).
- `docs` This folder contains documentation for the dev environment.  It is where you are reading this file right now.
- `repos` This folder is where the user should clone any repositories they wish to work on.  It is the default folder that the terminal opens to.  When calling the `repo-get` utility, the repo will be cloned here.  This folder is excluded from the repository of the dev environment itself.  
- `.debug` This folder is where the utility scripts will place any files needed for debugging or other development purposes.  It is excluded from the repository of the dev environment itself.  The services configuration is placed in a subfolder of this folder, as well as the services data folder.

**Remember** that any files or folders created outside of the mapped repo folder will not be saved if the container is deleted or rebuilt.  So if you want to keep something, make sure it is in the repo folder, perhaps in a place like the `.debug` folder.

### Home folder

Because the dev environment is a Linux os in a container, it has a folder structure that reflects this as well.  The dev environment is based on Debian, so it has a Debian-like folder structure.  The home folder is `/home/vscode`.  Any processes that run in the container will run as the `vscode` user.

**NOTE:**  On rare occasions, some apps get confused about the symlinking.  You can also just open repos or other folders directly from `/workspaces/<REPO>/repos/<REPO>` folder.  

### Command guard on the Claude and Copilot CLI lanes

The command guard that refuses raw `git` mutations and direct provider CLI calls is installed
into `~/.claude/settings.json` by the `claude-guard` setup step and into the Copilot CLI's own
hook file (`${COPILOT_HOME:-~/.copilot}/hooks/devenv-guard.json`) by the `copilot-guard` step,
unless the one opt-out file `${XDG_CONFIG_HOME:-~/.config}/devenv/guard-disabled` exists: the
guard is on by default, so a fresh or rebuilt container is guarded, and with the opt-out file
each step removes the guard's own entry instead. The older `guard-enabled` file is ignored. To
turn the guard off or on, run `devenv-guard-ctl --disable` / `--enable` from your own terminal
(`--status` shows the state). A running Copilot CLI needs a restart to see a change. The `claude-guard` step also writes the same hook into Claude Code's managed settings (`/etc/claude-code/managed-settings.json`, through passwordless `sudo`), so no repository's settings can switch it off and every repository in the container follows the same rule; the opt-out file removes that entry too. It stops settings-based bypasses only: it is not tamper-proof against an agent with `sudo`.
Bootstrap runs both steps with the rest of setup (a rebuild or a lost home restores the guard, since a missing home marker triggers a bootstrap); a failing guard step stops setup like any other step, with a warning that names the repair. `devenv-guard-doctor` reports whether each lane is standing. A pre-commit backstop additionally
refuses commits made inside an AI session that did not come through `repo-commit`; a commit
from a normal terminal is never affected. The toolbox's own code (`tools/` subdirectories, `copilot/skills`, and the two copilot imports) is also read-only on disk: a container start locks it, you open it with `devenv-guard-lock unlock` from your own terminal, and the updaters open and relock it around their work. The full contract is in [Command-Guard](Command-Guard.md).

### The stand-in folder on `PATH`

`remoteEnv` in `.devcontainer/devcontainer.json` puts `tools/stand-ins` in front of the container's
`PATH`, so VS Code's terminals and extensions, and what they start, look there before `/usr/local/bin`
and `/usr/bin`. The folder is reserved for the command guard's stand-ins: programs that take the place
of a guarded command. It is generated on each machine and ignored by git. While it is missing or empty,
the entry has no effect and every command resolves to the real program. A program may still put its own
folder ahead of it, as Claude Code does. Adding or changing the entry needs a container rebuild.

### Claude Code sessions survive a rebuild

The `claude-state` setup step keeps Claude Code's `projects/` (sessions), `file-history/` and `plans/` under `.runtime/claude/` on the workspace volume and links `~/.claude/<folder>` to them, so a rebuilt container finds them again. Data already in a real `~/.claude/<folder>` is merged in first and never overwrites what is there. Credentials, `settings.json` and `sessions/` stay in the home directory; you sign in again after a rebuild.

### Temporary files stay out of memory

`/tmp` in the dev container is held in memory (a tmpfs), so files left there take RAM. Temporary data
therefore has two homes on disk:

- **Agents** use `tmp/` in the workspace root. The `claude-integration` setup step sets
  `CLAUDE_CODE_TMPDIR` in `~/.claude/settings.json` to that folder, so Claude Code's own scratch files
  land there too (from the next session on). A value you set yourself is kept. Nothing cleans this
  folder automatically, because research prototypes live there; Claude Code removes its own old
  scratch folders.
- **Setup, the installers and the test suite** use `/var/tmp`. Set `TMPDIR` to send setup and the
  installers somewhere else.

`container-start.sh` also removes what programs left behind in `/tmp` and in `/var/tmp`, which
survives a restart:

- **At container start** it removes entries in which nothing is newer than this start.
- **Every hour** it removes entries in which nothing was written or changed for 6 hours. Reading a
  file does not reliably keep it.

It keeps what a running process has open or names, entries of other users, and the names other programs
look up (X11, dbus, VS Code and the container's own logs). It sees other users' open files through
`sudo`; without password-less sudo, or for a process that hides from it, only their mounts and command
lines count. The hourly sweep also keeps sockets, and Claude Code's and VS Code's entries while those
programs run. To see what it would do without removing anything:

```bash
node tools/ts/setup-steps/temp-sweep.ts idle --dry-run   # or: boot --dry-run
```

Do not keep anything you need in `/tmp` or `/var/tmp`. The hourly results are in
`/tmp/session-reaper.log`.

### Agent command-line tools

The bootstrap's `copilot-cli` step installs the GitHub Copilot CLI (the `@github/copilot` npm
package, version pinned as `COPILOT_CLI_VERSION` in `.devcontainer/tool-versions.bash`) when no
working `copilot` command is on the PATH. A `copilot` that already answers `--version` is left
exactly as it is, whatever its source or version, so a running session never loses its command.
Run it on its own with `setup copilot-cli`.
The Claude Code CLI is an install-extras item: run `install-extras claude`.

### `.bashrc` file

The `.bashrc` file is a file that is run every time a new terminal is opened and when vscode is first started.  It is used to set up the environment for the user.  It sets up the prompt, the aliases, environment variables, and the path.  If you want something to be run every time you open a terminal, you can add it to this file.  

The `.bashrc` sources `~/.devenvrc` (generated by the `devenvrc` bootstrap step; do not edit it — regenerate instead).  Among the shell functions it defines is a `git()` safety wrapper that upgrades two interactive commands:

- `git push --force` (or `-f`) becomes `--force-with-lease` unless the command already carries a lease variant. A lease refuses to overwrite remote work the local repository has not seen; plain force destroys it silently. A one-line notice goes to stderr when the upgrade happens.
- `git merge` without an explicit ff choice gains `--ff-only`, so a diverged merge is refused instead of starting one. An explicit `--no-ff`, `--ff`, `--squash`, message, strategy flag, or merge steering (`--abort`/`--continue`/`--quit`) is the caller's choice and passes through untouched.

Both upgrades are bypassed with `command git …` (the bare git behavior) when that is genuinely wanted. Scripts, the devenv's own tools, and non-interactive shells never see the wrapper — they invoke the `git` binary directly.

The bootstrap's `git-config` step also sets `push.useForceIfIncludes=true` (globally), which refuses a lease push when the remote-tracking ref is stale — a fetch, then the push again, keeps it honest.

## Custom Bootstrap and Startup Scripts

The dev environment supports two levels of custom scripts:

1. **Organization-level scripts** (`org-custom-bootstrap.sh` and `org-custom-startup.sh`) - Committed to the repository for organization-wide customizations
2. **User-level scripts** (`user-custom-bootstrap.sh` and `user-custom-startup.sh`, kept in `.runtime/user-custom/`) - Local user customizations that are not committed

### Organization-Level Custom Scripts

These scripts are part of the repository and apply to all users in the organization:

- **`org-custom-bootstrap.sh`** - Runs during container creation/bootstrap for organization-wide setup
- **`org-custom-startup.sh`** - Runs each time VS Code starts for organization-wide initialization

These files should be created manually in `.devcontainer/` and committed to the repository. They are ideal for:

- Installing organization-specific tools
- Configuring company-wide settings
- Setting up shared development services

### User-Level Custom Scripts

These scripts are for personal customizations and are automatically ignored by git:

- **`user-custom-bootstrap.sh`** - Runs during container creation/bootstrap for personal setup
- **`user-custom-startup.sh`** - Runs each time VS Code starts for personal initialization

**Managing user-level bootstrap commands:**

You can use the `devenv-add-custom-bootstrap` script to add commands to `user-custom-bootstrap.sh` that run whenever the container is created or the bootstrap sequence executes:

```bash
devenv-add-custom-bootstrap "command1" "command2"
```

The script will:

- Create `user-custom-bootstrap.sh` if it doesn't exist
- Validate bash syntax before adding commands
- Set executable permissions automatically
- Append commands with documentation comments

**Managing user-level startup commands:**

You can use the `devenv-add-custom-startup` script to easily add commands to `user-custom-startup.sh`:

```bash
devenv-add-custom-startup "command1" "command2"
```

The script will:

- Create `user-custom-startup.sh` if it doesn't exist
- Validate bash syntax before adding commands
- Set proper permissions automatically
- Append commands with documentation comments

**Managing environment variables:**

You can use the `devenv-add-env-vars` script to add or update environment variables. They are stored in `.runtime/env-vars.user.sh`, which the generated `env-vars.sh` sources last, so they survive updates:

```bash
devenv-add-env-vars "MY_VAR=value" "ANOTHER_VAR=value2"
```

The script will automatically update existing variables to prevent duplicates.

## Optional Install Scripts

The `.devcontainer/install-extras/` folder contains optional installation scripts for additional tools not included in the base container. These scripts can be run manually when needed:

### Available Optional Installs

- **`helm.sh`** - Installs Helm package manager for Kubernetes
- **`k3d.sh`** - Installs k3d (version-pinned), the k3s cluster factory for the local environment
- **`k9s.sh`** - Installs k9s terminal dashboard for Kubernetes clusters
- **`telepresence.sh`** - Installs telepresence OSS v2.20.3 (version-pinned; newer releases are login-walled)
- **`kubernetes-tools.sh`** - Meta-installer: k3d + k9s + telepresence in one fail-fast run
- **`mongo-tools.sh`** - Installs MongoDB command-line tools (mongosh, mongodump, mongorestore, etc.)
- **`mongo-compass.sh`** - Installs MongoDB Compass GUI
- **`chromium.sh`** - Installs Chromium web browser
- **`firefox.sh`** - Installs Firefox web browser
- **`flatpak.sh`** - Installs Flatpak package manager
- **`zsh.sh`** - Installs zsh and reuses the dev env bash configuration
- **`tailscale.sh`** - Installs and configures Tailscale VPN with SOCKS5 proxy support
- **`claude.sh`** - Installs the Claude Code CLI (version-pinned npm global; a working `claude` already on the PATH is left alone)

### Running Optional Installs

The recommended way to install extras is using the `install-extras` script:

```bash
# Install a specific tool (auto-runs if only one match)
install-extras helm

# Interactive menu to select one tool
install-extras

# Multi-select mode (install several at once)
install-extras -m

# Filter the list
install-extras mongo
```

You can also run the scripts directly if needed:

```bash
bash .devcontainer/install-extras/helm.sh
bash .devcontainer/install-extras/tailscale.sh
```

**Note:** The Tailscale installer is interactive and will:

- Prompt for your Tailscale auth key
- Ask for a hostname for this container
- Configure SOCKS5 proxy for routing traffic through Tailscale
- Set up automatic reconnection on container restart

## Windows and Mac hosts

The checkout is Linux-oriented, because the shell scripts and tools run inside a Linux container. Git settings and
repository files keep a Windows or Mac checkout from breaking it:

- `.gitattributes` makes every text file LF on every host (`* text=auto eol=lf`), keeps `.bat` and `.cmd` files CRLF,
  and marks binary files, generated files and `git archive` exclusions. `.editorconfig` gives editors the same rules.
- The pre-commit hook and CI run `tools/internal/path-compat.ts`, which refuses a path that cannot be checked out on
  every host: two paths that differ only in case, a character Windows forbids (`<>:"|?*`), a name ending in a dot or
  space, a reserved device name (`con`, `nul`, `com1` and so on), a path over 200 characters, and a `.sh` file
  committed without its executable bit. It also warns when the checkout's own Git settings show host semantics
  (`core.ignorecase`, `core.filemode`, `core.symlinks`, `core.autocrlf`).
- The container's global Git configuration sets `core.symlinks`, `core.filemode`, `core.ignorecase=false`,
  `core.protectNTFS` and `core.protectHFS`. These are set per repository when a checkout is made, so a clone made
  on the host keeps the host's values; re-cloning inside the container, or into a Docker volume, gives Linux ones.

## Container desktop environment

The dev container includes a "light" and simple graphical desktop environment that can be used as an alternative to the terminal.  This is useful for running graphical applications or for those who prefer a graphical interface.  It is provided by the `desktop-lite` container feature (Fluxbox-based) — intentionally minimal rather than a full desktop environment.  It includes a terminal, file manager, and web browser, plus a few other utilities such as a text editor and a calculator.

To access the desktop environment, open a browser to `localhost:6090`.  The easiest way do this is to open the Ports tab in Vs Code (ctrl+shift+p and type "Ports" and click on the option `View: Toggle Ports`).  Of course, you can also bookmark it in the browser.  The web page will take you to a web-hosted instances of VNC that you can use to access the desktop.  The password is `vscode`.  (It's a super simple interface.  Don't gripe, remember it's running in a container so just use it and be amazed that it works at all.)

## Container resource tuning

The container's resource limits are set in `.devcontainer/devcontainer.json` with sensible defaults, and each can be overridden through an environment variable on your **host** machine before starting the container:

| Variable | Default | Controls |
|----------|---------|----------|
| `DEVCONT_MEM` | `8g` | Container memory limit |
| `DEVCONT_SWAP` | `12g` | Container memory+swap limit |
| `DEVCONT_CPUS` | `4` | CPU count |

Raise them when your work is heavy on Docker-in-Docker builds, large repo caches, or many parallel processes — the dev container is intentionally substantial, and the defaults assume a reasonably provisioned host. Set the variable in your shell environment (or `.wslconfig`-equivalent VM configuration) before rebuilding/reopening the container; VS Code reads `${localEnv:...}` at container creation time, so changes require a rebuild to take effect.

## Container engine: Podman (preferred) or Docker

Both **Podman** and **Docker** are supported as the container engine on the host, and **Podman is preferred**. The `./setup` script detects and helps install either one, and the container workflow is the same after that.

When using Podman, tell VS Code to use it as the container engine by adding this to your **user** `settings.json` (Command Palette → "Preferences: Open User Settings (JSON)"):

```json
{
    "dev.containers.dockerPath": "podman"
}
```

Without that setting, VS Code's Dev Containers extension defaults to `docker` and container operations will fail on a Podman-only machine. Everything else — `./setup`, first container build, Reopen in Container — works identically under Podman.

## Host preparation: cpuset delegation for local Kubernetes

Local Kubernetes clusters (k3d — see `install-extras/kubernetes-tools.sh`) run k3s inside the dev container, and **k3s hard-fails at startup unless the `cpuset` cgroup controller is delegated to the container's slice**. On cgroup v2 hosts, controllers must be enabled top-down through the cgroup hierarchy, and by default the container's slice does not get `cpuset`. Without it, `k3d cluster create` produces nodes whose kubelet crash-loops with a controller-not-found error.

`container-start.sh` checks for this on every start (`/sys/fs/cgroup/cgroup.controllers`) and prints a loud warning with fix pointers when `cpuset` is missing; it stays silent when everything is in order.

**Fix on the host** (both scripts live in the repo's `.host/` directory and self-elevate with `sudo`):

- **Durable fix — `.host/cpuset-delegate.sh`**: writes a systemd drop-in that adds `cpuset` to the `Delegate=` set of the unit that owns the container. Detection probes podman then docker for the dev container (name pattern `vsc-…`; override with `--container-name` or `CONTAINER_NAME`); `--force-docker`/`--force-user` skip detection. Survives host reboots. Run it once per host; `./setup` offers to run it automatically the first time it sees a systemd host. Note: the toggle's chain walk is scoped to the one container it targets — the drop-in is the fix that covers future containers.
- **Same-session fix — `.host/cpuset-live-toggle.sh`**: walks the container's cgroup chain top-down (shallowest level first — the kernel only exposes `cpuset` at a level after its parent enables it) and enables `+cpuset` at each level. Takes effect immediately for that container (no host reboot) but does not persist — a container recreated later needs the walk re-run, or the reboot-effective drop-in. If a level in the chain does not expose `cpuset` as available, it stops and tells you to run the delegate script instead.

Both scripts require cgroup v2 and refuse clearly on other hosts (cgroup v1, non-Linux, non-systemd).

After the durable fix, restart the container; after the live toggle, k3d works in the current session right away.

**Runtime matrix** (rootless podman verified live against k3d v5.9.0 / k3s v1.35.5 — a smoke cluster went `Ready` with the kubelet-in-user-namespace gate; the other rows are analysis, not live-proven):

| Host runtime | cpuset situation | Fix |
|---|---|---|
| Podman rootless | Container sits in the user slice (`user@.service`); `cpuset` not delegated by default | `cpuset-delegate.sh` (mode `user`) + `cpuset-live-toggle.sh` — **live-verified** |
| Docker (rootful) | Delegation typically broader, but distro/systemd defaults vary; k3s still demands `cpuset` visible in the container | `cpuset-delegate.sh` (auto-detects via docker when the container is visible; `--force-docker` if detection misses) — _analysis, not live-proven_ |
| Podman rootful | Same systemd mechanics as Docker — depends on what the unit delegates | `cpuset-delegate.sh` (auto-detect; `--force-docker` selects the docker-service drop-in shape) — _analysis, not live-proven_ |

If `cpuset-live-toggle.sh` reports that `cpuset` is not available to enable at some level of the chain, the host kernel or an intermediate unit is constraining the controller set — check `cat /sys/fs/cgroup/cgroup.controllers` on the host itself.

## Utilities

### Scripts

A few utility scripts have been provided to make life happy.

- `debug-sync-services-config` This script syncs an app's service configuration (repo `config.<app>.services`) into `.debug/services-config/<app>`; apps coexist per folder, and the shared `.debug/services-config/default.env` (created once, never rewritten by the tool) selects the active app via its `CONFIG_FOLDER` line. A `CONFIG_FOLDER` override must be an absolute, dedicated folder that is not a symbolic link, `/`, the home directory, `DEVENV_ROOT`, the current directory or an ancestor of those, and an existing git working tree there is only replaced when it holds nothing local-only (clean, no ignored or untracked files, no unpushed commits, no stashes; see `debug-sync-services-config` in Additional-Tooling)
- `metrics-count-code-lines` A utility to count code lines in a file or folder
- `container-enable-dotnet-debugger` A utility to inject and run the dotnet debugger into a locally running container.
- `repo-get` A utility to clone or update a repo in the `repos/` folder. Use `--select` for an interactive selection menu.
- `repo-update-all` A utility to update all repos in the `repos/` folder.
- `pr-create-for-review` A utility to create a "progressive" or "final" PR for reviewing all changes.
- `pr-create` A utility to create a PR for merging code to the default branch.
- `repo-version-list` A utility to list all versions in a repo.

### Git extensions

The following are additional `git` commands that extend it's basic capabilities.

- `git graph` Provides a graphical display of the commit history
- `git graph-all` Provides a graphical display of the commit history for all branches
- `git prune-branches` Prunes local branches that are no longer needed
- `git merge-into` Fast-forwards a target branch to another without checking out the target (FF-only; a missing target needs `--create`)

## Credentials and Authentication

GitHub authentication is **keychain-based**: `gh auth login` stores your
credential in `~/.config/gh/hosts.yml` and a git credential helper
(`gh auth setup-git`, wired during bootstrap and after each rotation)
authenticates clean `https://github.com/...` remotes. Nothing exports
`GH_TOKEN`; secrets never transit the environment.

Other credentials are stored in the `.setup` folder on your host machine:

- **Provider username** (`.setup/provider_user.txt`): Your username on the git host (GitHub today). Not exported as an environment variable — tools resolve identity through the provider accessors (config-first).
- **Provider organization** (`.setup/provider_org.txt`): The organization on the git host that owns your repositories. Not exported — resolved through the provider org accessor (config `[organization] org` first, then the `.setup/provider_org.txt` seed).
- **Digital Ocean API Token** (`.setup/digitalocean_token.txt`): Used for infrastructure operations via Digital Ocean. Automatically loaded as `DIGITALOCEAN_API_TOKEN` en
vironment variable.
- **SSH Key** (`.setup/ssh_key_path.txt`): Path to your SSH private key for secure repository access.

These credentials are automatically loaded into the container environment on startup (via `bootstrap.sh`) and are accessible to all scripts that need them. Cred
entials are **never** stored in the container image itself — they're only loaded at runtime from your host machine.

**Re-authenticating (the keychain path):**

Credential rotation is provider-dispatched: run `key-update-provider` and paste the token at the prompt (or pipe it on
stdin; the token is never an argument), using the container function bootstrap generates. Provider-specific transport
steps — the exact CLI commands for GitHub or any other provider — live in the
[provider protocol reference](../copilot/skills/_shared/references/provider-protocols/)
for the active provider. Verify with `provider_auth_status`-backed tooling
(any `issue-*` wrapper will surface an auth failure with the rotation hint).

Note: `~/.config/gh` lives on the container's filesystem, so the keychain is
**wiped on container re-create**. Bootstrap handles this as a one-shot
consume: if the keychain is empty and `.setup/provider_token.txt` exists, it
imports the token and **deletes the file** (plaintext must not linger). If
the keychain is empty and no seed exists, bootstrap finishes with an
**ACTION REQUIRED** banner — run `key-update-provider` to authenticate. An authenticated keychain leaves the seed
untouched with an info message.

Trade-off (accepted): convenience over at-rest minimization — the seed gives zero-touch recovery on the first bootstrap after a re-create, at the cost of one plaintext token on the workspace mount until consumed (the same exposure family as issue #31).

**To update credentials:**

- Git host credential: Run `key-update-provider` (prompts for the token; rotates the keychain and
  re-wires the git credential helper), or run `gh auth login` manually
- Digital Ocean Token: Run `./setup` and choose the Digital Ocean setup option
- SSH Key: Configure via the initial setup or re-run the setup script

## Troubleshooting

### Privileged containers fail after host sleep/replug ("mount src ... ENOENT")

Stale devtmpfs bind-mounts with deleted host-side sources accumulate under
`/dev` when the host sleeps and re-plugs devices. Every privileged container
(including k3d node containers) refuses to start while they exist.
`container-start.sh` sweeps them automatically at container start (unmount
and remove). If a privileged container still fails mid-session, run the
sweep manually by restarting the container, or check
`grep '//deleted' /proc/self/mountinfo`.

### "Unable to connect to VS Code" errors

If you see errors like these when running git commands or using the `code` CLI:

```text
Unable to connect to VS Code server: Error in request.
Error: connect ENOENT /tmp/vscode-ipc-XXXXX.sock
```

or:

```text
Unable to connect to VS Code Dev Containers extension.
Error: connect ENOENT /tmp/vscode-remote-containers-ipc-XXXXX.sock
```

**Cause:** VS Code creates IPC socket files in `/tmp` for communication between the terminal and the editor. When VS Code reconnects (window reload, network hiccup, etc.), it creates new sockets but existing terminals may still reference the old, now-stale socket paths.

**Solution:** Run the following command in the affected terminal:

```bash
devenv-vscode-fix-sockets
```

This refreshes the socket environment variables to point to the newest valid sockets. New terminals automatically run this fix on startup.

**Note:** The `code` command has a built-in wrapper that always finds the correct socket, so `code` commands should work even without running the fix.

## Lone Wolf Options

The provided development and VS Code are the officially supported setup.  Other tools are not supported.  If you want to use a different tool or choose not to use the development environment...

- You're own your own to make it work.
- If you can't make it work in reasonable way, in a reasonable time, and with a reasonable lack of distraction, then you will need to just use the setup provided.
- Do not leave any artifacts in the repo that belong to non-supported environments
- Any non-supported setup must be made to work seamlessly with the official protocols.  Otherwise, you must use the setup provided.
- You **must** strictly adhere to the coding standards and protocols.  Without the official setup, you will not have the benefit of certain tools and/or automated checks.  You must do these manually, such as setting up `husky` for the git hooks.
