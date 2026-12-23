#!/usr/bin/env bash
# durable: yes
set -euo pipefail

: "${HOME:=/root}"   # set -u guard: menu snippets read ${HOME}

# Install Postman, the desktop API client, from the vendor's tarball channel
# (dl.pstmn.io), pinned and checksum-verified like the other binary installers
# in this directory.
#
# Postman ships as a self-contained Electron app: the tarball is unpacked to
# /opt/Postman and linked onto the PATH as `postman`. It is a GUI, so it needs
# the container desktop (see the fluxbox menu entry below) and the usual
# Electron runtime libraries (GTK, NSS, GBM, ALSA) from the base image.
#
# Pins + digests live in tool-versions.bash (one edit, one review).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/../tool-versions.bash"

INSTALL_DIR="/opt/Postman"

# Idempotent: leave an install that already matches the pin alone.
if [[ -f "$INSTALL_DIR/app/resources/app/package.json" ]] \
  && grep -q "\"version\":\"${POSTMAN_VERSION}\"" "$INSTALL_DIR/app/resources/app/package.json"; then
  echo "Postman ${POSTMAN_VERSION} already installed, left as is"
  exit 0
fi

echo "Installing Postman ${POSTMAN_VERSION}..."

ARCH=$(uname -m)
case "$ARCH" in
  x86_64)        ARCH_SUFFIX="linux_64";    POSTMAN_SHA256="$POSTMAN_SHA256_AMD64" ;;
  aarch64|arm64) ARCH_SUFFIX="linux_arm64"; POSTMAN_SHA256="$POSTMAN_SHA256_ARM64" ;;
  *)
    echo "ERROR: Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

DOWNLOAD_URL="https://dl.pstmn.io/download/version/${POSTMAN_VERSION}/${ARCH_SUFFIX}"
TMP_TAR="$(mktemp -p "${TMPDIR:-/var/tmp}" --suffix=.tar.gz)"
EXTRACT_DIR="$(mktemp -d -p "${TMPDIR:-/var/tmp}")"
trap 'rm -rf "$TMP_TAR" "$EXTRACT_DIR"' EXIT

if ! curl -fsSL "$DOWNLOAD_URL" -o "$TMP_TAR"; then
  echo "ERROR: failed to download Postman from $DOWNLOAD_URL"
  exit 1
fi

# Verify the pinned checksum before anything is installed with sudo.
ACTUAL_SHA256="$(sha256sum "$TMP_TAR" | awk '{print $1}')"
if [[ "$ACTUAL_SHA256" != "$POSTMAN_SHA256" ]]; then
  echo "ERROR: Postman checksum mismatch for ${ARCH_SUFFIX}"
  echo "  expected: $POSTMAN_SHA256"
  echo "    actual: $ACTUAL_SHA256"
  exit 1
fi

if ! tar -xzf "$TMP_TAR" -C "$EXTRACT_DIR"; then
  echo "ERROR: failed to extract Postman"
  exit 1
fi

if [[ ! -x "$EXTRACT_DIR/Postman/Postman" ]]; then
  echo "ERROR: unexpected Postman archive layout (no Postman/Postman binary)"
  exit 1
fi

# Replace any previous version wholesale; the app dir is not user-editable.
sudo rm -rf "$INSTALL_DIR"
sudo mv "$EXTRACT_DIR/Postman" "$INSTALL_DIR"
sudo ln -sf "$INSTALL_DIR/Postman" /usr/local/bin/postman

if [[ ! -x /usr/local/bin/postman ]]; then
  echo "ERROR: Postman installation failed"
  exit 1
fi

if [[ -f "${HOME}/.fluxbox/menu" ]]; then
    devenv-desktop-menu-add-folder "Applications"
    devenv-desktop-menu-add-shortcut "Postman" "postman" "Applications"
fi

echo "Postman ${POSTMAN_VERSION} installed successfully (run: postman)"
