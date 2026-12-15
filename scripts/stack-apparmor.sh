#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
restriction=${BAKERY_USERNS_RESTRICTION_FILE:-/proc/sys/kernel/apparmor_restrict_unprivileged_userns}
probe_image=redis:8.12.0-alpine@sha256:5af80107c1eeecb484a2269b80a26d12bfa6521787da4663bd9f19f60a163483

userns_restricted() {
  [ -r "$restriction" ] && [ "$(< "$restriction")" = 1 ]
}

require_profile() {
  userns_restricted || return 0
  local probe_output
  if probe_output=$(docker run --rm --network none --security-opt apparmor=bakery-server "$probe_image" true 2>&1); then
    return 0
  fi
  if ! grep -qi apparmor <<<"$probe_output"; then
    printf 'STACK_APPARMOR_PROBE_FAILED: docker could not run the profile probe:\n%s\n' "$probe_output" >&2
    exit 69
  fi
  printf '%s\n' "$probe_output" \
    'STACK_APPARMOR_PROFILE_MISSING: this host restricts user namespaces (kernel.apparmor_restrict_unprivileged_userns is 1), so the server needs the AppArmor profile bakery-server, and it is not loaded.' \
    'Load it once per host (it stays loaded across reboots):' \
    "  sudo install -m 0644 $root/infra/exec-boundary/apparmor/bakery-server /etc/apparmor.d/bakery-server && sudo apparmor_parser -r -W /etc/apparmor.d/bakery-server" >&2
  exit 69
}

case "${1:-}" in
  files)
    if userns_restricted; then printf '%s\n' "$root/infra/compose.apparmor.yaml"; fi
    ;;
  require)
    require_profile
    ;;
  *)
    printf '%s\n' \
      'usage: scripts/stack-apparmor.sh files | require' \
      '  files    prints the compose overlay this host needs, one per line (none when user namespaces are not restricted)' \
      '  require  exits 69 with the setup lines when the host restricts user namespaces and the bakery-server profile is not loaded' >&2
    exit 64
    ;;
esac
