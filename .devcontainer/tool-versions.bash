#!/bin/bash

_DEVENV_SELF_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# tool-versions.bash - Standardized tool and version management for devenv
# Sources this file to ensure consistent tool versions across the environment
# Version: 1.0.0
# Author: WorkInProgress.ai

# This script should be sourced in .bashrc and bootstrap.sh to ensure
# consistent Node.js and npm/pnpm versions across all environments.

# ============================================================================
# Node.js and NPM/PNPM Versions
# ============================================================================

# Node.js version (LTS "Jod" line, matches the dev container image)
# Update this when upgrading Node.js across the team
export NODE_VERSION="24.18.0"

# NPM version (ships with Node.js)
export NPM_VERSION="11.16.0"

# PNPM version - our standardized package manager
# IMPORTANT: Keep this synchronized across all environments
# 11.9.0 is the version baked into the dev container image; repos migrate
# their lockfiles forward to this generation via .repo/update.sh.
export PNPM_VERSION="11.9.0"

# ============================================================================
# Runtime-fetched tool versions
# ============================================================================
# Everything bootstrap downloads or installs by version is declared here, so a
# version bump is one edit in one file (and reviewable as such), never a hunt
# through install scripts.

# yq (YAML processor), a GitHub release tag. Pinned instead of resolving the
# latest release at install time, so every container gets the same binary.
export YQ_VERSION="v4.54.1"

# nvm installer tag (nvm-sh/nvm)
export NVM_VERSION="v0.39.5"

# turbo (npm package version)
export TURBO_VERSION="2.0.6"

# GitHub Copilot CLI (npm package @github/copilot version). Installed only when no
# working `copilot` command is already on the PATH.
export COPILOT_CLI_VERSION="1.0.120"

# Claude Code CLI (npm package @anthropic-ai/claude-code version), installed by the
# install-extras claude.sh script.
export CLAUDE_CLI_VERSION="2.1.337"

# doctl (DigitalOcean CLI), pinned GitHub release
export DOCTL_VERSION="2.7.0"

# uv (astral-sh/uv), pinned GitHub release — the Python tooling set's
# content: any Python project runs from it (uv-managed projects, uv run,
# uv sync). Installed by the install-extras python-tools.sh package.
export UV_VERSION="0.13.13"

# sops (getsops/sops), pinned GitHub release — the secrets pipeline
# (`envctl-init-secrets` encryption, sops --decrypt on apply/verify),
# local-cluster content. Installed by the install-extras
# local-cluster-stack.sh package. 3.10.x line: the flat-layout sops
# release the decrypt probe handles alongside 3.13+.
export SOPS_VERSION="3.10.2"

# age / age-keygen (FiloSottile/age), pinned GitHub release — the age key
# pair envctl-init-secrets generates, local-cluster content. 1.2.x line:
# matches the environment contract in the infra docs. Installed by the
# install-extras local-cluster-stack.sh package.
export AGE_VERSION="1.2.1"

# helm (helm/helm), pinned release on the vendor channel (get.helm.sh)
# — the Kubernetes package manager (remote-capable client). 3.22.x line:
# matches the environment contract in the infra docs. Installed by the
# install-extras kubernetes-tools.sh set. The baltocdn apt repo (the old
# route) was replaced by this channel after its TLS chain failed from
# the dev container (Dec 2026).
export HELM_VERSION="3.22.0"

# terraform (hashicorp/terraform), pinned release on the vendor channel
# (releases.hashicorp.com). Installed by the install-extras terraform.sh
# script, which the kubernetes-tools.sh set runs last. It is an extra, not a
# setup step, because HashiCorp's hosts refuse some regions and a setup step
# that fails there aborts the whole first run.
export TERRAFORM_VERSION="1.17.3"

# logcli (grafana/loki), pinned GitHub release — Loki's command-line query
# client, the read path of the operate toolbox's log query (`obs-logs` hands
# its arguments straight to it). 3.5.x line: the Loki release the infra repo's
# helm/releases.yaml deploys (chart grafana/loki 6.45.0 = appVersion 3.5.7);
# re-pin together with that chart. Installed by the install-extras
# kubernetes-tools.sh set.
export LOGCLI_VERSION="3.5.7"

# Postman (desktop API client), pinned release on the vendor channel
# (dl.pstmn.io). Installed by the install-extras postman.sh script. The
# versioned URL serves the same bytes as the "latest" URL did at pin time.
export POSTMAN_VERSION="12.40.4"

