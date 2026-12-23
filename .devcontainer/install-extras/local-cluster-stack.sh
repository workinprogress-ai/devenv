#!/usr/bin/env bash
# durable: yes
set -euo pipefail

# local-cluster-stack.sh — the local-only cluster stack, complete in one
# package: what a machine that RUNS its own local Kubernetes cluster needs
# beyond the remote-capable administration set.
#
# Content:
#   - k3d       — the local-cluster factory (docker-in-docker k3s clusters)
#   - sops      — the secrets pipeline (encrypted files decrypted at apply)
#   - age/age-keygen — the key pair that pipeline encrypts to
#
# And it composes kubernetes-tools.sh (k9s, telepresence, helm — the
# remote-capable clients a local cluster still uses: inspect it, intercept
# it, install releases into it). Net: one command stands up the whole
# local-cluster workflow.
#
# Idempotent: already-installed binaries at the pinned version are skipped
# with a note, so re-running converges.
#
# Version pins live in tool-versions.bash (one edit, one review).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/../tool-versions.bash"

echo "Installing the local-cluster stack (k3d, sops, age/age-keygen + the kubernetes-tools set)..."
echo ""

ARCH=$(uname -m)
case "$ARCH" in
  x86_64)       ARCH_SUFFIX="amd64" ;;
  aarch64|arm64) ARCH_SUFFIX="arm64" ;;
  *)
    echo "ERROR: Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

# ---------------------------------------------------------------------------
# helper: verified download → /usr/local/bin
# ---------------------------------------------------------------------------
install_verified_binary() {
  local name="$1" url="$2" expected_sha256="$3" dest="$4"
  local tmp; tmp="$(mktemp -p "${TMPDIR:-/var/tmp}")"
  # EXIT covers an interrupt or a failing command, which skip RETURN. The path is expanded now: the local is gone by then.
  # shellcheck disable=SC2064
  trap "rm -f '$tmp'" RETURN EXIT
  if ! curl -fsSL "$url" -o "$tmp"; then
    echo "ERROR: failed to download ${name} from ${url}"
    return 1
  fi
  local actual; actual="$(sha256sum "$tmp" | awk '{print $1}')"
  if [[ "$actual" != "$expected_sha256" ]]; then
    echo "ERROR: ${name} checksum mismatch"
    echo "  expected: ${expected_sha256}"
    echo "    actual: ${actual}"
    return 1
  fi
  sudo install -m 755 "$tmp" "$dest"
}

# ---------------------------------------------------------------------------
# k3d — the local-cluster factory (docker-in-docker k3s)
# ---------------------------------------------------------------------------
echo "==> install-extras: k3d"
bash "${SCRIPT_DIR}/k3d.sh"

# ---------------------------------------------------------------------------
# sops — the encrypted-secrets pipeline (bare binary asset; the digests in
# tool-versions.bash are the sha256 of the downloaded assets)
# ---------------------------------------------------------------------------
SOPS_VERSION="3.10.2"
case "$ARCH_SUFFIX" in
  amd64) SOPS_SHA256="$SOPS_SHA256_AMD64" ;;
  arm64) SOPS_SHA256="$SOPS_SHA256_ARM64" ;;
esac
if command -v sops &>/dev/null && [ "$(sops --version 2>/dev/null | awk '{print $2}')" = "${SOPS_VERSION}" ]; then
  echo "• sops ${SOPS_VERSION} already installed — skipping"
else
  echo "• Installing sops ${SOPS_VERSION}..."
  install_verified_binary \
    "sops" \
    "https://github.com/getsops/sops/releases/download/v${SOPS_VERSION}/sops-v${SOPS_VERSION}.linux.${ARCH_SUFFIX}" \
    "$SOPS_SHA256" \
    "/usr/local/bin/sops"
fi
sops --version

# ---------------------------------------------------------------------------
# age / age-keygen — the encryption keys (both ship in one tarball)
# ---------------------------------------------------------------------------
AGE_VERSION="1.2.1"
case "$ARCH_SUFFIX" in
  amd64) AGE_SHA256="$AGE_SHA256_AMD64" ;;
  arm64) AGE_SHA256="$AGE_SHA256_ARM64" ;;
esac
AGE_URL="https://github.com/FiloSottile/age/releases/download/v${AGE_VERSION}/age-v${AGE_VERSION}-linux-${ARCH_SUFFIX}.tar.gz"
age_installed() {
  command -v age &>/dev/null \
    && [ "$(age --version 2>/dev/null)" = "v${AGE_VERSION}" ] \
    && command -v age-keygen &>/dev/null
}
if age_installed; then
  echo "• age ${AGE_VERSION} already installed — skipping"
else
  echo "• Installing age ${AGE_VERSION} (age + age-keygen)..."
  tmp_age="$(mktemp -p "${TMPDIR:-/var/tmp}" --suffix=.tar.gz)"
  dir_age="$(mktemp -d -p "${TMPDIR:-/var/tmp}")"
  trap 'rm -rf "$tmp_age" "$dir_age"' EXIT
  if ! curl -fsSL "$AGE_URL" -o "$tmp_age"; then
    echo "ERROR: failed to download age from ${AGE_URL}"
    exit 1
  fi
  actual_age="$(sha256sum "$tmp_age" | awk '{print $1}')"
  if [[ "$actual_age" != "$AGE_SHA256" ]]; then
    echo "ERROR: age checksum mismatch"
    echo "  expected: ${AGE_SHA256}"
    echo "    actual: ${actual_age}"
    exit 1
  fi
  tar xf "$tmp_age" -C "$dir_age"
  sudo install -m 755 "$dir_age/age/age" /usr/local/bin/age
  sudo install -m 755 "$dir_age/age/age-keygen" /usr/local/bin/age-keygen
  rm -rf "$tmp_age" "$dir_age"
fi
age --version
age-keygen --version

# ---------------------------------------------------------------------------
# The remote-capable clients a local cluster still uses (k9s, telepresence,
# helm) — the composition.
# ---------------------------------------------------------------------------
echo ""
echo "==> install-extras: kubernetes-tools (k9s, telepresence, helm)"
bash "${SCRIPT_DIR}/kubernetes-tools.sh"

# ---------------------------------------------------------------------------
# The Python tooling set (uv) — the composition. Any Python project in the
# workspace runs from it; a local-cluster machine without Python tooling is
# fine (envctl's init.sh calls the packages explicitly too), but the common
# local-cluster workflow includes Python consumers, so the stack composes it.
# ---------------------------------------------------------------------------
echo ""
echo "==> install-extras: python-tools (uv)"
bash "${SCRIPT_DIR}/python-tools.sh"

echo ""
echo "local-cluster stack installed (k3d, sops, age, k9s, telepresence, helm, uv):"
k3d version
sops --version
age --version
k9s version --short 2>/dev/null || k9s version
telepresence version
helm version --short
uv --version
