#!/bin/sh
[ "$#" -eq 0 ] || exit 64
node=$(/usr/bin/readlink "/proc/$PPID/exe") || exit 70
case "$node" in /*/node) ;; *) exit 70 ;; esac
here=$(cd "$(/usr/bin/dirname "$0")" && pwd -P) || exit 70
root=$(cd "$here/../.." && pwd -P) || exit 70
module="$root/apps/server/src/dispatch.ts"
[ -f "$module" ] || exit 70
exec "$node" --permission "--allow-fs-read=$root" \
  --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$module"
