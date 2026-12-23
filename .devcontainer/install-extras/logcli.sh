#!/usr/bin/env bash
# durable: yes
set -euo pipefail

# Install logcli, Grafana Loki's command-line query client, from the Loki
# release channel (github.com/grafana/loki), pinned and checksum-verified —
# the same convention as every other binary installer in this directory
# (helm, k3d, telepresence, sops, age, uv).
#
# logcli queries a Loki endpoint over HTTP, so it targets any cluster whose
# Loki is reachable (remote staging, or a local port-forward); it needs no
# cluster factory. The pin tracks the Loki release the infra repo's
# helm/releases.yaml deploys (chart grafana/loki 6.45.0 = appVersion 3.5.7):
# re-pin together with that chart.
#
# Pins + digests live in tool-versions.bash (one edit, one review).
# Digests: the release's own SHA256SUMS file at the versioned URL.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/../tool-versions.bash"

echo "Installing logcli v${LOGCLI_VERSION}..."

# The release asset is a zip: refuse loudly when unzip is missing instead of
# failing later with a bare "command not found".
if ! command -v unzip &> /dev/null; then
  echo "ERROR: unzip is required to unpack the logcli release (apt install unzip)"
  exit 1
fi

ARCH=$(uname -m)
case "$ARCH" in
  x86_64)       ARCH_SUFFIX="amd64" ;;
  aarch64|arm64) ARCH_SUFFIX="arm64" ;;
  *)
    echo "ERROR: Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

LOGCLI_SHA256="$LOGCLI_SHA256_AMD64"
if [ "$ARCH_SUFFIX" = "arm64" ]; then
  LOGCLI_SHA256="$LOGCLI_SHA256_ARM64"
fi

DOWNLOAD_URL="https://github.com/grafana/loki/releases/download/v${LOGCLI_VERSION}/logcli-linux-${ARCH_SUFFIX}.zip"
TMP_ZIP="$(mktemp -p "${TMPDIR:-/var/tmp}" --suffix=.zip)"
EXTRACT_DIR="$(mktemp -d -p "${TMPDIR:-/var/tmp}")"
trap 'rm -rf "$TMP_ZIP" "$EXTRACT_DIR"' EXIT

if ! curl -fsSL "$DOWNLOAD_URL" -o "$TMP_ZIP"; then
  echo "ERROR: failed to download logcli from $DOWNLOAD_URL"
  exit 1
fi

# Verify the pinned checksum before installing with sudo.
ACTUAL_SHA256="$(sha256sum "$TMP_ZIP" | awk '{print $1}')"
if [[ "$ACTUAL_SHA256" != "$LOGCLI_SHA256" ]]; then
  echo "ERROR: logcli checksum mismatch for ${ARCH_SUFFIX}"
  echo "  expected: $LOGCLI_SHA256"
  echo "    actual: $ACTUAL_SHA256"
  exit 1
fi

if ! unzip -q "$TMP_ZIP" -d "$EXTRACT_DIR"; then
  echo "ERROR: failed to extract logcli"
  exit 1
fi

# install(1): atomically places a root-owned 755 binary (mktemp files are
# 0600 user-owned; chmod+mv would leave a user-writable file on PATH).
sudo install -m 755 "$EXTRACT_DIR/logcli-linux-${ARCH_SUFFIX}" /usr/local/bin/logcli

if ! command -v logcli &> /dev/null; then
  echo "ERROR: logcli installation failed"
  exit 1
fi

echo "logcli installed successfully"
logcli --version
