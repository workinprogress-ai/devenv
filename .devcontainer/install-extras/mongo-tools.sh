#!/bin/bash
# durable: yes
set -euo pipefail

# Install MongoDB command-line tools
# Includes mongosh (MongoDB Shell), mongodump, mongorestore, and other database utilities.
# Supports both ARM64 and AMD64 architectures; any other architecture fails loudly.

arch=$(uname -m)
case "$arch" in
    x86_64)
        tools_url=https://fastdl.mongodb.org/tools/db/mongodb-database-tools-ubuntu2204-x86_64-100.9.4.deb
        shell_url=https://downloads.mongodb.com/compass/mongodb-mongosh_2.1.5_amd64.deb
        ;;
    aarch64|arm64)
        tools_url=https://fastdl.mongodb.org/tools/db/mongodb-database-tools-ubuntu2204-arm64-100.9.4.deb
        shell_url=https://downloads.mongodb.com/compass/mongodb-mongosh_2.1.5_arm64.deb
        ;;
    *)
        echo "ERROR: Unsupported architecture: $arch" >&2
        exit 1
        ;;
esac

tmp_dir=$(mktemp -d -p "${TMPDIR:-/var/tmp}")
trap 'rm -rf "$tmp_dir"' EXIT
cd "$tmp_dir"

wget -O mongo-tools.deb "$tools_url"
wget -O mongo-shell.deb "$shell_url"

sudo apt-get update -y
sudo apt-get install -y ./mongo-tools.deb
sudo apt-get install -y ./mongo-shell.deb

cd - >/dev/null 2>&1