# Azure CLI (az), pinned package from Microsoft's apt repo
# (packages.microsoft.com/repos/azure-cli), installed by the install-extras
# az-cli.sh script. The repo's signing key is trusted only when its fingerprint
# equals the one below (Microsoft's published signing key); apt then verifies the
# signed repo metadata and the package hashes, so no separate digest is pinned.
export AZ_CLI_VERSION="2.94.1"
export AZ_CLI_APT_KEY_FPR="BC528686B50D79E339D3721CEB3E94ADBE1229CF"

# .NET SDK channels installed side by side (space-separated, passed to
# dotnet-install.sh one at a time)
export DOTNET_CHANNELS="8.0 9.0 10.0 11.0"

# Kubernetes apt repository track (pkgs.k8s.io minor release line); this
# decides which kubectl minor version apt offers
export K8S_APT_TRACK="v1.31"

# ============================================================================
# Download verification pins (sha256)
# ============================================================================
# Downloads of deterministic artifacts (a versioned URL whose content does not
# change) are verified against these digests before they are used; a mismatch
# aborts the install (see download_verified in bootstrap.bash). Bumping a
# version above means re-deriving its digest below in the same edit. Each pin
# records where its digest came from.

# yq ${YQ_VERSION} linux binaries. Source: the release's own `checksums` file
# (https://github.com/mikefarah/yq/releases/download/v4.54.1/checksums, the
# SHA-256 column per `checksums_hashes_order`); also equal to the hash of the
# downloaded binaries.
export YQ_SHA256_AMD64="8e34fc298390875de416e6a4afcb8cabeceb25d9aa8506c1a2f9353cf702ea5f"
export YQ_SHA256_ARM64="189088da0c6429ec5178dfaab1a114805f6cab0b61b165ab236efedf1d57a71b"

# nvm ${NVM_VERSION} install.sh. nvm publishes no checksum; this is the hash
# of https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.5/install.sh, equal to
# the hash from an independent mirror
# (https://cdn.jsdelivr.net/gh/nvm-sh/nvm@v0.39.5/install.sh).
export NVM_INSTALL_SHA256="69da4f89f430cd5d6e591c2ccfa2e9e3ad55564ba60f651f00da85e04010c640"

# doctl ${DOCTL_VERSION} linux tarballs. Source: release asset digests from
# https://github.com/digitalocean/doctl/releases/download/v2.7.0/doctl-2.7.0-checksums.sha256
export DOCTL_SHA256_AMD64="1033caac941fe6238aa3b3170ac2651117ab259f2eaaa87a252164ed4df405ee"
export DOCTL_SHA256_ARM64="11d5a025183a64a415b1b72a97dc6356c3f8decaa402f61e5f769175cf7cd616"

# uv ${UV_VERSION} linux tarballs. Source: the release API's published asset
# digests (https://api.github.com/repos/astral-sh/uv/releases/tags/0.13.13);
# also equal to the sha256 of the downloaded tarballs.
export UV_SHA256_AMD64="f5721ccf97321af0b405ca7d615a830a332848e3dfb293bcd93e95c829ab37a9"
export UV_SHA256_ARM64="0fde2c32458c8679c6abfd391a99a3c313527d777859ac2331aa9882bff0aa9e"

# sops ${SOPS_VERSION} linux binaries (bare assets, no published checksum
# file). Source: the sha256 of the downloaded assets at this pin, derived at
# pin time and stable since (versioned URLs).
export SOPS_SHA256_AMD64="79b0f844237bd4b0446e4dc884dbc1765fc7dedc3968f743d5949c6f2e701739"
export SOPS_SHA256_ARM64="e91ddc04e6a78f5aed9e4fc347a279b539c43b74d99e6b8078e2f2f6f5b309f5"

# age ${AGE_VERSION} linux tarballs. Source: the sha256 of the downloaded
# tarballs at this pin (the release's .proof files are signatures, not
# checksums; the tarball digests below were derived from the downloaded
# bytes and are stable at these versioned URLs).
export AGE_SHA256_AMD64="7df45a6cc87d4da11cc03a539a7470c15b1041ab2b396af088fe9990f7c79d50"
export AGE_SHA256_ARM64="57fd79a7ece5fe501f351b9dd51a82fbee1ea8db65a8839db17f5c080245e99f"

# helm ${HELM_VERSION} linux tarballs. Source: the vendor's own published
# checksums at the versioned URLs
# (https://get.helm.sh/helm-v3.22.0-linux-amd64.tar.gz.sha256sum and the
# arm64 sibling — the get.helm.sh release channel).
export HELM_SHA256_AMD64="1e4ab49e429626cf6c6958d914248b78c9730803c2751b87627e171dc800e7bb"
export HELM_SHA256_ARM64="f14e804dfee240f55525b667488fe9adca349e63e00c9af634c0beb1421ac310"

