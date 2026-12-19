#!/bin/bash
# post-update.bash - What to do after the devenv repo has been updated.
#
# Sourced by check-update-devenv-repo.sh (the start-of-shell update check) and by
# the devenv-update shell function, so both follow one routine.
#
# The required action comes from the highest-priority "Devenv-Action" trailer
# across the pulled commits:
#
#   nothing    no further action (the default when no trailer is present)
#   restart    the dev container needs a restart
#   bootstrap  re-run bootstrap (implies a restart)
#   recreate   rebuild the dev container (implies bootstrap and restart)

# Guard against multiple sourcing
if [ -n "${_DEVENV_POST_UPDATE_LOADED:-}" ]; then
    return 0
fi
_DEVENV_POST_UPDATE_LOADED=1

# The repo this file belongs to: located from the file itself, so a stale or
# foreign DEVENV_ROOT in the environment cannot point bootstrap elsewhere.
_DEVENV_POST_UPDATE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Integer priority of an action label (higher = more severe; -1 = unrecognised).
devenv_action_priority() {
    case "$1" in
        recreate)  echo 3 ;;
        bootstrap) echo 2 ;;
        restart)   echo 1 ;;
        nothing)   echo 0 ;;
        *)         echo -1 ;;
    esac
}

# The Devenv-Action values of the commits NEW_REF has and OLD_REF lacks. After a
# rewritten history that range holds replayed copies of commits already pulled.
# A commit is skipped as such a copy only when one old-side commit has the same
# author, author date, Devenv-Action and patch, whitespace included: a replay
# keeps all of them, while an amend that changes any still counts. Nothing is
# skipped when the rewrite removed a commit (a revert the user had pulled, say):
# what they pulled no longer describes their container.
_devenv_patch_id() {
    local out
    out=$(git show --no-color --no-relative --no-show-signature --no-ext-diff --no-textconv --format='commit %H' "$1" 2>/dev/null | git patch-id --verbatim 2>/dev/null) || return 1
    printf '%s' "${out%% *}"
}

_devenv_new_actions() {
    local mark sha seen incoming meta old_sha old_meta old_id new_id copy removed=""
    local key='%an%x1f%at%x1f%(trailers:key=Devenv-Action,valueonly,separator=%x2C)'
    seen=$(git log --no-show-signature --format="%H%x1e$key" "${2}..${1}" 2>/dev/null)
    # Two commits can share author and second, so presence is judged by subject too.
    incoming=$(git log --no-show-signature --format='%an%x1f%at%x1f%s' "${1}..${2}" 2>/dev/null)
    while IFS= read -r old_meta; do
        if [ -n "$old_meta" ] && ! grep -qxF -- "$old_meta" <<<"$incoming"; then
            removed=1
        fi
    done < <(git log --no-show-signature --format='%an%x1f%at%x1f%s' "${2}..${1}" 2>/dev/null)
    git log --no-show-signature --right-only --cherry-mark --format='%m %H' "${1}...${2}" 2>/dev/null |
    while read -r mark sha; do
        if [ "$mark" = "=" ] && [ -z "$removed" ]; then
            copy=""
            meta=$(git log -1 --no-show-signature --format="$key" "$sha")
            while IFS=$'\x1e' read -r old_sha old_meta; do
                [ "$old_meta" = "$meta" ] || continue
                if old_id=$(_devenv_patch_id "$old_sha") && new_id=$(_devenv_patch_id "$sha") && [ "$old_id" = "$new_id" ] &&
                    { [ -n "$new_id" ] || git diff-tree --quiet -r "${sha}^" "$sha" 2>/dev/null; }; then
                    copy=1
                    break
                fi
            done <<<"$seen"
            [ -n "$copy" ] && continue
        fi
        git log -1 --no-show-signature --format='%(trailers:key=Devenv-Action,valueonly)' "$sha"
    done
}

# Print the highest-priority action named by a Devenv-Action trailer in OLD_REF..NEW_REF
# (NEW_REF defaults to HEAD), or "nothing" when there is none.
#
# Usage: devenv_highest_action OLD_REF [NEW_REF]
devenv_highest_action() {
    local old_ref="$1" new_ref="${2:-HEAD}" best="nothing" best_pri=0 action pri
    while IFS= read -r action; do
        [ -z "$action" ] && continue
        pri=$(devenv_action_priority "$action")
        if [ "$pri" -gt "$best_pri" ]; then
            best="$action"
            best_pri="$pri"
        fi
    done < <(_devenv_new_actions "$old_ref" "$new_ref" \
             | tr '[:upper:]' '[:lower:]' \
             | grep -v '^$')
    echo "$best"
}

# Offer to restart the dev container.
_devenv_offer_restart() {
    local restart_now
    read -rp "Do you want to restart the dev container now? (y/n): " restart_now
    case "$restart_now" in
        [Yy]*)
            if command -v docker >/dev/null 2>&1; then
                echo "Restarting dev container now..."
                nohup bash -c 'sleep 1; docker restart "$(hostname)"' >/dev/null 2>&1 &
            else
                echo "Docker CLI not found. Run: docker restart \"\$(hostname)\""
            fi
            ;;
        *)
            echo "Skipping restart. Run: docker restart \"\$(hostname)\""
            ;;
    esac
}

# Carry out the post-update action for the commits pulled since OLD_REF.
#
# Usage: devenv_post_update OLD_REF [NEW_REF] [SCAN_BASE]
#
# NEW_REF defaults to HEAD. SCAN_BASE, when given, replaces OLD_REF as the
# scan range's lower bound: after an update onto a rewritten remote (a fork
# sync reset/rebase), OLD..HEAD would span the ENTIRE rewritten span —
# including months-old trailers — while SCAN_BASE is the pre-rewrite tip, so
# SCAN_BASE..NEW_REF covers exactly the new upstream commits.
#
# Returns 1 when a bootstrap the user asked for failed, 0 otherwise.
devenv_post_update() {
    local action bootstrap_script recreate_choice run_bootstrap_now
    local old_ref="$1" new_ref="${2:-HEAD}" scan_base="${3:-}"
    bootstrap_script="$_DEVENV_POST_UPDATE_ROOT/.devcontainer/bootstrap.sh"
    action=$(devenv_highest_action "${scan_base:-$old_ref}" "$new_ref")

    case "$action" in
        recreate)
            echo "Post-update action: recreate container"
            echo "Choose an option:"
            echo "  1) Recreate container now (recommended)"
            echo "  2) Restart container now"
            echo "  3) Skip"
            read -rp "Enter choice (1/2/3): " recreate_choice
            case "$recreate_choice" in
                1) echo "Run 'Dev Containers: Rebuild Container' in VS Code to recreate the container." ;;
                2) _devenv_offer_restart ;;
                *) echo "Skipping recreate/restart." ;;
            esac
            ;;
        bootstrap)
            echo "Post-update action: run bootstrap and restart container"
            read -rp "Do you want to run bootstrap now? (y/n): " run_bootstrap_now
            case "$run_bootstrap_now" in
                [Yy]*)
                    if "$bootstrap_script"; then
                        echo "Bootstrap completed successfully."
                        echo "Recommendation: restart the dev container to apply bootstrap changes."
                        _devenv_offer_restart
                    else
                        echo "Bootstrap failed. Please run $bootstrap_script manually."
                        return 1
                    fi
                    ;;
                *)
                    echo "Skipping bootstrap. Run $bootstrap_script when ready."
                    ;;
            esac
            ;;
        restart)
            echo "Post-update action: restart container"
            _devenv_offer_restart
            ;;
        *)
            echo "Update complete."
            ;;
    esac
}
