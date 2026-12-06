#!/bin/sh
WORKER_MODULE=/workspace/apps/server/src/modules/knowledge/draft-import-worker.ts
WORKER_DRAFTS=/workspace/apps/server/src/modules/knowledge/drafts.ts
WORKER_LORO=/workspace/apps/server/node_modules/loro-crdt
WORKER_NODE=/usr/local/bin/node
WORKER_HOME=/tmp
WORKER_BOUNDARY=/workspace/infra/exec-boundary/launch.sh

[ "$#" -eq 1 ] || exit 64
h='[0-9a-f]'
case "$1" in
  $h$h$h$h$h$h$h$h-$h$h$h$h-$h$h$h$h-$h$h$h$h-$h$h$h$h$h$h$h$h$h$h$h$h) ;;
  *) exit 64 ;;
esac

loro=$(/usr/bin/readlink -f "$WORKER_LORO") || exit 70
[ -n "$loro" ] || exit 70
[ -x "$WORKER_BOUNDARY" ] || exit 70

exec /usr/bin/env -i HOME="$WORKER_HOME" NO_COLOR=1 \
  "$WORKER_BOUNDARY" --ro-root --env HOME --env NO_COLOR \
  --no-net --hostname bakery-draft-worker -- \
  /usr/bin/prlimit --data=1073741824 --cpu=8 --core=0 -- \
  "$WORKER_NODE" \
  --permission \
  "--allow-fs-read=$WORKER_MODULE" \
  "--allow-fs-read=$WORKER_DRAFTS" \
  "--allow-fs-read=$WORKER_LORO" \
  "--allow-fs-read=$loro" \
  --max-old-space-size=192 \
  --wasm-max-mem-pages=4096 \
  "$WORKER_MODULE"
