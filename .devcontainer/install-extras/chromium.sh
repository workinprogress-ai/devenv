#!/usr/bin/env bash
# durable: yes
set -euo pipefail

: "${HOME:=/root}"   # set -u guard: menu snippets read ${HOME}

# Install Chromium web browser
# Chromium is the open-source browser that Chrome is based on.
# Useful for testing and web development in the container desktop environment.

sudo apt-get update -y
sudo apt-get install -y chromium

if [[ -f "${HOME}/.fluxbox/menu" ]]; then
    devenv-desktop-menu-add-folder "Applications"
    devenv-desktop-menu-add-shortcut "Chromium" "chromium" "Applications"
fi