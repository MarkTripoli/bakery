#!/usr/bin/env bash
set -euo pipefail

readonly allowed_names=(
  BAKERY_ARTIFACT_DATA_DIRECTORY
  BAKERY_ARTIFACT_PREVIEW_ORIGIN
  BAKERY_ARTIFACT_CAPACITY_WARN_PERCENT
  BAKERY_ARTIFACT_CAPACITY_PAUSE_PERCENT
  BAKERY_ARTIFACT_COLLECTION_ENABLED
  HOME
  DENO_DIR
  XDG_RUNTIME_DIR
  BAKERY_APP_DATABASE_URL
  BAKERY_CONTAINER_BASE_URL
  BAKERY_BUDGET_INSTALLATION_MONTHLY_LIMIT_USD
  BAKERY_BUDGET_RESERVATION_TTL_SECONDS
  BAKERY_BUDGET_MAX_RUN_DURATION_SECONDS
  BAKERY_ENV
  BAKERY_EVENT_EXPORT_LOCAL_RECEIVER
  BAKERY_INNGEST_LOCAL_COMPOSE
  BAKERY_INNGEST_PRIVATE_HOST_SUFFIX
  BAKERY_PUBLIC_BASE_URL
  BAKERY_RETURNED_FILE_FETCH_MAX_BYTES
  BAKERY_RETURNED_FILE_INLINE_MAX_BYTES
  BAKERY_SECRET_IDENTITY_PROVIDER_FIXTURE_FILE
  BAKERY_SCRIPTED_COORDINATOR_DIR
  BAKERY_SECRETS_KEY_FILE
  BAKERY_SECRETS_KEY_ID
  BAKERY_SERVER_HOST
  BAKERY_SERVER_PORT
  BAKERY_SERVER_SENTRY_DSN
  BAKERY_SENTRY_ENABLED
  BAKERY_SENTRY_ENVIRONMENT
  BAKERY_SENTRY_RELEASE
  BAKERY_SENTRY_TRACES_SAMPLE_RATE
  BAKERY_SKILL_FILE_ROOT
  BAKERY_TRUSTED_PROXY_CIDRS
  BAKERY_TRUSTED_REPOSITORIES_JSON
  BAKERY_UPLOAD_MAX_BYTES
  BAKERY_VERSION
  BETTER_AUTH_SECRET
  BETTER_AUTH_SECRETS
  BETTER_AUTH_TELEMETRY
  BETTER_AUTH_TELEMETRY_DEBUG
  BETTER_AUTH_TELEMETRY_ENDPOINT
  BETTER_AUTH_TRUSTED_ORIGINS
  GITHUB_CLIENT_ID
  GITHUB_CLIENT_SECRET
  INNGEST_SIGNING_KEY
  INNGEST_EVENT_KEY
  INNGEST_URL
  INNGEST_JOB_COMPLETION_TIMEOUT
  NODE_ENV
  NODE_PG_FORCE_NATIVE
  PGBACKOFF
  PGAPPNAME
  PGBINARY
  PGCLIENT_ENCODING
  PGCONNECT_TIMEOUT
  PGDATABASE
  PGDEBUG
  PGFETCH_TYPES
  PGHOST
  PGKEEP_ALIVE
  PGMAX_LIFETIME
  PGMAX_PIPELINE
  PGOPTIONS
  PGPASSWORD
  PGPORT
  PGPREPARE
  PGPUBLICATIONS
  PGREPLICATION
  PGSSL
  PGSSLMODE
  PGSSLNEGOTIATION
  PGTARGET_SESSION_ATTRS
  PGTARGETSESSIONATTRS
  PGUSER
  TEST
  USER
)

sanitized_environment=(PATH="$PATH" FORCE_COLOR=0)
for name in "${allowed_names[@]}"; do
  if declare -p "$name" &>/dev/null; then
    sanitized_environment+=("$name=${!name}")
  fi
done

repository_check_base="${TMPDIR:-/tmp}/bakery-repository-checks-$(id -u)"
mkdir -p -m 700 -- "$repository_check_base"
if [[ -L "$repository_check_base" || ! -O "$repository_check_base" ]]; then
  printf '%s\n' 'REPOSITORY_CHECK_BASE_UNSAFE' >&2
  exit 1
fi
chmod 700 -- "$repository_check_base"
for stale_parent in "$repository_check_base"/run-*; do
  [[ -d "$stale_parent" && ! -L "$stale_parent" ]] || continue
  stale_owner="${stale_parent##*/run-}"
  stale_owner="${stale_owner%%.*}"
  if [[ "$stale_owner" =~ ^[0-9]+$ ]] && kill -0 "$stale_owner" 2>/dev/null; then
    continue
  fi
  rm -rf -- "$stale_parent"
done
repository_check_parent="$(mktemp -d "$repository_check_base/run-$$.XXXXXXXX")"
env -i PATH=/usr/bin:/bin /bin/sh -c 'trap "" TERM INT HUP; while kill -0 "$1" 2>/dev/null; do sleep 1; done; rm -rf -- "$2"' \
  remove-repository-check-folder "$$" "$repository_check_parent" </dev/null >/dev/null 2>&1 &
