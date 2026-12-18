#!/bin/bash
BWRAP=/usr/bin/bwrap
LDD=/usr/bin/ldd
ENV=/usr/bin/env
TRUE=/usr/bin/true
READLINK=/usr/bin/readlink
MKTEMP=/usr/bin/mktemp
RESTRICTION=/proc/sys/kernel/apparmor_restrict_unprivileged_userns

usage() {
  printf '%s\n' \
    'usage: launch.sh [--bwrap PATH] (--exec PATH)... | --ro-root [--hide PATH]... [--ro PATH]... [--rw PATH]... [--symlink TARGET PATH]... [--env NAME]... [--no-net] [--kvm] [--hosts FILE] [--name-service FILE] [--uid N] [--gid N] [--hostname NAME] [--proc] [--cwd DIR] -- COMMAND [ARG]...' \
    '--proc gives the command its own pid namespace and a fresh /proc; the launcher then stays as its parent, forwards TERM, INT and HUP to it and returns its exit status' \
    '--exec binds a binary and its libraries read-only; nothing else of the host tree is visible, so a listed shell script also needs its interpreter listed' \
    '--ro-root binds / read-only; --hide empties a path, then --ro and --rw rebind what must stay readable or writable' \
    '--kvm binds the host /dev/kvm into the private /dev when the host has it; no other host device is ever bound' \
    '--hosts and --name-service replace /etc/hosts and /etc/nsswitch.conf, so a host resolver daemon cannot answer for a name the hosts file maps' \
    '--env passes one variable of the caller through; every other variable is cleared' \
    'exit 64 on bad usage, exit 70 when the boundary cannot be set up; the command never runs without it' >&2
  exit 64
}

refuse() {
  printf 'EXEC_BOUNDARY_UNAVAILABLE: %s\n' "$1" >&2
  exit 70
}

