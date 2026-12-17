#!/usr/bin/env bash
# Outer-devenv gate: a commit never happens in the running (outer) devenv.
#
# The outer devenv is a devenv checkout that sits directly under /workspaces.
# Changes to devenv are made in a clone under repos/, so every commit here is
# refused, with no bypass: DEVENV_GIT_DISABLE_CHECKS and the WIP lane do not
# apply. A clone is never refused, wherever it lives.
#
# Usage: outer-devenv-gate.sh [workspaces-parent]
# The optional argument names the folder that holds the outer devenv
# (default /workspaces). It exists for tests only; the hooks never pass it.
set -u

workspaces="${1:-/workspaces}"

root="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
root="$(cd "$root" && pwd -P)" || exit 0

parent="$(dirname "$root")"
outer="$(dirname "$parent")"

# A clone: parent folder named repos, and the folder above it is a devenv (holds .devcontainer).
if [ "$(basename "$parent")" = "repos" ] && [ -d "$outer/.devcontainer" ]; then
    exit 0
fi

if [ -d "$workspaces" ] && [ "$parent" = "$(cd "$workspaces" && pwd -P)" ]; then
    echo "Refused: this is the outer devenv ($root). A commit never happens here." >&2
    echo "Make the change in a clone under repos/ (see docs/Nested-Devenv-Development.md)." >&2
    exit 1
fi

exit 0