# terraform ${TERRAFORM_VERSION} linux zips. Source: the vendor's own published
# checksums at the versioned URL
# (https://releases.hashicorp.com/terraform/1.17.3/terraform_1.17.3_SHA256SUMS,
# the terraform_1.17.3_linux_amd64.zip and terraform_1.17.3_linux_arm64.zip lines).
export TERRAFORM_SHA256_AMD64="c020da3e2b9e6ab1484119034bfe4233aa2b1669fc10e2455edded020ccd0510"
export TERRAFORM_SHA256_ARM64="f776c79bfd8ab9c2ddef36a2a2c27b8b44f9cd0ab56f7e6ce1e39e5884a985db"

# logcli ${LOGCLI_VERSION} linux zips. Source: the release's own SHA256SUMS
# at the versioned URL
# (https://github.com/grafana/loki/releases/download/v3.5.7/SHA256SUMS,
# the logcli-linux-amd64.zip and logcli-linux-arm64.zip lines).
export LOGCLI_SHA256_AMD64="ab2feb3995f0ecf38b6d484b0d786d6ace95c35360d14a9f52913886e5a37dd2"
export LOGCLI_SHA256_ARM64="ec36ca0d05fe247fc5551e75c4fbc79f80470fe543b9dc61df77d1a089eca8b7"

# postman ${POSTMAN_VERSION} linux tarballs. Postman publishes no checksum, so
# these are the sha256 of the tarballs downloaded from the versioned URLs
# (https://dl.pstmn.io/download/version/12.40.4/linux_64 and the linux_arm64
# sibling) at pin time; the amd64 digest also equals the one served by the
# "latest" URL that day. They guard against later drift at the versioned URL,
# not against a bad first download.
export POSTMAN_SHA256_AMD64="29962061a4823dd8c81601c17030c91509951fa1be4ed4879357dfa2b4b61470"
export POSTMAN_SHA256_ARM64="3848b98810618a60c9fb7187c182dc47c0bd7d60d903b46b33500db9726739e2"

# .devcontainer/git-completion.bash is vendored, not downloaded: it is the
# unmodified contrib/completion/git-completion.bash from the git v2.55.0 tag
# (GPL-2.0, header kept), sha256
# cdb0883002cf02e2e9f3c6888341c7213eddb0b56729ef706719cd3d716fb753. To update it,
# replace the file from a newer tag in one reviewed change and update this note.
# It is excluded from lint-scripts: it is upstream code.

# Accepted exceptions: downloads that are NOT hash-verified, because their
# content changes at a stable URL, so a pinned digest would break the install
# the next time the publisher updates the file (a pin would have to be bumped
# by hand, with nothing to say what the new content is):
#   - tailscale: https://tailscale.com/install.sh (extras/tailscale.sh), the
#     vendor's install script, updated in place
#   - get.docker.com: the convenience script run by setup, updated in place
#   - dotnet-install: https://dot.net/v1/dotnet-install.sh, updated in place
#   - getvsdbg: https://aka.ms/getvsdbgsh (download-csharp-debugger.sh), a
#     redirect to the current debugger installer
# Revisit an exception when its publisher offers a versioned URL or a
# published checksum.

# ============================================================================
# Tool Paths and Aliases
# ============================================================================

# Use pnpm as primary package manager
export NPM_CLIENT="pnpm"

# ============================================================================
# Environment Configuration
# ============================================================================

# Disable strict TLS (only if needed for corporate environments)
# Uncomment if you see NODE_TLS_REJECT_UNAUTHORIZED errors
# export NODE_TLS_REJECT_UNAUTHORIZED=0

# Node.js cache directory
export NODE_CACHE_DIR="${DEVENV_ROOT:-$_DEVENV_SELF_ROOT}/.debug/node-cache"
mkdir -p "$NODE_CACHE_DIR"

# NPM cache configuration
export npm_config_cache="${NODE_CACHE_DIR}/npm"

# PNPM configuration
export PNPM_HOME="${DEVENV_ROOT:-$_DEVENV_SELF_ROOT}/.debug/pnpm"
export PNPM_STORE_DIR="${DEVENV_ROOT:-$_DEVENV_SELF_ROOT}/.debug/pnpm-store"

# PNPM non-interactive safety: pnpm must never block a headless session on a
# confirmation prompt (module purge, build-approval, etc.). CI mode disables
# interactive prompts and fails fast instead.
export CI="${CI:-true}"

# ============================================================================
# Version Verification Functions
# ============================================================================

