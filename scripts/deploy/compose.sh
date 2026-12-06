#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
restriction=${BAKERY_USERNS_RESTRICTION_FILE:-/proc/sys/kernel/apparmor_restrict_unprivileged_userns}
export BAKERY_SERVER_UID="${BAKERY_SERVER_UID:-$(id -u)}"
export BAKERY_SERVER_GID="${BAKERY_SERVER_GID:-$(id -g)}"
files=(-f "$root/infra/compose.yaml")
if [ -r "$restriction" ] && [ "$(< "$restriction")" = 1 ]; then
  files+=(-f "$root/infra/compose.apparmor.yaml")
  printf 'This host restricts user namespaces, so the server uses the AppArmor profile bakery-server. If it fails with "unable to apply apparmor profile", run once: sudo apparmor_parser -r %s\n' "$root/infra/exec-boundary/apparmor/bakery-server" >&2
fi
exec docker compose "${files[@]}" "$@"
