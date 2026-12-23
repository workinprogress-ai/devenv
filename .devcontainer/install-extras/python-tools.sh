#!/usr/bin/env bash
# durable: yes
set -euo pipefail

# python-tools.sh — the Python tooling set: uv (astral-sh/uv), the
# all-in-one Python package/project manager. Any Python project in the
# workspace runs from it (uv-managed projects, `uv run`, `uv sync`); this
# set is independent of any particular Python consumer.
#
# Version pins live in tool-versions.bash (one edit, one review).
# Idempotent: the pinned version already on PATH is skipped with a note.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/../tool-versions.bash"

echo "Installing the Python tooling set (uv)..."

ARCH=$(uname -m)
case "$ARCH" in
  x86_64)       UV_ARCH="x86_64" ;;
  aarch64|arm64) UV_ARCH="aarch64" ;;
  *)
    echo "ERROR: Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

UV_VERSION="0.13.13"
case "$UV_ARCH" in
  x86_64)   UV_SHA256="$UV_SHA256_AMD64" ;;
  aarch64)  UV_SHA256="$UV_SHA256_ARM64" ;;
esac

if command -v uv &>/dev/null && [ "$(uv --version 2>/dev/null | awk '{print $2}')" = "$UV_VERSION" ]; then
  echo "• uv ${UV_VERSION} already installed — skipping"
else
  echo "• Installing uv ${UV_VERSION}..."
  tmp_uv="$(mktemp -p "${TMPDIR:-/var/tmp}" --suffix=.tar.gz)"
  dir_uv="$(mktemp -d -p "${TMPDIR:-/var/tmp}")"
  trap 'rm -rf "$tmp_uv" "$dir_uv"' EXIT
  URL="https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${UV_ARCH}-unknown-linux-gnu.tar.gz"
  if ! curl -fsSL "$URL" -o "$tmp_uv"; then
    echo "ERROR: failed to download uv from ${URL}"
    exit 1
  fi
  actual_uv="$(sha256sum "$tmp_uv" | awk '{print $1}')"
  if [[ "$actual_uv" != "$UV_SHA256" ]]; then
    echo "ERROR: uv checksum mismatch"
    echo "  expected: ${UV_SHA256}"
    echo "    actual: ${actual_uv}"
    exit 1
  fi
  tar xf "$tmp_uv" -C "$dir_uv"
  sudo install -m 755 "$dir_uv/uv-${UV_ARCH}-unknown-linux-gnu/uv" /usr/local/bin/uv
  sudo ln -sf /usr/local/bin/uv /usr/local/bin/uvx
fi
uv --version

echo ""
echo "Python tooling set installed (uv):"
uv --version
