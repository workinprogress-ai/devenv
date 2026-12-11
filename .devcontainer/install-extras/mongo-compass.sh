#!/usr/bin/env bash
# durable: yes
set -euo pipefail

: "${HOME:=/root}"   # set -u guard: menu snippets read ${HOME}

# Install MongoDB Compass GUI
# MongoDB Compass provides a graphical interface for exploring and managing MongoDB databases.
# Only available for AMD64 architecture: any other architecture fails loudly.

echo "# Installing MongoDB Compass"
echo "#############################################"

arch=$(uname -m)
case "$arch" in
    x86_64) ;;
    *)
        # Compass ships no Linux arm64 build (and nothing else is known): refuse
        # loudly instead of exiting 0 as if it had been installed.
        echo "ERROR: MongoDB Compass is only available for x86_64 (this machine: $arch)" >&2
        exit 1
        ;;
esac

devenv_root=${devenv:-/workspaces/devenv}
mkdir -p "$devenv_root/.installs"
cd "$devenv_root/.installs"

wget -O ./mongodb-compass.deb https://downloads.mongodb.com/compass/mongodb-compass_1.49.7_amd64.deb
sudo apt-get update -y
sudo apt-get install -y ./mongodb-compass.deb

if [[ -f "${HOME}/.fluxbox/menu" ]]; then
    devenv-desktop-menu-add-folder "Applications"
    devenv-desktop-menu-add-shortcut "MongoDB Compass" "mongodb-compass" "Applications"
fi
