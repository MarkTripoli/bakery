#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
restriction=${BAKERY_USERNS_RESTRICTION_FILE:-/proc/sys/kernel/apparmor_restrict_unprivileged_userns}
export BAKERY_SERVER_UID="${BAKERY_SERVER_UID:-${SUDO_UID:-$(id -u)}}"
export BAKERY_SERVER_GID="${BAKERY_SERVER_GID:-${SUDO_GID:-$(id -g)}}"
if [ "$BAKERY_SERVER_UID" = 0 ] || [ "$BAKERY_SERVER_GID" = 0 ]; then
  echo "The server must not run as root. Run this as the user that owns the secrets key, or set BAKERY_SERVER_UID and BAKERY_SERVER_GID." >&2
  exit 64
fi
files=(-f "$root/infra/compose.yaml")
if [ -r "$restriction" ] && [ "$(< "$restriction")" = 1 ]; then
  files+=(-f "$root/infra/compose.apparmor.yaml")
  printf 'This host restricts user namespaces, so the server uses the AppArmor profile bakery-server. If it fails with "unable to apply apparmor profile", install and load it persistently: sudo install -m 0644 %s /etc/apparmor.d/bakery-server && sudo apparmor_parser -r -W /etc/apparmor.d/bakery-server\n' "$root/infra/exec-boundary/apparmor/bakery-server" >&2
fi
exec docker compose "${files[@]}" "$@"
