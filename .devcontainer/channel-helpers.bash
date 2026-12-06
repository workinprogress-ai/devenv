#!/bin/bash
# channel-helpers.bash - Release-channel model shared by the update lane.
#
# Sourced by the devenv-update shell function (bash-functions.sh) and by
# check-update-devenv-repo.sh, so both follow one channel vocabulary:
#
#   channels/canary  bleeding edge, guaranteed unstable — not a daily driver
#   channels/beta    newer than master, may have bugs — switch at your risk
#   master           the released production channel
#
# The canonical channel set lives here; the devenv-channel-promote tool
# (tools/ts/devenv-channel-promote.ts) re-declares it in TypeScript and a
# lock test keeps the two in step.

# Guard against multiple sourcing
if [ -n "${_DEVENV_CHANNEL_HELPERS_LOADED:-}" ]; then
    return 0
fi
_DEVENV_CHANNEL_HELPERS_LOADED=1

# Canonical channel names, most-stable-first. "master" maps to the master
# branch itself; every other name maps to channels/<name>.
devenv_channel_names() {
    echo "master beta canary"
}

# Resolve a channel name to its branch: master -> master, beta -> channels/beta,
# canary -> channels/canary. Prints nothing and returns 1 for an unknown name.
devenv_channel_branch() {
    local name="$1"
    case "$name" in
        master) echo "master" ;;
        beta)   echo "channels/beta" ;;
        canary) echo "channels/canary" ;;
        *)      return 1 ;;
    esac
}

# The channel name a branch belongs to, or "" for a branch that is not a
# channel (a private branch). master -> master; channels/beta -> beta.
devenv_branch_channel() {
    local branch="$1"
    case "$branch" in
        master)         echo "master" ;;
        channels/beta)  echo "beta" ;;
        channels/canary) echo "canary" ;;
        *)              echo "" ;;
    esac
}

# Classify a branch: prints "master", "channel", or "private".
devenv_branch_kind() {
    local branch="$1"
    if [ "$branch" = "master" ]; then
        echo "master"
    elif case "$branch" in channels/*) true;; *) false;; esac; then
        echo "channel"
    else
        echo "private"
    fi
}

# Human label for update-checker messages: "the master channel (released)",
# "the beta channel", "the canary channel", or "a private branch (<name>)".
devenv_branch_kind_label() {
    local branch="$1"
    local channel kind
    channel="$(devenv_branch_channel "$branch")"
    if [ -n "$channel" ]; then
        if [ "$channel" = "master" ]; then
            echo "the master channel (released)"
        else
            echo "the ${channel} channel"
        fi
        return 0
    fi
    kind="$(devenv_branch_kind "$branch")"
    if [ "$kind" = "channel" ]; then
        # A channels/* branch that is not canonical (e.g. channels/rc).
        echo "the ${branch#channels/} channel"
    else
        echo "a private branch (${branch})"
    fi
}

# Direction of a channel switch, decided by ancestry: "forward" when the
# target's remote tip descends from the current HEAD (new commits arrive),
# "backward" otherwise (target is an ancestor, the tips diverged, or the
# target is unknown on the remote). Both directions fetch and update the
# target branch to its remote tip; only the post-update handling differs.
#
# Usage: devenv_switch_direction <target-branch>
# Requires: git fetch has already run; prints "forward" or "backward".
devenv_switch_direction() {
    local target_branch="$1" target_tip
    target_tip="origin/${target_branch}"
    if git rev-parse --verify --quiet "${target_tip}" >/dev/null 2>&1 \
       && git merge-base --is-ancestor HEAD "${target_tip}"; then
        echo "forward"
    else
        echo "backward"
    fi
}
