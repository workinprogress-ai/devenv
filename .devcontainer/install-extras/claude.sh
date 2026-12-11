#!/usr/bin/env bash
# durable: yes
set -euo pipefail

# Install the Claude Code CLI (npm package @anthropic-ai/claude-code) onto the active node.
# Pinned to CLAUDE_CLI_VERSION from tool-versions.bash. A `claude` that already answers
# --version is left exactly as it is, so running this twice (or on a container that already
# has the command) never replaces a working command.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/../tool-versions.bash"

if existing=$(claude --version 2>/dev/null); then
  echo "claude already installed (${existing}), left as is"
  exit 0
fi

echo "Installing Claude Code CLI ${CLAUDE_CLI_VERSION}..."
CI=1 npm install -g "@anthropic-ai/claude-code@${CLAUDE_CLI_VERSION}"

echo "claude installed successfully"
claude --version
