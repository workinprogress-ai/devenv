#!/bin/bash

# Guard against multiple sourcing.
if [ -n "${_COPILOT_KNOWLEDGE_LOADED:-}" ]; then
    return 0
fi
readonly _COPILOT_KNOWLEDGE_LOADED=1

# Provider layer: token resolution routes through the auth seam (#35/#36).
# Best-effort load; the fallback branch below covers stripped environments.
_ck_lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "$_ck_lib_dir/providers/provider-core.bash" ]; then
    # shellcheck disable=SC1091
    source "$_ck_lib_dir/providers/provider-core.bash"
    provider_load
fi
unset _ck_lib_dir

# The provider's http.extraheader value for git HTTPS operations, from its
# bootstrap hook (the scheme differs per provider). Prints nothing when the
# provider defines no hook.
# Usage: build_provider_git_auth_header <token>
build_provider_git_auth_header() {
    provider_load bootstrap 2>/dev/null
    provider_bootstrap_call git_auth_header "$1"
}

# Background non-blocking --ff-only pull for one synced Copilot-side repo.
# No-op when the checkout dir is not an initialized git repository.
# Usage: pull_copilot_side_repo_on_container_start <repo-dir> <label>
pull_copilot_side_repo_on_container_start() {
    local repo_dir="$1"
    local branch

    [ -d "$repo_dir/.git" ] || return 0

    branch=$(git -C "$repo_dir" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##')
    [ -n "$branch" ] || branch=$(git -C "$repo_dir" symbolic-ref --short HEAD 2>/dev/null)
    [ -n "$branch" ] || branch="main"

    # The toolbox root is two levels above the clone (copilot/knowledge, copilot/engineering); a toolbox that
    # predates the lock tool just pulls.
    local toolbox_root lock_tool=""
    toolbox_root=$(dirname "$(dirname "$repo_dir")")
    [ -f "$toolbox_root/tools/ts/devenv-guard-lock.ts" ] && lock_tool="$toolbox_root/tools/ts/devenv-guard-lock.ts"

    # Resolve the token through the provider auth seam — never from env,
    # never via raw gh. Same resolution as provider_secret_get (keychain
    # first; falls back to env only when the env token predates the seam
    # and no provider layer is loadable in this stripped context).
    local token=""
    if declare -F provider_secret_get >/dev/null; then
        token=$(provider_secret_get token 2>/dev/null) || true
    fi
    # setsid: the start script's terminal closes when the script ends and hangs up everything still attached to it.
    # nohup alone does not cover the lock tool, because Node resets SIGHUP to its default action.
    if [ -n "$token" ]; then
        # Accepted-risk: header transits git argv (ps-visible)
        # and the nohup env keeps it for the fetch duration — same
        # container-local mitigations as the bootstrap sync site.
        local header
        header=$(build_provider_git_auth_header "$token")
        setsid nohup env REPO_DIR="$repo_dir" BRANCH="$branch" HEADER="$header" LOCK_TOOL="$lock_tool" TOOLBOX="$toolbox_root" bash -c '
            git -C "$REPO_DIR" -c http.extraheader="$HEADER" fetch --prune origin >/dev/null 2>&1 || exit 0
            # The merge changes the toolbox'\''s read-only trees: it runs with them open, so it must not contact the remote,
            # where a stalled network would keep them open. This process is detached, so it never inherits a nesting token
            # that could outlive its holder.
            if [ -n "$LOCK_TOOL" ]; then
                env -u DEVENV_GUARD_LOCK_HELD DEVENV_TOOLBOX_ROOT="$TOOLBOX" node "$LOCK_TOOL" exec-unlocked -- git -C "$REPO_DIR" merge --ff-only "origin/$BRANCH" >/dev/null 2>&1 || true
            else
                git -C "$REPO_DIR" merge --ff-only "origin/$BRANCH" >/dev/null 2>&1 || true
            fi
        ' >/dev/null 2>&1 &
    else
        setsid nohup env REPO_DIR="$repo_dir" BRANCH="$branch" LOCK_TOOL="$lock_tool" TOOLBOX="$toolbox_root" bash -c '
            git -C "$REPO_DIR" fetch --prune origin >/dev/null 2>&1 || exit 0
            if [ -n "$LOCK_TOOL" ]; then
                env -u DEVENV_GUARD_LOCK_HELD DEVENV_TOOLBOX_ROOT="$TOOLBOX" node "$LOCK_TOOL" exec-unlocked -- git -C "$REPO_DIR" merge --ff-only "origin/$BRANCH" >/dev/null 2>&1 || true
            else
                git -C "$REPO_DIR" merge --ff-only "origin/$BRANCH" >/dev/null 2>&1 || true
            fi
        ' >/dev/null 2>&1 &
    fi
}

# Pull latest Copilot knowledge on container start (non-blocking).
# No-op when copilot/knowledge is not an initialized git repository.
pull_copilot_knowledge_on_container_start() {
    pull_copilot_side_repo_on_container_start "$1/copilot/knowledge"
}

# Pull latest engineering standards on container start (non-blocking).
# No-op when copilot/engineering is not an initialized git repository.
pull_copilot_engineering_on_container_start() {
    pull_copilot_side_repo_on_container_start "$1/copilot/engineering"
}
