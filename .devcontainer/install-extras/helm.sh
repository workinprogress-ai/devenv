#!/usr/bin/env bash
# durable: yes
set -euo pipefail

# Install Helm package manager for Kubernetes, from the vendor's release
# channel (get.helm.sh), pinned and checksum-verified — the same convention
# as every other binary installer in this directory (k3d, telepresence,
# sops, age, uv).
#
# Why not the baltocdn apt repository (the previous route): that repo's TLS
# chain failed validation from the dev container (Let's Encrypt intermediate
# not resolvable against the container CA bundle; GitHub and the Debian/
# Microsoft mirrors validated fine — a baltocdn-specific chain problem,
# observed Dec 2026), and an apt-repo dependency adds a second failure
# class (repo reachability + chain trust) on top of the binary download.
# The vendor channel is versioned and digest-published: deterministic and
# verifiable, like the rest of the set.
#
# Pins + digests live in tool-versions.bash (one edit, one review).
# Digests: the vendor's own .sha256sum files at these versioned URLs.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/../tool-versions.bash"

echo "Installing Helm v${HELM_VERSION}..."

ARCH=$(uname -m)
case "$ARCH" in
  x86_64)       ARCH_SUFFIX="amd64" ;;
  aarch64|arm64) ARCH_SUFFIX="arm64" ;;
  *)
    echo "ERROR: Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

HELM_SHA256="$HELM_SHA256_AMD64"
if [ "$ARCH_SUFFIX" = "arm64" ]; then
  HELM_SHA256="$HELM_SHA256_ARM64"
fi

DOWNLOAD_URL="https://get.helm.sh/helm-v${HELM_VERSION}-linux-${ARCH_SUFFIX}.tar.gz"
TMP_TARBALL="$(mktemp -p "${TMPDIR:-/var/tmp}" --suffix=.tar.gz)"
EXTRACT_DIR="$(mktemp -d -p "${TMPDIR:-/var/tmp}")"
trap 'rm -rf "$TMP_TARBALL" "$EXTRACT_DIR"' EXIT

if ! curl -fsSL "$DOWNLOAD_URL" -o "$TMP_TARBALL"; then
  echo "ERROR: failed to download helm from $DOWNLOAD_URL"
  exit 1
fi

# Verify the pinned checksum before installing with sudo.
ACTUAL_SHA256="$(sha256sum "$TMP_TARBALL" | awk '{print $1}')"
if [[ "$ACTUAL_SHA256" != "$HELM_SHA256" ]]; then
  echo "ERROR: helm checksum mismatch for ${ARCH_SUFFIX}"
  echo "  expected: $HELM_SHA256"
  echo "    actual: $ACTUAL_SHA256"
  exit 1
fi

if ! tar xf "$TMP_TARBALL" -C "$EXTRACT_DIR"; then
  echo "ERROR: failed to extract helm"
  exit 1
fi

# install(1): atomically places a root-owned 755 binary (mktemp files are
# 0600 user-owned; chmod+mv would leave a user-writable file on PATH).
sudo install -m 755 "$EXTRACT_DIR/linux-${ARCH_SUFFIX}/helm" /usr/local/bin/helm

if ! command -v helm &> /dev/null; then
  echo "ERROR: helm installation failed"
  exit 1
fi

echo "helm installed successfully"
helm version --short
