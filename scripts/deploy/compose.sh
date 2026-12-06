#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
restriction=${BAKERY_USERNS_RESTRICTION_FILE:-/proc/sys/kernel/apparmor_restrict_unprivileged_userns}
export BAKERY_SERVER_UID="${BAKERY_SERVER_UID:-$(id -u)}"
export BAKERY_SERVER_GID="${BAKERY_SERVER_GID:-$(id -g)}"
files=(-f "$root/infra/compose.yaml")
if [ -r "$restriction" ] && [ "$(< "$restriction")" = 1 ]; then
  files+=(-f "$root/infra/compose.apparmor.yaml")
fi
exec docker compose "${files[@]}" "$@"
