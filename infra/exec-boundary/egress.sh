#!/bin/bash
UNSHARE=/usr/bin/unshare
MKTEMP=/usr/bin/mktemp
SLEEP=/usr/bin/sleep
READLINK=/usr/bin/readlink
ID=/usr/bin/id
LN=/usr/bin/ln
SCRATCH=/tmp

usage() {
  printf '%s\n' \
    'usage: egress.sh [--bwrap PATH] --node PATH --script PATH --allow HOST:PORT[,HOST:PORT]... [--relay-socket PATH] -- LAUNCHER_ARGUMENT... -- COMMAND [ARG]...' \
    'runs launch.sh in a network namespace with no route out; only the listed HOST:PORT pairs are reachable, through a relay outside the namespace' \
    '--relay-socket names a socket the caller already serves; the relay outside the namespace is then not started' \
    'exit 64 on bad usage, exit 70 when the egress boundary cannot be set up; the command never runs without it' >&2
  exit 64
}

refuse() {
  printf 'EXEC_BOUNDARY_UNAVAILABLE: %s\n' "$1" >&2
  exit 70
}

node=
script=
allow=
bwrap=
relay_socket=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --bwrap) [ "$#" -ge 2 ] || usage; bwrap=$2; shift 2 ;;
    --node) [ "$#" -ge 2 ] || usage; node=$2; shift 2 ;;
    --script) [ "$#" -ge 2 ] || usage; script=$2; shift 2 ;;
    --allow) [ "$#" -ge 2 ] || usage; allow=$2; shift 2 ;;
    --relay-socket) [ "$#" -ge 2 ] || usage; relay_socket=$2; shift 2 ;;
    --) shift; break ;;
    *) usage ;;
  esac
done
[ -n "$node" ] && [ -n "$script" ] && [ "$#" -ge 1 ] || usage
[ -x "$UNSHARE" ] || refuse "no unshare"
[ -x "$MKTEMP" ] || refuse "no mktemp"
[ -z "$relay_socket" ] || [ -x "$LN" ] || refuse "no ln"
wrapper=()
if [ -n "$bwrap" ]; then
  [[ $bwrap == /* && -x $bwrap ]] || refuse "no bwrap"
  wrapper=("$bwrap" --die-with-parent --dev-bind / / --)
fi

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P) || refuse "unreadable launcher directory"
runtime=$("$MKTEMP" -d -p "$SCRATCH" bakery-egress-XXXXXXXX) || refuse "no scratch directory"
outer=
sandbox=

cleanup() {
  [ -z "$outer" ] || kill "$outer" 2> /dev/null || true
  rm -rf "$runtime"
}
trap cleanup EXIT

"$node" "$script" plan "$allow" "$runtime/hosts" "$runtime/map" "$runtime/addresses" "$runtime/nsswitch.conf" || refuse "bad egress allowlist"
if [ -n "$relay_socket" ]; then
  [[ $relay_socket == /* && -S $relay_socket ]] || refuse "no relay socket"
  "$LN" -s "$relay_socket" "$runtime/relay.sock" || refuse "cannot link the relay socket"
else
  "$node" "$script" outer "$runtime/relay.sock" "$allow" "$$" "$runtime/outer.ready" "$runtime/gateway.nonce" &
  outer=$!

  waited=0
  while [ ! -e "$runtime/outer.ready" ]; do
    waited=$((waited + 1))
    [ "$waited" -le 100 ] || refuse "egress relay did not start"
    kill -0 "$outer" 2> /dev/null || refuse "egress relay stopped"
    "$SLEEP" 0.1
  done
  if [ -r "$runtime/gateway.nonce" ]; then
    read -r gateway_nonce < "$runtime/gateway.nonce" || true
    rm -f "$runtime/gateway.nonce"
    export BAKERY_WORKER_GATEWAY_NONCE=$gateway_nonce
    unset gateway_nonce
  fi
fi

"${wrapper[@]}" "$UNSHARE" --user --map-root-user --net --pid --mount-proc --fork --kill-child -- \
  /bin/bash "$here/egress-inner.sh" "$node" "$script" "$runtime" "$("$ID" -u)" "$("$ID" -g)" "$here/launch.sh" "$@" &
sandbox=$!

first_child() {
  local first=
  if [ -r "/proc/$1/task/$1/children" ]; then
    read -r first _ < "/proc/$1/task/$1/children" || true
  fi
  printf '%s' "${first:-$1}"
}

forward() {
  local init
  init=$(first_child "$sandbox")
  [ -z "$bwrap" ] || init=$(first_child "$init")
  kill -s "$1" "$init" 2> /dev/null || true
}
trap 'forward TERM' TERM
trap 'forward INT' INT
trap 'forward HUP' HUP

status=0
while :; do
  wait "$sandbox" && status=0 || status=$?
  kill -0 "$sandbox" 2> /dev/null || break
done
exit "$status"
