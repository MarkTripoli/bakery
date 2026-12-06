#!/bin/sh
set -eu

: "${IMAGE:?set IMAGE to the image to bake the command into, e.g. bakery-session:dev}"
REPO=${REPO:-$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)}
BINARY=/opt/bakery/bin/bakery
ENTRY=packages/cli/src/main.ts

cd "$REPO"

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

pnpm exec esbuild "$ENTRY" \
  --bundle \
  --platform=node \
  --format=esm \
  --target=node24 \
  --banner:js='#!/usr/bin/env node' \
  --outfile="$OUT/bakery" \
  --log-level=warning

chmod 0555 "$OUT/bakery"
test -x "$OUT/bakery" || { echo "the bundle produced no executable" >&2; exit 1; }
test "$("$OUT/bakery" --help >/dev/null 2>&1; echo $?)" = 0 || { echo "the bundled command does not answer --help" >&2; exit 1; }

# The image must already exist: this adds a layer, it does not define one, so the
# runtime the sandbox needs stays the image owner's decision. The binary goes in
# 0555 and root-owned; the sandbox binds this one file read-only and puts its
# directory first on PATH, so nothing is mounted from the host.
# `PATH` is set here, in the image, because the worker hands its own `PATH` to
# every harness child: a directory that is only added at run time would reach the
# action's sandbox and not the agent's shell.
docker build -q -t "$IMAGE" -f - . <<EOF
FROM ${IMAGE}
COPY --chmod=0555 bakery ${BINARY}
ENV PATH=/opt/bakery/bin:\$PATH
RUN test -x ${BINARY} && command -v bakery
EOF

echo "baked ${BINARY} into ${IMAGE}"
echo "the session's sandbox binds ${BINARY} read-only and puts /opt/bakery/bin on PATH"