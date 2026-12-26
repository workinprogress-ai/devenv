#!/usr/bin/env bash
# durable: yes
set -euo pipefail

# Install doctl - DigitalOcean CLI tool
# This script adds the DigitalOcean repository and installs doctl

echo "Installing doctl (DigitalOcean CLI)..."

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/../tool-versions.bash"

# Detect architecture
ARCH=$(uname -m)
case "$ARCH" in
  x86_64)
    ARCH_SUFFIX="amd64"
    EXPECTED_SHA256="$DOCTL_SHA256_AMD64"
    ;;
  aarch64|arm64)
    ARCH_SUFFIX="arm64"
    EXPECTED_SHA256="$DOCTL_SHA256_ARM64"
    ;;
  *)
    echo "ERROR: Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

# Add DigitalOcean GPG key
if ! curl -fsSL https://repos.insights.digitalocean.com/sonar-agent.asc 2>/dev/null | gpg --dearmor 2>/dev/null | sudo tee /usr/share/keyrings/digitalocean.gpg > /dev/null 2>&1; then
  echo "ERROR: Failed to fetch and import DigitalOcean GPG key"
  exit 1
fi

# Add DigitalOcean repository
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/digitalocean.gpg] https://repos.insights.digitalocean.com/apt/do-agent main main" | sudo tee /etc/apt/sources.list.d/digitalocean.list > /dev/null

echo "Downloading doctl v${DOCTL_VERSION}..."

# Download and install doctl
DOWNLOAD_URL="https://github.com/digitalocean/doctl/releases/download/v${DOCTL_VERSION}/doctl-${DOCTL_VERSION}-linux-${ARCH_SUFFIX}.tar.gz"
TMP_TARBALL="$(mktemp -p "${TMPDIR:-/var/tmp}" --suffix=.tar.gz)"
trap 'rm -f "$TMP_TARBALL"' EXIT

if ! curl -fsSL "$DOWNLOAD_URL" -o "$TMP_TARBALL"; then
  echo "ERROR: Failed to download doctl from $DOWNLOAD_URL"
  exit 1
fi

# Verify the pinned checksum before installing with sudo
ACTUAL_SHA256="$(sha256sum "$TMP_TARBALL" | awk '{print $1}')"
if [[ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]]; then
  echo "ERROR: doctl checksum mismatch for ${ARCH_SUFFIX}"
  echo "  expected: $EXPECTED_SHA256"
  echo "    actual: $ACTUAL_SHA256"
  exit 1
fi

# Extract and install
if ! sudo tar xf "$TMP_TARBALL" -C /usr/local/bin; then
  echo "ERROR: Failed to extract doctl"
  exit 1
fi

rm -f "$TMP_TARBALL"

# Verify installation
if ! command -v doctl &> /dev/null; then
  echo "ERROR: doctl installation failed"
  exit 1
fi

echo "doctl installed successfully"
doctl version

DEVENV_ROOT="${DEVENV_ROOT:-$(cd "$SCRIPT_DIR/../.." && pwd)}"

# A saved token logs doctl in again, so a rebuild does not ask for it.
TOKEN_FILE="$DEVENV_ROOT/.setup/digitalocean_token.txt"
if [ -s "$TOKEN_FILE" ]; then
  DIGITALOCEAN_ACCESS_TOKEN="$(cat "$TOKEN_FILE")" doctl auth init \
    || echo "WARN: the saved DigitalOcean token was not accepted; run digital-ocean-key-update" >&2
fi

echo ""
echo "To set or change the DigitalOcean API token, run:"
echo "  digital-ocean-key-update"
