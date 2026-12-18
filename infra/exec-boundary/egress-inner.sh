#!/bin/bash
IP=/usr/bin/ip
SLEEP=/usr/bin/sleep

refuse() {
  printf 'EXEC_BOUNDARY_UNAVAILABLE: %s\n' "$1" >&2
  exit 70
}

node=$1
script=$2
runtime=$3
uid=$4
gid=$5
launcher=$6
shift 6

[ -x "$IP" ] || refuse "no ip"
"$IP" link set lo up || refuse "loopback did not come up"
echo 0 > /proc/sys/net/ipv4/ip_unprivileged_port_start || refuse "cannot open low ports in the namespace"

while IFS= read -r address; do
  [ -z "$address" ] || "$IP" addr add "$address" dev lo || refuse "cannot add $address"
done < "$runtime/addresses"

"$node" "$script" inner "$runtime/relay.sock" "$runtime/map" "$$" "$runtime/inner.ready" &
relay=$!
trap 'kill "$relay" 2> /dev/null || true' EXIT

waited=0
while [ ! -e "$runtime/inner.ready" ]; do
  waited=$((waited + 1))
  [ "$waited" -le 100 ] || refuse "inner relay did not start"
  kill -0 "$relay" 2> /dev/null || refuse "inner relay stopped"
  "$SLEEP" 0.1
done

"$launcher" --hosts "$runtime/hosts" --name-service "$runtime/nsswitch.conf" --uid "$uid" --gid "$gid" "$@" &
sandbox=$!
trap 'kill -s TERM "$sandbox" 2> /dev/null || true' TERM
trap 'kill -s INT "$sandbox" 2> /dev/null || true' INT
trap 'kill -s HUP "$sandbox" 2> /dev/null || true' HUP
status=0
while :; do
  wait "$sandbox" && status=0 || status=$?
  kill -0 "$sandbox" 2> /dev/null || break
done
exit "$status"