sanitized_environment+=("TMPDIR=$repository_check_parent")
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
read_permissions=("--allow-fs-read=$repo_root" "--allow-fs-read=$repository_check_parent")
write_permissions=("--allow-fs-write=$repository_check_parent")
if declare -p BAKERY_SKILL_FILE_ROOT &>/dev/null; then
  if [[
    -z "$BAKERY_SKILL_FILE_ROOT" ||
    "$BAKERY_SKILL_FILE_ROOT" != /* ||
    ${#BAKERY_SKILL_FILE_ROOT} -gt 4096 ||
    "$BAKERY_SKILL_FILE_ROOT" == *","* ||
    "$BAKERY_SKILL_FILE_ROOT" =~ [[:cntrl:]] ||
    "$BAKERY_SKILL_FILE_ROOT" == */../* ||
    "$BAKERY_SKILL_FILE_ROOT" == */.. ||
    "$BAKERY_SKILL_FILE_ROOT" == */./* ||
    "$BAKERY_SKILL_FILE_ROOT" == */.
  ]]; then
    printf '%s\n' 'SKILL_FILE_ROOT_INVALID' >&2
    exit 1
  fi
  read_permissions+=("--allow-fs-read=$BAKERY_SKILL_FILE_ROOT")
  write_permissions+=("--allow-fs-write=$BAKERY_SKILL_FILE_ROOT")
fi
for path_name in BAKERY_SECRETS_KEY_FILE BAKERY_SECRET_IDENTITY_PROVIDER_FIXTURE_FILE BAKERY_ARTIFACT_DATA_DIRECTORY BAKERY_SCRIPTED_COORDINATOR_DIR; do
  if declare -p "$path_name" &>/dev/null && [[ -n "${!path_name}" ]]; then
    read_permissions+=("--allow-fs-read=${!path_name}")
  fi
done
if declare -p BAKERY_TRUSTED_REPOSITORIES_JSON &>/dev/null; then
  trusted_read_paths="$(env -i "${sanitized_environment[@]}" \
    node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
    scripts/trusted-repository-read-permissions.ts)"
  if [[ -n "$trusted_read_paths" ]]; then
    IFS=, read -r -a trusted_paths <<<"$trusted_read_paths"
    for trusted_path in "${trusted_paths[@]}"; do
      read_permissions+=("--allow-fs-read=$trusted_path")
    done
  fi
fi

init_wrapper=()
if [[ -n "${BAKERY_RUN_MAIN_INIT:-}" ]]; then
  if [[ "$BAKERY_RUN_MAIN_INIT" != /* || "$BAKERY_RUN_MAIN_INIT" =~ [[:cntrl:][:space:]] || ! -x "$BAKERY_RUN_MAIN_INIT" ]]; then
    printf '%s\n' 'RUN_MAIN_INIT_INVALID' >&2
    exit 1
  fi
  init_wrapper=("$BAKERY_RUN_MAIN_INIT" -s --)
fi

node_binary="$(PATH="$PATH" command -v node)" || exit 70
node_binary="$(readlink -f -- "$node_binary")" || exit 70
boundary="$repo_root/infra/exec-boundary/launch.sh"
broker="$repo_root/infra/server-exec/broker.mjs"
api_execs=(
  /usr/bin/stat
)
host_reads=(
  /etc/resolv.conf
  /etc/hosts
  /etc/nsswitch.conf
  /etc/ssl
  /etc/ca-certificates
  /etc/pki
)

broker_directory="$(mktemp -d "$repository_check_base/run-$$.broker.XXXXXXXX")" || exit 70
broker_socket="$broker_directory/exec.sock"
broker_environment=(PATH=/usr/bin:/bin)
for name in HOME XDG_RUNTIME_DIR; do
  if [[ -n "${!name:-}" ]]; then
    broker_environment+=("$name=${!name}")
  fi
done
env -i "${broker_environment[@]}" "$node_binary" "$broker" "$broker_socket" </dev/null &
broker_pid=$!
for _ in $(seq 1 50); do
  [[ -S "$broker_socket" ]] && break
  kill -0 "$broker_pid" 2>/dev/null || exit 70
  /usr/bin/sleep 0.1
done
[[ -S "$broker_socket" ]] || exit 70

sanitized_environment[0]="PATH=${node_binary%/*}:/usr/bin:/bin"
sanitized_environment+=("BAKERY_SERVER_EXEC_BROKER=$broker_socket")

boundary_arguments=(--proc --cwd "$(pwd -P)" --exec "$node_binary")
for path in "${api_execs[@]}"; do
  boundary_arguments+=(--exec "$path")
done
for permission in "${read_permissions[@]}"; do
  boundary_arguments+=(--ro "${permission#--allow-fs-read=}")
done
for path in "${host_reads[@]}"; do
  if [[ -e "$path" ]]; then
    boundary_arguments+=(--ro "$path")
  fi
done
boundary_arguments+=(--rw "$broker_socket")
for permission in "${write_permissions[@]}"; do
  boundary_arguments+=(--rw "${permission#--allow-fs-write=}")
done
for assignment in "${sanitized_environment[@]}"; do
  boundary_arguments+=(--env "${assignment%%=*}")
done

exec env -i "${sanitized_environment[@]}" \
  "${init_wrapper[@]}" "$boundary" "${boundary_arguments[@]}" -- \
  "$node_binary" --permission --allow-child-process \
  --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
  "${read_permissions[@]}" "--allow-fs-read=$broker_socket" "${write_permissions[@]}" src/main.ts
