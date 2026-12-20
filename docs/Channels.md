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

Channels advance by promotion — the `devenv-channel-promote` tool moves a channel's tip to a more recent channel. The destination is **only ever fast-forwarded**:

```bash
devenv-channel-promote canary beta          # print the plan
devenv-channel-promote beta master --push   # release: beta becomes master
```

A promotion never merges and never rewrites the destination, so a tag on the destination is never orphaned. If the destination has commits the source lacks (someone landed a hotfix directly), the tool [reconciles](#reconcile-plan) the two: it replays the source on top of the destination and rewrites the source branch. Users on the destination channel receive the change via `devenv-update` — including the `Devenv-Action` trailer scan, so a `bootstrap`/`recreate` trailer on the promoted commits fires for everyone updating (which is exactly why promotion, not direct landing, is the channel discipline).

Run the tool from a clone of devenv, such as one under `repos/`. In the running devenv (`DEVENV_ROOT`), or a folder or worktree of it, it refuses in every mode before fetching anything.

See [Additional Tooling](./Additional-Tooling.md) for the tool's full contract.

### Promoting single commits

To release a hotfix without the rest of a channel, name the commits:

```bash
devenv-channel-promote canary master --pick <sha>          # print the plan
devenv-channel-promote canary master --pick <sha> --push   # copy it onto master
```

`--pick` takes commits and `<older>..<newer>` ranges, repeated or comma-separated, and applies them in the source's order. Each becomes a new commit on the destination that cites its original (`cherry picked from commit`), and the source branch is not touched. A later full promotion recognises the copies and drops the originals, which makes it a [reconcile](#reconcile-plan).

`--select` offers the source commits the destination does not have as a terminal checklist and promotes the chosen ones the same way. It needs a terminal; choosing nothing changes nothing, and without `--push` the plan shows the `--pick` command that would push the choice.

A single commit that is already on the destination is refused; a range skips such commits and lists them. A merge commit, a repeated `Change-Id` or a commit that does not apply stops the run with nothing changed. A pick is not checked from both sides, so make sure the chosen commits work without the ones left behind.

### Reconcile plan

For diverged channels the plan shows what replaying the source onto the destination would do. Without `--push` it changes no ref. The replay runs in a temporary worktree (with git hooks off), so your checkout is not touched.

- **Drop:** source commits already on the destination, paired by identity. A commit is paired with a destination commit that names it in a `(cherry picked from commit <sha>)` line (`[cited]`), else one with the same `Change-Id`, else one with the same patch, whitespace included (`[same patch]`). Each destination commit accounts for one source commit (except that a squashed commit may cite several), and an empty commit is never paired by its patch. Two commits are not paired when one branch has reverted its own and the other branch's was committed after that revert was written (the copy's commit date against the revert's author date): the newer one is meant to stand, so the tool stops instead of dropping it. Only a `git revert`, or a commit that is the exact reverse, counts as reverting. A commit the tool replayed carries the time of the promotion, so a copy an earlier reconcile replayed can look newer than a revert and stop; rebase the source branch onto the destination by hand then.
- **Replay:** the remaining source commits, in order. One that adds nothing on the destination is dropped (`[adds nothing]`), unless it was empty to begin with or carries a `Devenv-Action`.
- **Receives:** the destination commits the source does not have, reverts included.
- **Refs:** what would move.
- **Trial replay:** whether the commits apply cleanly, or which one conflicts.

**Check by hand when you put back on one branch a change the other removed.** Two kinds of removal are not recognised, and then the commit that puts the change back is dropped as a copy and the change is lost without a warning:

- a removal by hand, or by any commit that is not a clean revert;
- a `git revert` that a reconcile has since replayed, when a line near the change also changed.

The tool then builds the result the other way round as well: the source plus the destination commits it receives. It goes ahead only when both give the same files, so a change is not lost by dropping a commit. A revert is an ordinary change: one on the destination reaches the source, and one on the source reaches the destination.

`--push` then pushes the source and destination together: either both move or neither does. The source is leased to the tip the plan was made from, so a change that landed in between makes the push fail. You need permission to force-push the source branch (`channels/*`). Afterwards, update a local copy of the source branch with `git-update`.

No promotion adds a commit whose `Change-Id` another commit in the resulting history has, a plain fast-forward included. The refusal names both; give one a new `Change-Id` by amending it without the trailer, and the commit hook adds a new one. To apply a reverted change again on the same branch, revert the revert; a second `git cherry-pick` repeats the `Change-Id`. Repeats already on the destination do not block.

The run stops without a plan, changing nothing, when:

- the commits on either side include a merge commit;
- replaying would put two commits with one `Change-Id` in the same history;
- a commit to drop has a `Devenv-Action` that the destination's copy lacks;
- the two results differ, for example because a picked commit was later amended on the source or resolved by hand. The tool shows the difference and the paired commits whose patches differ;
- building the second result conflicts. The tool names the commit;
- a tag sits on a commit that would be rewritten.

A difference or a conflict can be repaired with [`--fix`](#repairing-a-stopped-promotion). For the other stops, rebase the source branch onto the destination branch in a clone, settle each commit, push it, then promote.

### Repairing a stopped promotion

```bash
devenv-channel-promote canary beta --fix
```

`--fix` rewrites the **source** branch onto the destination with your decisions, so that the promotion afterwards is a plain fast-forward. It never moves the destination and never touches your checkout. It needs a terminal, and is not combined with `--push`, `--pick` or `--select`.

1. It says why the promotion stops and asks before doing anything.
2. It creates a local branch `backup/<source>-<sha>` at the source's current tip.
3. On a conflict it names the commit and files and gives a temporary worktree. Resolve there, `git add` the files (new ones too: it does not go on while a file is untracked, ignored files included), and choose Continue. The commit keeps its message, author and `Change-Id`. Choosing Quit discards what you resolved.
4. When the two results differ, it shows the difference and asks once about the whole of it: keep what would ship, add the source's version as one new commit, edit the files, or quit. A new commit gets a `Change-Id` and `Devenv-Action: nothing`; its first line decides the release type. In the folder for editing, a new file that an ignore rule matches is not accepted until you delete it or `git add -f` it.
5. It shows what changes on the source, and what the destination gets on the next promotion. When the second result could not be built (the destination's own commits conflict with the source), it says that nothing was compared: your resolution is then what decides.
6. If the next promotion would change any file on the destination, it lists the files and asks whether that is right. Enter means no.
7. It asks again and pushes the source alone. The push fails if the source moved meanwhile. It prints the command that restores the backup, to use before you promote, and the promote command to run next.

Before step 6 the result is kept on a local branch `repair/<source>-<sha>`, so it survives a no, a refused push or a closed terminal; a successful push removes the branch. When the result is not pushed, the tool prints the command that pushes it and the one that restores the backup after that.

`--fix` does not handle repeated `Change-Id`s, merge commits, tags at risk or a lost `Devenv-Action`; it stops on those before asking anything.
