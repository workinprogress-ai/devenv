#!/bin/bash

# host-dev-container-restart.sh — restart the dev container of this checkout.
#
# Run it on the host. Several dev containers may be running (other forks,
# other projects), so the container is found by the folder it was opened from:
# Dev Containers labels each container with devcontainer.local_folder. An exact
# match with this checkout's path wins; failing that, a single container whose
# folder has the same name and is not another checkout on this host. Anything
# ambiguous restarts nothing.
#
# The runtime is whichever of podman and docker has the container, so a host
# with both installed, or with docker aliased to podman, works too.
#
# Kept to bash 3.2 (macOS).
set -euo pipefail

LABEL="devcontainer.local_folder"

usage() {
    echo "Usage: $0"
    echo ""
    echo "Restarts the running dev container that was opened from this checkout,"
    echo "with podman or docker, whichever has it. Run it on the host."
}

case "${1:-}" in
    "") ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
esac

if [ "${DEVCONTAINER:-}" = "true" ] || [ -n "${REMOTE_CONTAINERS:-}" ]; then
    echo "Error: this is the inside of the dev container. Run this script on the host." >&2
    exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$script_dir")"
ROOT_REAL="$(cd "$ROOT" && pwd -P)"

# The last path component; Windows paths in a label use backslashes.
folder_name() {
    local path="${1//\\//}"
    path="${path%/}"
    printf '%s\n' "${path##*/}"
}

NAME="$(folder_name "$ROOT_REAL")"
found_runtime=0
listed=""

# Sets RUNTIME, MATCHES (one "id<TAB>folder" per line) and COUNT for the first
# runtime with a match of the given kind.
find_container() {
    local kind="$1" runtime out id folder
    MATCHES=""
    COUNT=0
    for runtime in podman docker; do
        command -v "$runtime" >/dev/null 2>&1 || continue
        found_runtime=1
        if ! out="$("$runtime" ps --filter "label=$LABEL" --format '{{.ID}}')"; then
            [ "$kind" = exact ] && echo "Warning: '$runtime ps' failed; skipping $runtime." >&2
            continue
        fi
        for id in $out; do
            folder="$("$runtime" inspect --format "{{index .Config.Labels \"$LABEL\"}}" "$id")" || continue
            if [ "$kind" = exact ]; then
                listed="$listed  $runtime  $id  $folder"$'\n'
                [ "${folder%/}" = "$ROOT" ] || [ "${folder%/}" = "$ROOT_REAL" ] || continue
            elif [ -d "$folder" ]; then
                # The folder is on this host, so its real path settles it: a
                # different one is another fork, whatever its name.
                [ "$(cd "$folder" && pwd -P)" = "$ROOT_REAL" ] || continue
            else
                [ "$(folder_name "$folder")" = "$NAME" ] || continue
            fi
            MATCHES="$MATCHES$id"$'\t'"$folder"$'\n'
            COUNT=$((COUNT + 1))
        done
        if [ "$COUNT" -gt 0 ]; then
            RUNTIME="$runtime"
            return 0
        fi
    done
    return 1
}

if ! find_container exact && ! find_container name; then
    if [ "$found_runtime" -eq 0 ]; then
        echo "Error: neither podman nor docker was found on this host." >&2
        exit 1
    fi
    echo "Error: no running dev container was opened from $ROOT_REAL." >&2
    if [ -n "$listed" ]; then
        echo "Running dev containers:" >&2
        printf '%s' "$listed" >&2
    fi
    exit 1
fi

if [ "$COUNT" -gt 1 ]; then
    echo "Error: $COUNT running dev containers match $ROOT_REAL; not guessing between them." >&2
    printf '%s' "$MATCHES" >&2
    echo "Restart the right one with: $RUNTIME restart <id>" >&2
    exit 1
fi

CONTAINER="${MATCHES%%$'\t'*}"
FOLDER="${MATCHES#*$'\t'}"
echo "Restarting dev container $CONTAINER (${FOLDER%$'\n'}) with $RUNTIME..."
"$RUNTIME" restart "$CONTAINER"
echo "Done. Reload the VS Code window if it does not reconnect by itself."
