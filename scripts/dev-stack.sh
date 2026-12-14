#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
usage() {
  printf '%s\n' \
    'usage: scripts/dev-stack.sh up [service...] | env | logs [service...] | down' \
    '  up    starts postgres, redis, inngest and server (plus any services named) for this worktree on free ports, waits for /health/ready and writes the env file' \
    '  env   prints the env file path; load it with: set -a; . "$(scripts/dev-stack.sh env)"; set +a' \
    '  logs  prints the compose logs' \
    '  down  removes the containers, volumes and env file' >&2
  exit 64
}
[ "$#" -ge 1 ] || usage
action=$1
shift
to_slug() {
  printf '%s\n' "$1" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9\n' - | sed 's/^-*//; s/-*$//'
}
project=$(to_slug "${BAKERY_STACK_PROJECT:-bakery-dev-$(basename "$root")}")
[ -n "$project" ] || { echo 'STACK_PROJECT_EMPTY: BAKERY_STACK_PROJECT has no letters or digits' >&2; exit 64; }
state_dir=${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}
env_file=$state_dir/$project.env
restriction=${BAKERY_USERNS_RESTRICTION_FILE:-/proc/sys/kernel/apparmor_restrict_unprivileged_userns}
probe_image=redis:8.12.0-alpine@sha256:5af80107c1eeecb484a2269b80a26d12bfa6521787da4663bd9f19f60a163483

export BAKERY_SERVER_UID="${BAKERY_SERVER_UID:-$(id -u)}"
export BAKERY_SERVER_GID="${BAKERY_SERVER_GID:-$(id -g)}"
files=(-f "$root/infra/compose.yaml")
userns_restricted=0
if [ -r "$restriction" ] && [ "$(< "$restriction")" = 1 ]; then
  userns_restricted=1
  files+=(-f "$root/infra/compose.apparmor.yaml")
fi
compose() {
  docker compose --project-name "$project" "${files[@]}" "$@"
}

require_apparmor_profile() {
  [ "$userns_restricted" = 1 ] || return 0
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

free_ports() {
  node -e 'const n=require("net");const c=Number(process.argv[1]);const s=[];const p=[];const next=()=>{if(p.length===c){console.log(p.join(" "));s.forEach((x)=>x.close());return}const x=n.createServer();s.push(x);x.listen(0,"127.0.0.1",()=>{p.push(x.address().port);next()})};next()' "$1"
}

write_env_file() {
  local pg inngest server web secret
  read -r pg inngest server web < <(free_ports 4)
  secret=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  mkdir -p "$state_dir"
  (
    umask 077
    cat >"$env_file" <<EOF
BAKERY_STACK_PROJECT=$project
BAKERY_POSTGRES_PORT=$pg
BAKERY_INNGEST_PORT=$inngest
BAKERY_SERVER_PORT=$server
BAKERY_WEB_PORT=$web
BAKERY_SERVER_HOST=127.0.0.1
BAKERY_PUBLIC_BASE_URL=http://127.0.0.1:$web
BETTER_AUTH_SECRET=$secret
DATABASE_URL=postgres://bakery:${BAKERY_LOCAL_BAKERY_PASSWORD:-bakery-local-bakery}@127.0.0.1:$pg/bakery
BAKERY_APP_DATABASE_URL=postgres://bakery_app:${BAKERY_LOCAL_APP_PASSWORD:-bakery-local-app}@127.0.0.1:$pg/bakery
EOF
  )
}

project_running() {
  [ -n "$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter status=running)" ]
}

wait_ready() {
  local url=http://127.0.0.1:$BAKERY_SERVER_PORT/health/ready
  for _ in $(seq 1 90); do
    if [ "$(curl -s -o /dev/null -w '%{http_code}' "$url" || true)" = 200 ]; then
      printf 'ready: %s answers 200\n' "$url" >&2
      return 0
    fi
    sleep 1
  done
  printf 'STACK_NOT_READY: %s did not answer 200 within 90 s\n' "$url" >&2
  compose logs --tail 40 server >&2 || true
  exit 1
}

case "$action" in
  up)
    command -v docker >/dev/null || { echo 'STACK_DOCKER_MISSING' >&2; exit 69; }
    command -v node >/dev/null || { echo 'STACK_NODE_MISSING: put Node.js 24 on PATH' >&2; exit 69; }
    command -v curl >/dev/null || { echo 'STACK_CURL_MISSING: install curl' >&2; exit 69; }
    require_apparmor_profile
    { [ -f "$env_file" ] && project_running; } || write_env_file
    set -a
    . "$env_file"
    set +a
    if ! compose up -d --wait postgres redis inngest server "$@"; then
      compose logs --tail 40 migrate server >&2 || true
      exit 1
    fi
    wait_ready
    printf '%s\n' "$env_file"
    ;;
  env)
    [ -f "$env_file" ] || { echo "STACK_NOT_UP: no env file at $env_file" >&2; exit 1; }
    printf '%s\n' "$env_file"
    ;;
  logs)
    [ ! -f "$env_file" ] || { set -a; . "$env_file"; set +a; }
    compose logs "$@"
    ;;
  down)
    [ ! -f "$env_file" ] || { set -a; . "$env_file"; set +a; }
    down_status=0
    BETTER_AUTH_SECRET=${BETTER_AUTH_SECRET:-down} compose down -v --remove-orphans || down_status=$?
    rm -f "$env_file"
    exit "$down_status"
    ;;
  *) usage ;;
esac
