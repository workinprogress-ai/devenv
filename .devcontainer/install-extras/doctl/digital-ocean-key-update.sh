#!/usr/bin/env bash
# digital-ocean-key-update — rotate the Digital Ocean API token: log doctl in and
# keep a copy in .setup, so the doctl extra can log in again after a rebuild.
# Installed into tools/custom/ by `install-extras doctl`.
set -euo pipefail

DEVENV_ROOT="${DEVENV_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"

usage() {
  echo "Usage: digital-ocean-key-update | --help"
  echo ""
  echo "Rotate the Digital Ocean API token used by doctl. Paste it at the prompt,"
  echo "or pipe it on stdin: digital-ocean-key-update < token-file"
}

case "${1:-}" in
  "") ;;
  -h|--help) usage; exit 0 ;;
  *)
    echo "ERROR: the token is not accepted as an argument (it would appear in the process list); paste it at the prompt or pipe it on stdin" >&2
    exit 2
    ;;
esac

if ! command -v doctl >/dev/null 2>&1; then
  echo "ERROR: doctl is not installed. Run: install-extras doctl" >&2
  exit 1
fi

echo "Create a token at: https://cloud.digitalocean.com/account/api/tokens"
token=""
read -r -s -p "Paste Digital Ocean API token: " token || true
echo ""
if [ -z "$token" ]; then
  echo "ERROR: no token provided; nothing was changed" >&2
  exit 2
fi

# doctl validates the token before saving it, so a rejected one replaces nothing.
# The token goes through the environment, never argv.
if ! DIGITALOCEAN_ACCESS_TOKEN="$token" doctl auth init; then
  echo "ERROR: doctl did not accept the token; nothing was saved" >&2
  exit 1
fi

token_file="$DEVENV_ROOT/.setup/digitalocean_token.txt"
mkdir -p "$(dirname "$token_file")"
( umask 077; printf '%s\n' "$token" > "$token_file" )
chmod 600 "$token_file"
echo "doctl is logged in with the new token."
