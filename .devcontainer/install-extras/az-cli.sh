#!/usr/bin/env bash
# durable: yes
set -euo pipefail

# Install the Azure CLI (az) from Microsoft's apt repository, pinned to AZ_CLI_VERSION.
# The repo's signing key is accepted only when its fingerprint matches AZ_CLI_APT_KEY_FPR;
# apt then verifies the signed metadata and package hashes. amd64 and arm64 are supported,
# any other architecture fails loudly. An az that already reports the pinned version is
# left alone.
#
# Pins live in tool-versions.bash (one edit, one review).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/../tool-versions.bash"

case "$(uname -m)" in
  x86_64)        APT_ARCH="amd64" ;;
  aarch64|arm64) APT_ARCH="arm64" ;;
  *)
    echo "ERROR: Unsupported architecture: $(uname -m)" >&2
    exit 1
    ;;
esac

if command -v az &>/dev/null \
  && [ "$(az version --query '"azure-cli"' --output tsv 2>/dev/null || true)" = "$AZ_CLI_VERSION" ]; then
  echo "az ${AZ_CLI_VERSION} already installed, left as is"
  exit 0
fi

echo "Installing Azure CLI ${AZ_CLI_VERSION}..."

# shellcheck disable=SC1091
CODENAME="$(. /etc/os-release && echo "${VERSION_CODENAME:-}")"
if [ -z "$CODENAME" ]; then
  echo "ERROR: cannot determine the distribution codename from /etc/os-release" >&2
  exit 1
fi

for tool in curl gpg; do
  if ! command -v "$tool" &>/dev/null; then
    echo "ERROR: $tool is required (apt install $tool)" >&2
    exit 1
  fi
done

TMP_KEY="$(mktemp)"
trap 'rm -f "$TMP_KEY"' EXIT

if ! curl -fsSL https://packages.microsoft.com/keys/microsoft.asc -o "$TMP_KEY"; then
  echo "ERROR: failed to download the Microsoft signing key" >&2
  exit 1
fi

# Trust the key only if it carries exactly the pinned fingerprint.
if ! gpg --show-keys --with-colons "$TMP_KEY" | awk -F: '/^fpr/{print $10}' | grep -qx "$AZ_CLI_APT_KEY_FPR"; then
  echo "ERROR: the Microsoft signing key does not carry the pinned fingerprint ${AZ_CLI_APT_KEY_FPR}" >&2
  exit 1
fi

sudo install -d -m 755 /etc/apt/keyrings
gpg --dearmor < "$TMP_KEY" | sudo tee /etc/apt/keyrings/microsoft.gpg > /dev/null
sudo chmod 644 /etc/apt/keyrings/microsoft.gpg

echo "deb [arch=${APT_ARCH} signed-by=/etc/apt/keyrings/microsoft.gpg] https://packages.microsoft.com/repos/azure-cli/ ${CODENAME} main" \
  | sudo tee /etc/apt/sources.list.d/azure-cli.list > /dev/null

sudo apt-get update -y
sudo apt-get install -y "azure-cli=${AZ_CLI_VERSION}-1~${CODENAME}"

if ! command -v az &>/dev/null; then
  echo "ERROR: Azure CLI installation failed" >&2
  exit 1
fi

echo "Azure CLI installed successfully"
az version --query '"azure-cli"' --output tsv
