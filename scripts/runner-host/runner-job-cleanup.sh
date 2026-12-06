#!/usr/bin/env bash
set -u
AGE="${1:-10}"
RUNNER_HOME="${BAKERY_RUNNER_HOME:-/opt/actions-runner}"
cd / || exit 0
[ "$(id -un)" = "ci-runner" ] || exit 0
find /tmp -mindepth 1 -maxdepth 1 -user ci-runner -mmin "+$AGE" \
  \( -name 'bakery-*' -o -name 'playwright_*' -o -name 'playwright-*' -o -name '.org.chromium.*' -o -name 'pw-*' \) \
  -exec rm -rf -- {} + 2>/dev/null
find "$RUNNER_HOME/_work/bakery" -maxdepth 4 -type d \
  \( -name test-results -o -name playwright-report -o -name blob-report \) -not -path '*/node_modules/*' \
  -mmin "+$AGE" -exec rm -rf -- {} + 2>/dev/null
find "$RUNNER_HOME/_work/_temp" -mindepth 1 -mmin "+30" -exec rm -rf -- {} + 2>/dev/null
find "$RUNNER_HOME/_diag" -type f -mmin "+4320" -delete 2>/dev/null
exit 0