# Verify Node.js version matches expected
verify_node_version() {
    local current_version
    current_version=$(node -v 2>/dev/null | cut -d'v' -f2)
    
    if [ -z "$current_version" ]; then
        echo "WARNING: Node.js is not installed" >&2
        return 1
    fi
    
    # Extract major.minor.patch
    local expected="${NODE_VERSION}"
    local expected_major
    expected_major=$(echo "$expected" | cut -d. -f1)
    local expected_minor
    expected_minor=$(echo "$expected" | cut -d. -f2)
    local current_major
    current_major=$(echo "$current_version" | cut -d. -f1)
    local current_minor
    current_minor=$(echo "$current_version" | cut -d. -f2)
    
    # Check major.minor match (patch can differ)
    if [ "$expected_major" != "$current_major" ] || [ "$expected_minor" != "$current_minor" ]; then
        echo "WARNING: Node.js version mismatch" >&2
        echo "  Expected: $expected (major.minor)" >&2
        echo "  Got: $current_version" >&2
        return 1
    fi
    
    return 0
}

# Verify PNPM version matches expected
verify_pnpm_version() {
    local current_version
    current_version=$(pnpm -v 2>/dev/null)
    
    if [ -z "$current_version" ]; then
        echo "WARNING: PNPM is not installed" >&2
        return 1
    fi
    
    if [ "$current_version" != "$PNPM_VERSION" ]; then
        echo "WARNING: PNPM version mismatch" >&2
        echo "  Expected: $PNPM_VERSION" >&2
        echo "  Got: $current_version" >&2
        return 1
    fi
    
    return 0
}

# Reclaim ownership of a stale pre-installed global pnpm module. The node
# devcontainer feature installs pnpm as root during image build; npm run as
# the current user then can't rename/replace it in place and fails EACCES.
# Safe to call even when no such directory exists.
reclaim_global_pnpm_ownership() {
    local npm_global_pnpm
    npm_global_pnpm="$(npm root -g 2>/dev/null)/pnpm"
    if [ -e "$npm_global_pnpm" ] && [ "$(stat -c '%U' "$npm_global_pnpm" 2>/dev/null)" != "$(whoami)" ]; then
        sudo chown -R "$(whoami)":"$(whoami)" "$npm_global_pnpm"
    fi
}

# Install or update tools to expected versions
ensure_tool_versions() {
    echo "Checking tool versions..."
    
    # Check Node.js
    if ! verify_node_version 2>/dev/null; then
        echo "Installing Node.js $NODE_VERSION..."
        # nvm is a shell function loaded from nvm.sh, not a PATH executable.
        # bootstrap.bash only sources it in interactive shells, so load it
        # here too since ensure_tool_versions may run non-interactively.
        if ! command -v nvm &> /dev/null; then
            export NVM_DIR="${NVM_DIR:-/usr/local/share/nvm}"
            # shellcheck disable=SC1091
            [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
        fi
        if command -v nvm &> /dev/null; then
            # Converge the `current` symlink onto the repaired version so
            # login shells resolving node via the symlink see the fix.
            export NVM_SYMLINK_CURRENT=true
            nvm install "$NODE_VERSION"
            nvm use "$NODE_VERSION"
            nvm alias default "$NODE_VERSION"
        else
            echo "ERROR: nvm not found, cannot install Node.js" >&2
            return 1
        fi
    fi
    
    # Check PNPM
    if ! verify_pnpm_version 2>/dev/null; then
        echo "Installing PNPM $PNPM_VERSION..."
        reclaim_global_pnpm_ownership
        npm install -g "pnpm@$PNPM_VERSION" 2>&1 | grep -v 'NODE_TLS_REJECT_UNAUTHORIZED'
    fi
    
    echo "Tool versions verified"
    return 0
}

# ============================================================================
# Information Functions
# ============================================================================

# Display current tool versions
show_tool_versions() {
    echo "========================================="
    echo "Tool Versions"
    echo "========================================="
    echo "Standard Versions:"
    echo "  Node.js: $NODE_VERSION"
    echo "  NPM: $NPM_VERSION"
    echo "  PNPM: $PNPM_VERSION"
    echo ""
    echo "Current Installed Versions:"
    if command -v node &> /dev/null; then
        echo "  Node.js: $(node -v)"
    else
        echo "  Node.js: NOT INSTALLED"
    fi
    
    if command -v npm &> /dev/null; then
        echo "  NPM: $(npm -v)"
    else
        echo "  NPM: NOT INSTALLED"
    fi
    
    if command -v pnpm &> /dev/null; then
        echo "  PNPM: $(pnpm -v)"
    else
        echo "  PNPM: NOT INSTALLED"
    fi
    echo "========================================="
}

# Export functions so they're available to sourcing scripts (bash only — zsh does not support export -f)
if [[ -n "${BASH_VERSION:-}" ]]; then
    export -f verify_node_version
    export -f verify_pnpm_version
    export -f reclaim_global_pnpm_ownership
    export -f ensure_tool_versions
    export -f show_tool_versions
fi
