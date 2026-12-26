#!/usr/bin/env bash
# tailscale-key-update — rotate the Tailscale auth key and re-authenticate the
# daemon. Installed into tools/custom/ by `install-extras tailscale`.
set -euo pipefail

DEVENV_ROOT="${DEVENV_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"

usage() {
  echo "Usage: tailscale-key-update [AUTH_KEY] | --help"
  echo ""
  echo "Rotate the Tailscale Reusable Auth Key and reconnect the node."
  echo "With AUTH_KEY: non-interactive. Without: prompts on the terminal."
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  -*) echo "ERROR: unknown option: $1" >&2; exit 2 ;;
esac

key="${1:-}"
if [ -z "$key" ]; then
  read -r -s -p "Paste new Reusable Auth Key: " key || true
  echo ""
fi
if [ -z "$key" ]; then
  echo "ERROR: no key provided; nothing was changed" >&2
  exit 2
fi
if [[ "$key" != tskey-* ]]; then
  echo "ERROR: invalid key format; Tailscale auth keys start with 'tskey-'" >&2
  exit 2
fi

hostname_now="$(tailscale status --json 2>/dev/null | grep -o '"HostName": "[^"]*"' | head -n 1 | cut -d'"' -f4 || true)"
[ -n "$hostname_now" ] || hostname_now="devbox-$(hostname)"

"$DEVENV_ROOT/tools/devenv-add-env-vars" "TS_AUTHKEY=$key"

echo "Re-authenticating the Tailscale daemon as $hostname_now..."
if ! sudo tailscale up --authkey="$key" --hostname="$hostname_now" --accept-routes --reset; then
  echo "ERROR: failed to authenticate; check that the key is valid and not expired" >&2
  exit 1
fi
echo "Tailscale is re-connected."
