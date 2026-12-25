#!/bin/bash
# sanity-check.sh - startup sanity checks.
#
# Sourced by the generated shell rc (checks run once per terminal tree, except
# the rebuild reminder and the open-toolbox warning, which every interactive
# shell shows) and executed by startup.sh at container start. Plain bash
# throughout: nothing in this file is eval-expanded. A failing check prints a loud warning but never
# blocks the shell. Helpers are unset at the end so nothing leaks into the
# caller's shell. The exported marker makes nested shells and re-sourcing skip
# the checks.

# A pending rebuild and an open toolbox are announced in every interactive shell. This must stay above
# the exported marker: VS Code passes its own environment, marker included, to
# each terminal it opens, so nothing below the marker runs there.
case $- in
    *i*)
        if [ -f "$HOME/.devenv_rebuild_required" ]; then
            # shellcheck source=./post-update.bash
            ( . "$DEVENV_ROOT/.devcontainer/post-update.bash" && devenv_rebuild_notice )
        fi
        # The subshell keeps its variables out of the caller's shell. No Node here: this runs in every new terminal.
        (
            root="$(cd "${DEVENV_ROOT:-/nonexistent}" 2>/dev/null && pwd -P)" || exit 0
            # A clone under repos/ is never locked.
            parent="${root%/*}"
            if [ "${parent##*/}" = repos ] && [ -d "${parent%/*}/.devcontainer" ]; then exit 0; fi
            # The lock opens .devcontainer first and closes the root last, so these two also show a writer that died half way.
            # The mode bits, not -w, which is always true for root; an entry of another user is never locked.
            # zsh reads this too: there "path" is the command search path, a leading 0 does not mean octal, and stat can be a builtin.
            is_open() {
                for dir in "$root" "$root/.devcontainer"; do
                    if [ -O "$dir" ] && (( 8#$(command stat -c %a "$dir") & 8#222 )); then return 0; fi
                done
                return 1
            }
            is_open || exit 0
            # Open on purpose: the user unlocked it, or a writer is running.
            state="$root/.runtime/guard-lock"
            [ ! -e "$state/user-unlocked" ] || exit 0
            pid=""
            [ ! -f "$state/writer.lock.d/holder" ] || read -r pid _ < "$state/writer.lock.d/holder"
            if [ -n "$pid" ] && [ -d "/proc/$pid" ]; then exit 0; fi
            # A writer may have locked it and left since the first look.
            is_open || exit 0
            echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
            echo "WARNING: THE TOOLBOX IS NOT LOCKED"
            echo "Agents can change the code and rules of the running devenv."
            echo ""
            echo "Lock it from your own terminal:"
            echo "  devenv-guard-lock lock --force"
            echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
        ) >&2
        ;;
esac

if [ -n "${DEVENV_SANITY_CHECKED:-}" ]; then
    # Sourced: return; executed (startup.sh): exit.
    # shellcheck disable=SC2317
    return 0 2>/dev/null || exit 0
fi
export DEVENV_SANITY_CHECKED=1

_sanity_run_time() {
    if [ ! -f "$1" ]; then
        echo "0"
    else
        cat "$1"
    fi
}

"$DEVENV_ROOT/.devcontainer/check-update-devenv-repo.sh"

# The container's bootstrap run time must match the repo's; a difference means
# the environment needs rebuilding.
if [ "$(_sanity_run_time "$HOME/.bootstrap_container_time")" != "$(_sanity_run_time "$DEVENV_ROOT/.runtime/.bootstrap_run_time")" ]; then
    echo "WARNING!!!!!  The container bootstrap run time does not match the repo bootstrap run time."
    echo "Please rebuild dev env!!!!!!!!!"
fi
unset -f _sanity_run_time

# ============================================================================
# Tool smoke checks. Failures print a loud warning but never block the shell.
# ============================================================================

# Declared tool versions must match reality (node/npm/pnpm; see
# tool-versions.bash). Version mismatches warn here; ensure_tool_versions at
# container start performs repairs. Skipped when the devenv root is unknown
# (sanity-check sourced outside the devenv workspace).
_smoke_root="${DEVENV_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
if [ -n "$DEVENV_ROOT" ] && [ -f "$_smoke_root/.devcontainer/tool-versions.bash" ]; then
    # shellcheck disable=SC1091
    . "$_smoke_root/.devcontainer/tool-versions.bash"
    if ! verify_node_version 2>/dev/null || ! verify_pnpm_version 2>/dev/null; then
        echo "WARNING!!!!!  Tool versions do not match the declared standard (expected node $NODE_VERSION / pnpm $PNPM_VERSION)."
        echo "Run 'ensure_tool_versions' to repair, or rebuild the dev container."
    fi
fi

# Core wrapper tooling must initialize (self-root contract). A broken wrapper
# surfaces at startup instead of mid-session. Resolved via the devenv root
# (PATH may not carry workspace tools yet at shell-init time).
if [ -x "$_smoke_root/tools/next-id" ]; then
    if ! "$_smoke_root/tools/next-id" --pattern 'sanity-{N}.md' --dir "${TMPDIR:-/tmp}" >/dev/null 2>&1; then
        echo "WARNING!!!!!  devenv wrapper 'next-id' failed to execute — workspace tool installation is broken."
    fi
elif [ -d "$_smoke_root/tools" ]; then
    echo "WARNING!!!!!  devenv wrapper 'next-id' not found at $_smoke_root/tools — workspace tool installation is broken."
fi
unset _smoke_root
