#!/bin/bash

script_path=$(readlink -f "$0")
script_folder=$(dirname "$script_path")
toolbox_root=$(dirname "$script_folder")

STARTUP_TIME=$(date +%s)
export STARTUP_TIME

sudo sysctl fs.inotify.max_user_instances=524288 &>/dev/null
grep -q '^nameserver 8\.8\.8\.8' /etc/resolv.conf || echo 'nameserver 8.8.8.8' | sudo tee -a /etc/resolv.conf > /dev/null

source $toolbox_root/.runtime/env-vars.sh
# A restart ends every writer of the previous run, so a writer lock left behind is stale: clear it before any writer starts.
DEVENV_TOOLBOX_ROOT="$toolbox_root" node "$toolbox_root/tools/ts/setup-steps/guard-lock.ts" clear || echo "guard-lock clear failed; a stale writer lock may block updates until you run devenv-guard-lock lock --force" >&2
source "$toolbox_root/tools/lib/copilot-knowledge.bash"
#source $toolbox_root/.devcontainer/load-ssh.sh
pull_copilot_knowledge_on_container_start "$toolbox_root"
pull_copilot_engineering_on_container_start "$toolbox_root"
# Recompose the instructions so a pulled rule change is live; a composition error keeps the previous file.
DEVENV_TOOLBOX_ROOT="$toolbox_root" node "$toolbox_root/tools/ts/setup-steps/instructions-compose.ts" || echo "instructions-compose failed; the previous composed instructions stay in place" >&2
# Regenerate the command-guard tier snapshot so manifest changes from pulled
# repos are live at start; a failed regeneration keeps the previous snapshot.
DEVENV_TOOLBOX_ROOT="$toolbox_root" node "$toolbox_root/tools/ts/setup-steps/guard-snapshot.ts" || echo "guard-snapshot failed; the previous tier snapshot stays in place" >&2
# Match the command stand-ins to the snapshot and to the programs this container has; a failure leaves none, or the previous ones when the toolbox lock is busy, and every program runs.
DEVENV_TOOLBOX_ROOT="$toolbox_root" node "$toolbox_root/tools/ts/setup-steps/guard-stand-ins.ts" || echo "guard-stand-ins failed; the line above says whether commands still pass through stand-ins" >&2
nohup $toolbox_root/.devcontainer/load-docker.sh &>/dev/null &
nohup $toolbox_root/.devcontainer/background-check-devenv-updates.sh > /dev/null 2>&1 &

$toolbox_root/.devcontainer/sanity-check.sh

# Run organization-level custom startup (for forked repos)
if [ -f $toolbox_root/.devcontainer/org-custom-startup.sh ]; then
    echo "Running organization-level custom startup..."
    /bin/bash $toolbox_root/.devcontainer/org-custom-startup.sh
fi

# Run user-level custom startup (user-specific customizations)
if [ -f $toolbox_root/.runtime/user-custom/user-custom-startup.sh ]; then
    echo "Running user-level custom startup..."
    /bin/bash $toolbox_root/.runtime/user-custom/user-custom-startup.sh
fi

# Last: lock the toolbox's code and rule trees again (drops a user unlock; a writer still running relocks when it finishes).
DEVENV_TOOLBOX_ROOT="$toolbox_root" node "$toolbox_root/tools/ts/setup-steps/guard-lock.ts" final || echo "guard-lock failed; the toolbox trees may still be writable: run setup guard-lock" >&2
# One warning line when the locked trees drifted; never blocks (a background update may still be running, so a change can be in flight).
DEVENV_TOOLBOX_ROOT="$toolbox_root" node "$toolbox_root/tools/ts/setup-steps/guard-lock.ts" report || true



