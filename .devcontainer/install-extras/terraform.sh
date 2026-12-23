#!/usr/bin/env bash
# durable: yes
set -euo pipefail

# Install Terraform from the vendor's release channel (releases.hashicorp.com),
# pinned and checksum-verified — the same convention as helm.sh and the other
# binary installers in this directory.
#
# This is an extra rather than a setup step because HashiCorp's hosts refuse
# some regions: a setup step that fails there aborts the whole first run, while
# a failing extra only costs the one tool. `terraform-plan` is the consumer.
#
# Pins + digests live in tool-versions.bash (one edit, one review).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/../tool-versions.bash"

echo "Installing Terraform v${TERRAFORM_VERSION}..."

ARCH=$(uname -m)
case "$ARCH" in
  x86_64)        ARCH_SUFFIX="amd64"; TERRAFORM_SHA256="$TERRAFORM_SHA256_AMD64" ;;
  aarch64|arm64) ARCH_SUFFIX="arm64"; TERRAFORM_SHA256="$TERRAFORM_SHA256_ARM64" ;;
  *)
    echo "ERROR: Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

DOWNLOAD_URL="https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_linux_${ARCH_SUFFIX}.zip"
TMP_ZIP="$(mktemp -p "${TMPDIR:-/var/tmp}" --suffix=.zip)"
EXTRACT_DIR="$(mktemp -d -p "${TMPDIR:-/var/tmp}")"
trap 'rm -rf "$TMP_ZIP" "$EXTRACT_DIR"' EXIT

if ! curl -fsSL "$DOWNLOAD_URL" -o "$TMP_ZIP"; then
  echo "ERROR: failed to download terraform from $DOWNLOAD_URL"
  echo "       HashiCorp's download hosts refuse some regions (sanctions); if this machine is in one, terraform cannot be installed here."
  exit 1
fi

# Verify the pinned checksum before installing with sudo.
ACTUAL_SHA256="$(sha256sum "$TMP_ZIP" | awk '{print $1}')"
if [[ "$ACTUAL_SHA256" != "$TERRAFORM_SHA256" ]]; then
  echo "ERROR: terraform checksum mismatch for ${ARCH_SUFFIX}"
  echo "  expected: $TERRAFORM_SHA256"
  echo "    actual: $ACTUAL_SHA256"
  exit 1
fi

if ! unzip -q -o "$TMP_ZIP" terraform -d "$EXTRACT_DIR"; then
  echo "ERROR: failed to extract terraform"
  exit 1
fi

# install(1): atomically places a root-owned 755 binary (mktemp files are
# 0600 user-owned; chmod+mv would leave a user-writable file on PATH).
sudo install -m 755 "$EXTRACT_DIR/terraform" /usr/local/bin/terraform

if ! command -v terraform &> /dev/null; then
  echo "ERROR: terraform installation failed"
  exit 1
fi

echo "terraform installed successfully"
terraform version | head -1