absolute() {
  case "$1" in
    /*) ;;
    *) usage ;;
  esac
  case "$1" in
    *[[:cntrl:]]*) usage ;;
  esac
}

execs=()
hides=()
ros=()
rws=()
links=()
names=()
rooted=0
no_net=0
kvm=0
proc=0
hostname_value=
cwd=
hosts=
name_service=
uid=
gid=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --bwrap) [ "$#" -ge 2 ] || usage; absolute "$2"; BWRAP=$2; shift 2 ;;
    --exec) [ "$#" -ge 2 ] || usage; absolute "$2"; execs+=("$2"); shift 2 ;;
    --hide) [ "$#" -ge 2 ] || usage; absolute "$2"; hides+=("$2"); shift 2 ;;
    --ro) [ "$#" -ge 2 ] || usage; absolute "$2"; ros+=("$2"); shift 2 ;;
    --rw) [ "$#" -ge 2 ] || usage; absolute "$2"; rws+=("$2"); shift 2 ;;
    --symlink) [ "$#" -ge 3 ] || usage; absolute "$3"; links+=("$2" "$3"); shift 3 ;;
    --env)
      [ "$#" -ge 2 ] || usage
      case "$2" in
        [A-Za-z_]*) ;;
        *) usage ;;
      esac
      case "$2" in
        *[!A-Za-z0-9_]*) usage ;;
      esac
      names+=("$2")
      shift 2
      ;;
    --hostname)
      [ "$#" -ge 2 ] || usage
      case "$2" in
        "" | *[!A-Za-z0-9.-]*) usage ;;
      esac
      hostname_value=$2
      shift 2
      ;;
    --cwd) [ "$#" -ge 2 ] || usage; absolute "$2"; cwd=$2; shift 2 ;;
    --hosts) [ "$#" -ge 2 ] || usage; absolute "$2"; hosts=$2; shift 2 ;;
    --name-service) [ "$#" -ge 2 ] || usage; absolute "$2"; name_service=$2; shift 2 ;;
    --uid | --gid)
      [ "$#" -ge 2 ] || usage
      case "$2" in
        "" | *[!0-9]*) usage ;;
      esac
      if [ "$1" = --uid ]; then uid=$2; else gid=$2; fi
      shift 2
      ;;
    --ro-root) rooted=1; shift ;;
    --no-net) no_net=1; shift ;;
    --proc) proc=1; shift ;;
    --kvm) kvm=1; shift ;;
    --) shift; break ;;
    *) usage ;;
  esac
done
[ "$#" -ge 1 ] || usage
absolute "$1"
if [ "$rooted" -eq 1 ]; then
  [ "${#execs[@]}" -eq 0 ] || usage
else
  [ "${#execs[@]}" -ge 1 ] || usage
  [ "${#hides[@]}" -eq 0 ] || usage
  [ "${#links[@]}" -eq 0 ] || usage
fi

[ -x "$BWRAP" ] || refuse "no bwrap"
[ -x "$ENV" ] || refuse "no env"
[ -x "$READLINK" ] || refuse "no readlink"

declare -A seen
closure=()

canonical_alias() {
  local top=${1#/} directory=${1%/*} name=${1##*/} real_directory
  top=/${top%%/*}
  case "$top" in
    /bin | /sbin | /lib | /lib64) ;;
    *) printf '%s' "$1"; return 0 ;;
  esac
  if [ "$top" = "$1" ] || [ ! -L "$top" ]; then
    printf '%s' "$1"
    return 0
  fi
  real_directory=$("$READLINK" -f -- "${directory:-/}") || refuse "unreadable $1"
  printf '%s/%s' "${real_directory%/}" "$name"
}

bind_closure() {
  local path=$1 real dependencies line dependency dependency_real
  [ -e "$path" ] || refuse "missing $path"
  real=$("$READLINK" -f -- "$path") || refuse "unreadable $path"
  [ -f "$real" ] || refuse "not a file $path"
  add_bind "$real" "$real"
  add_bind "$real" "$(canonical_alias "$path")"
  [ -x "$LDD" ] || refuse "no ldd"
  if ! dependencies=$("$LDD" "$real" 2>&1); then
    case "$dependencies" in
      *"not a dynamic executable"*) return 0 ;;
    esac
    refuse "ldd failed for $path"
  fi
  while IFS= read -r line; do
    dependency=
    if [[ $line =~ =\>[[:space:]]+(/[^[:space:]]+)[[:space:]]+\( ]]; then
      dependency=${BASH_REMATCH[1]}
    elif [[ $line =~ ^[[:space:]]*(/[^[:space:]]+)[[:space:]]+\( ]]; then
      dependency=${BASH_REMATCH[1]}
    fi
    [ -n "$dependency" ] || continue
    dependency_real=$("$READLINK" -f -- "$dependency") || refuse "unreadable $dependency"
    add_bind "$dependency_real" "$dependency_real"
    add_bind "$dependency_real" "$(canonical_alias "$dependency")"
  done <<< "$dependencies"
}

add_bind() {
  local key="$1 $2"
  [ -z "${seen[$key]:-}" ] || return 0
  seen[$key]=1
  closure+=(--ro-bind "$1" "$2")
}

args=(--unshare-user --unshare-ipc --die-with-parent)
if [ "$rooted" -eq 1 ]; then
  args+=(--ro-bind / /)
fi
args+=(--dev /dev --tmpfs /tmp)
[ "$kvm" -eq 0 ] || args+=(--dev-bind-try /dev/kvm /dev/kvm)
[ "$no_net" -eq 0 ] || args+=(--unshare-net)
[ -z "$hostname_value" ] || args+=(--unshare-uts --hostname "$hostname_value")
[ -z "$cwd" ] || args+=(--chdir "$cwd")
[ -z "$uid" ] || args+=(--uid "$uid")
[ -z "$gid" ] || args+=(--gid "$gid")
[ "$proc" -eq 0 ] || args+=(--unshare-pid --proc /proc)

for path in "${hides[@]}"; do
  [ -e "$path" ] || continue
  real=$("$READLINK" -f -- "$path") || refuse "unreadable $path"
  if [ -d "$real" ]; then
    args+=(--tmpfs "$real")
  else
    args+=(--ro-bind /dev/null "$real")
  fi
done
for path in "${ros[@]}"; do
  [ -e "$path" ] || refuse "missing $path"
  args+=(--ro-bind "$path" "$path")
done
for path in "${rws[@]}"; do
  [ -e "$path" ] || refuse "missing $path"
  args+=(--bind "$path" "$path")
done
for ((index = 0; index < ${#links[@]}; index += 2)); do
  args+=(--symlink "${links[index]}" "${links[index + 1]}")
done

if [ -n "$hosts" ]; then
  [ -f "$hosts" ] || refuse "missing $hosts"
  args+=(--ro-bind "$hosts" /etc/hosts)
fi
if [ -n "$name_service" ]; then
  [ -f "$name_service" ] || refuse "missing $name_service"
  args+=(--ro-bind "$name_service" /etc/nsswitch.conf)
fi

trial=("$TRUE")
command_prefix=()
[ "$rooted" -eq 0 ] || command_prefix=("$ENV" -u PWD --)
if [ "$rooted" -eq 0 ]; then
  for link in /bin /sbin /lib /lib64; do
    if [ -L "$link" ]; then
      target=$("$READLINK" -- "$link") || refuse "unreadable $link"
      args+=(--symlink "$target" "$link")
    fi
  done
  for path in "${execs[@]}"; do
    bind_closure "$path"
  done
  args+=("${closure[@]}")
  closure=()
  seen=()
  bind_closure "$TRUE"
  trial_binds=("${closure[@]}")
else
  trial_binds=()
fi

if ! trial_error=$("$BWRAP" "${args[@]}" "${trial_binds[@]}" -- "${trial[@]}" 2>&1 > /dev/null); then
  if [ -r "$RESTRICTION" ] && [ "$(< "$RESTRICTION")" = 1 ] &&
    ! "$BWRAP" --unshare-user --ro-bind / / -- "$TRUE" > /dev/null 2>&1; then
    refuse "trial run failed; this host restricts user namespaces (kernel.apparmor_restrict_unprivileged_userns is 1). A native worker: run the Add machine command again, which sets up the worker's copy of Bubblewrap. A Docker Compose install: install and load the AppArmor profile bakery-server persistently (sudo install -m 0644 infra/exec-boundary/apparmor/bakery-server /etc/apparmor.d/bakery-server && sudo apparmor_parser -r -W /etc/apparmor.d/bakery-server), then start with infra/compose.apparmor.yaml (scripts/deploy/compose.sh adds it)"
  fi
  refuse "trial run failed${trial_error:+: ${trial_error%%$'\n'*}}"
fi

environment=()
for name in "${names[@]}"; do
  if [ -n "${!name+x}" ]; then
    environment+=("$name=${!name}")
  fi
done
if [ "$proc" -eq 0 ]; then
  exec "$ENV" -i "${environment[@]}" "$BWRAP" "${args[@]}" -- "${command_prefix[@]}" "$@"
fi

[ -x "$MKTEMP" ] || refuse "no mktemp"
info=$("$MKTEMP") || refuse "no scratch file"
trap 'rm -f "$info"' EXIT

forward() {
  local text init target first
  target=$sandbox
  text=
  [ ! -r "$info" ] || text=$(<"$info")
  if [[ $text =~ \"child-pid\":\ *([0-9]+) ]]; then
    init=${BASH_REMATCH[1]}
    target=$init
    if [ -r "/proc/$init/task/$init/children" ]; then
      read -r first _ < "/proc/$init/task/$init/children" || true
      [ -z "$first" ] || target=$first
    fi
  fi
  kill -s "$1" "$target" 2> /dev/null || true
}

"$ENV" -i "${environment[@]}" "$BWRAP" --info-fd 3 "${args[@]}" -- "${command_prefix[@]}" "$@" 3> "$info" &
sandbox=$!
trap 'forward TERM' TERM
trap 'forward INT' INT
trap 'forward HUP' HUP
status=0
while :; do
  wait "$sandbox" && status=0 || status=$?
  kill -0 "$sandbox" 2> /dev/null || break
done
exit "$status"
