# Release Channels

The devenv publishes itself through release channels — git branches, one per risk tier, in the Chrome style. This guide explains the model, how to update within a channel, how to switch between channels, how to run multiple channels side by side, and how maintainers promote code between channels.

## The channel model

| Channel | Branch | What you get |
|---------|--------|--------------|
| `canary` | `channels/canary` | The most bleeding edge. **Guaranteed to have instability** — do not run it as your daily driver. |
| `beta` | `channels/beta` | Newer than master with the newest features; **may have bugs**. Switch to it if you want the latest and accept the risk. |
| `master` | `master` | The **released production version**. |

A channel is nothing more than its branch: cloning the repo and checking out `channels/beta` *is* running the beta channel. Every channel's code knows how to update itself — the update lane is channel-aware end to end.

### Creating the channel branches (maintainers, once)

The channel branches live on the remote and are created once, from `master`:

```bash
git branch channels/beta master
git push origin channels/beta
git branch channels/canary master
git push origin channels/canary
```

After that, the branches only move forward via promotion (below) — commits never land directly on a channel branch (they are protected; `git-wip` refuses them like it refuses `master`).

## Updating within a channel

Plain `devenv-update` updates whatever channel you are on — the branch is checked out, its upstream is pulled, and the new commits' `Devenv-Action` trailers decide what happens next (bootstrap re-run, restart, or container rebuild — see [Dev Container Environment](./Dev-container-environment.md)).

```bash
devenv-update
```

The shell-start update check works the same way on every branch: the released channel, a release channel, or a private branch — the offer message names which you are on.

## Switching channels

`devenv-update --channel <name>` (or the short form `-c <name>`) switches (names: `master`, `beta`, `canary`):

```bash
devenv-update --channel beta      # master -> beta
devenv-update --channel canary    # jump to the bleeding edge
devenv-update --channel master    # go back to released
```

The direction of the switch decides what happens:

- **Forward** (to a more recent channel — e.g. `master` → `beta`): the target branch is checked out and updated, and the new commits are scanned exactly like a normal update. Bootstrap re-runs; restart/recreate guidance appears if the pulled commits call for it. You assume the channel's risk — that is the deal.
- **Backward** (to a less recent channel — e.g. `beta` → `master`, or anything where the tips have diverged): the target branch is checked out and set to its remote tip, and **you must rebuild the container** (`Dev Containers: Rebuild Container` in VS Code). Always. The container's provisioned state (installed tools, generated config, symlinks) matches the channel you came from — the trailer scan and bootstrap are skipped deliberately, because they would describe a downgrade as if it were fresh work. After the rebuild, the container bootstraps from the older channel's code.

Both directions fetch first, so the switch always decides against the remote's *current* tips — a hotfix that landed on `master` after you branched is picked up either way.

Refusals: unknown channel names and argument misuse exit 2 with usage; uncommitted or untracked changes refuse the switch before anything moves.

## Pinning to a version

`devenv-update --version <v>` (synonym `--tag <v>`) pins the devenv to a release tag instead of riding a channel. The version may be given with or without the `v` prefix — `8.5.0` and `v8.5.0` name the same tag. Tags come from the repo's releases (semantic-release publishes `v*` tags on master; every recent tag is reachable from all channels):

```bash
devenv-update --version 8.5.0    # pin to the 8.5.0 release
devenv-update --tag v8.5.0       # same thing
```

Direction works like a channel switch:

- **Forward** (your HEAD is an ancestor of the tag): the tag is checked out, the new commits' `Devenv-Action` trailers are scanned exactly like a normal update, and bootstrap re-runs — same semantics as a forward channel switch.
- **Backward** (an older tag, or one that diverged): the tag is checked out and the scan/bootstrap are skipped deliberately (they would describe a downgrade as fresh work); **rebuild the container** (`Dev Containers: Rebuild Container`), same as a backward channel switch.

The pin detaches HEAD from any channel branch. While pinned:

- Plain `devenv-update` refuses with a pointer (there is no upstream to pull) — it never attempts the update.
- The shell-start update check prints a one-line pinned notice instead of offering an update.
- `--channel <name>` returns to a channel at any time (the channel branches are untouched by a pin — no reset, nothing lost); `--version <v>` moves the pin to another release.

Refusals: unknown versions exit 2 with the most recent tags as a hint; uncommitted or untracked changes refuse before anything moves; `--version` and `--channel` cannot be combined.

## Running multiple channels at once

Two channels can run simultaneously as long as the **clone folder names differ** — for example `~/devenv` (master) and `~/devenv-beta` (beta). Each clone is its own dev container with its own sandbox:

- **Each container has its own home directory.** The bootstrap's home-level writes (`~/.copilot`, `~/.devenvrc`, git config) happen *inside* the container, so each clone's container points at its own clone. Nothing is shared through the host.
- **Each clone carries its own `repos/` folder and tool cache** — sibling repo clones and the machine-managed cache are per-clone, not shared.
- Docker derives distinct container names from the folder names (`vsc-devenv-…`, `vsc-devenv-beta-…`), so the two containers never collide.

Practical notes:

- **Desktop port**: only the first container gets host port `6090` for the noVNC desktop; VS Code auto-assigns an alternate host port for the second. If you rely on the desktop, check the forwarded-port list in each window.
- **Tailscale**: each container needs its own hostname on the tailnet (names are per-network unique).
- **Resource cost**: two containers means two desktops, two docker-in-docker daemons, and two `repos/` trees — check host RAM and disk before running both long-term.

A comfortable pattern: keep `master` as the daily driver, clone `devenv-beta`/`devenv-canary` beside it when you want to trial a channel, and delete the trial clone when done.

## Promotion (maintainers)

Channels advance by promotion — the `devenv-channel-promote` tool moves a channel's tip to a more recent channel, **fast-forward only**:

```bash
devenv-channel-promote canary beta          # print the plan
devenv-channel-promote beta master --push   # release: beta's tip becomes master
```

A promotion never merges and never discards history: if the destination has commits the source lacks (someone landed a hotfix directly), the tool refuses and tells you to reconcile by hand. The push is a normal fast-forward push, so the server independently rejects any non-ff attempt. Users on the destination channel receive the change via `devenv-update` — including the `Devenv-Action` trailer scan, so a `bootstrap`/`recreate` trailer on the promoted commits fires for everyone updating (which is exactly why promotion, not direct landing, is the channel discipline).

See [Additional Tooling](./Additional-Tooling.md) for the tool's full contract.
