#!/usr/bin/env bash
set -euo pipefail

worker_environment_names='BAKERY_WORKER_SENTRY_DSN,BAKERY_SENTRY_ENABLED,BAKERY_SENTRY_ENVIRONMENT,BAKERY_SENTRY_RELEASE,BAKERY_SENTRY_TRACES_SAMPLE_RATE,HOME,PATH,DENO_DIR,TMPDIR,PI_CODING_AGENT_DIR,CODEX_HOME,BAKERY_ENV,BAKERY_SERVER_URL,BAKERY_VERSION,BAKERY_WORKER_CHECKOUT_COMMIT,BAKERY_WORKER_STARTUP_MARKER,BAKERY_WORKER_NATIVE_SMOKE,BAKERY_WORKER_NATIVE_OUTPUT_FIXTURE,BAKERY_WORKER_CGROUP_ROOT,BAKERY_WORKER_ENROLLMENT_TOKEN_FILE,BAKERY_WORKER_ENROLLMENT_TOKEN_FD,BAKERY_WORKER_STATE_DIR,BAKERY_WORKER_AUTO_UPDATE,BAKERY_WORKER_BUILD_TRUST,BAKERY_WORKER_START,BAKERY_WORKER_AGENT_WORKSPACE,BAKERY_WORKER_RELEASE_ROOT,BAKERY_WORKER_RELEASE_SOURCE_DIR,BAKERY_WORKER_NAME,BAKERY_WORKER_CAPABILITIES,BAKERY_WORKER_ADAPTER_CAPABILITIES,BAKERY_WORKER_TOOLCHAINS,BAKERY_WORKER_ANDROID_SDK,BAKERY_WORKER_ANDROID_AVD,BAKERY_WORKER_SLOTS,BAKERY_WORKER_HEARTBEAT_MS,BAKERY_WORKER_CLAIM_BACKOFF_MS,BAKERY_WORKER_CLAIM_BACKOFF_MAX_MS,BAKERY_WORKER_REQUEST_TIMEOUT_MS,BAKERY_WORKER_DRAIN_MS,BAKERY_WORKER_SPOOL_RECORDS,BAKERY_WORKER_SPOOL_BYTES,BAKERY_WORKER_OUTPUT_REDACTION_SECRETS,BAKERY_WORKER_MCP_STDIO_ALLOWLIST,BAKERY_WORKER_MCP_STDIO_PROGRAMS,NODE_V8_COVERAGE,BAKERY_NODE,BAKERY_WORKER_LAUNCH_ID,BAKERY_WORKER_EGRESS_ALLOW,BAKERY_WORKER_BWRAP,BAKERY_WORKER_GATEWAY_NONCE,BAKERY_WORKER_SCRIPTED_HARNESS_DIR,BAKERY_CLAUDE_AUTH_SOURCE_DIR,BAKERY_CODEX_AUTH_SOURCE_DIR,BAKERY_CLAUDE_COORDINATOR_TIME_LIMIT_MS,BAKERY_CLAUDE_COORDINATOR_EFFORT,BAKERY_CODEX_HARNESS,BAKERY_CODEX_HARNESS_REPOSITORY,BAKERY_CODEX_HARNESS_EXECUTABLE,BAKERY_CODEX_HARNESS_TIME_LIMIT_MS,BAKERY_CODEX_HARNESS_MODEL,BAKERY_CODEX_HARNESS_EFFORT,BAKERY_PI_HARNESS,BAKERY_PI_HARNESS_REPOSITORY,BAKERY_PI_HARNESS_EXECUTABLE,BAKERY_PI_HARNESS_TIME_LIMIT_MS,BAKERY_PI_HARNESS_MODEL,BAKERY_PI_HARNESS_EFFORT,BAKERY_CLAUDE_HARNESS,BAKERY_CLAUDE_HARNESS_REPOSITORY,BAKERY_CLAUDE_HARNESS_EXECUTABLE,BAKERY_CLAUDE_HARNESS_TIME_LIMIT_MS,BAKERY_CLAUDE_HARNESS_MODEL,BAKERY_CLAUDE_HARNESS_EFFORT'
hidden_directories=(
  /home /root /mnt /media /srv /var/tmp /run /var/run
  /etc/bakery /run/user /run/secrets /run/bakery-caddy /run/docker.sock
  /var/lib/bakery /var/lib/docker /var/lib/containers /var/lib/postgresql /opt/bakery
)
masked_directories=("${hidden_directories[@]}" /tmp)

script_directory=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
worker_directory=$(cd "${script_directory}/.." && pwd -P)
repository_root=$(cd "${worker_directory}/../.." && pwd -P)
launcher="${repository_root}/infra/exec-boundary/launch.sh"
egress_launcher="${repository_root}/infra/exec-boundary/egress.sh"
egress_script="${worker_directory}/scripts/egress-relay.ts"

worker_bwrap=/usr/lib/bakery-worker/bwrap
worker_bwrap_chosen=0
if [[ -n "${BAKERY_WORKER_BWRAP:-}" ]]; then
  if [[ "${BAKERY_WORKER_BWRAP}" != /* || ! -f "${BAKERY_WORKER_BWRAP}" || ! -x "${BAKERY_WORKER_BWRAP}" ]]; then
    echo "WORKER_BWRAP_UNAVAILABLE: BAKERY_WORKER_BWRAP must be the absolute path of an executable file" >&2
    exit 72
  fi
  worker_bwrap=${BAKERY_WORKER_BWRAP}
  worker_bwrap_chosen=1
fi
worker_bwrap_profile=/etc/apparmor.d/bakery-worker-bwrap
userns_restriction=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
source "${script_directory}/worker-sandbox.sh"

declare -a bwrap_flags=()
unset BAKERY_WORKER_BWRAP
if [[ -x "${worker_bwrap}" ]] && {
  [[ "${worker_bwrap_chosen}" == 1 ]] ||
    [[ -r "${userns_restriction}" && "$(<"${userns_restriction}")" == 1 ]]
}; then
  bwrap_flags=(--bwrap "${worker_bwrap}")
  export BAKERY_WORKER_BWRAP="${worker_bwrap}"
fi

node_command=${BAKERY_NODE:-$(command -v node || true)}
[[ "${node_command}" == /* && -x "${node_command}" ]] || {
  echo "WORKER_NODE_UNAVAILABLE" >&2
  exit 70
}
node_command=$(env -i "${node_command}" -p process.execPath) || node_command=
[[ "${node_command}" == /* ]] || {
  echo "WORKER_NODE_UNAVAILABLE" >&2
  exit 70
}
node_bin=${node_command%/*}
[[ ":${PATH}:" == *":${node_bin}:"* ]] || PATH="${PATH}:${node_bin}"

checkout_commit() {
  local top
  top=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || return 1
  [[ "$(cd "${top}" && pwd -P)" == "$1" ]] || return 1
  git -C "$1" rev-parse --verify --quiet 'HEAD^{commit}' 2>/dev/null
}

unset BAKERY_WORKER_CHECKOUT_COMMIT
if worker_checkout_commit=$(checkout_commit "${repository_root}"); then
  export BAKERY_WORKER_CHECKOUT_COMMIT="${worker_checkout_commit}"
fi

declare -a environment_values=() environment_flags=() agent_search_flags=()
IFS=, read -r -a environment_names <<<"${worker_environment_names}"
for name in "${environment_names[@]}"; do
  environment_flags+=(--env "${name}")
  if [[ -n "${!name+x}" ]]; then
    environment_values+=("${name}=${!name}")
  fi
done
IFS=: read -r -a path_entries <<<"${PATH}"
for entry in "${path_entries[@]}"; do
  [[ "${entry}" == /* && "${entry}" != *,* ]] || continue
  agent_search_flags+=("--allow-fs-read=${entry}")
done
for entry in "${BAKERY_WORKER_ANDROID_SDK:-}" "${HOME:-}/.android/avd" /dev/kvm; do
  [[ "${entry}" == /* && "${entry}" != *,* && -e "${entry}" ]] || continue
  agent_search_flags+=("--allow-fs-read=${entry}")
done

mapfile -t worker_grants < <(
  cd "${worker_directory}"
  env -i "${environment_values[@]}" "${node_command}" \
    --permission \
    "--allow-fs-read=${repository_root}" \
    "${agent_search_flags[@]}" \
    scripts/worker-permissions.ts
)
if [[ "${#worker_grants[@]}" -ne 6 || -z "${worker_grants[0]}" || -z "${worker_grants[1]}" || -z "${worker_grants[2]}" || -z "${worker_grants[3]}" || -z "${worker_grants[4]}" || -z "${worker_grants[5]}" ]]; then
  echo "WORKER_LAUNCH_PERMISSIONS_INVALID" >&2
  exit 1
fi

IFS=, read -r -a read_paths <<<"${worker_grants[0]}"
IFS=, read -r -a write_paths <<<"${worker_grants[1]}"
mkdir -p -- "${write_paths[0]}"

inside_a_granted_folder() {
  local granted
  for granted in "${read_paths[@]}"; do
    [[ -d "${granted}" && "$1" == "${granted}/"* ]] && return 0
  done
  return 1
}

common=("${bwrap_flags[@]}" --ro-root --proc --hostname bakery-worker --cwd "${worker_directory}")
for directory in "${hidden_directories[@]}"; do
  common+=(--hide "${directory}")
done
for path in "${read_paths[@]}"; do
  [[ -e "${path}" ]] || continue
  for directory in "${masked_directories[@]}"; do
    if [[ "${path}" == "${directory}" || "${path}" == "${directory}/"* ]]; then
      target=$(readlink -f -- "${path}")
      if [[ -L "${path}" ]] && inside_a_granted_folder "${target}"; then
        common+=(--symlink "${target}" "${path}")
      else
        common+=(--ro "${path}")
      fi
      break
    fi
  done
done
pnpm_link="${node_bin}/pnpm"
if [[ -L "${node_bin}/corepack" && ! -e "${pnpm_link}" ]]; then
  for directory in "${masked_directories[@]}"; do
    if [[ "${pnpm_link}" == "${directory}/"* ]]; then
      corepack_script=$(readlink -f -- "${node_bin}/corepack")
      pnpm_script="${corepack_script%/*}/pnpm.js"
      if [[ -f "${pnpm_script}" ]] && inside_a_granted_folder "${pnpm_script}"; then
        common+=(--symlink "${pnpm_script}" "${pnpm_link}")
      fi
      break
    fi
  done
fi
for path in "${write_paths[@]}"; do
  [[ -e "${path}" ]] || continue
  common+=(--rw "${path}")
done
if [[ ",${BAKERY_WORKER_CAPABILITIES:-}," == *",android-emulator,"* ]]; then
  common+=(--kvm)
fi
common+=("${environment_flags[@]}" --env BAKERY_WORKER_NET_ALLOW --env BAKERY_WORKER_RUN_ALLOW)

node_flags=(--no-addons --disable-sigusr1 --import ./src/net-guard-bootstrap.ts)

egress_command=("${egress_launcher}" "${bwrap_flags[@]}" --node "${node_command}" --script "${egress_script}" --allow "${worker_grants[5]}" --)

if [[ "${1:-}" == --print-egress ]]; then
  printf '%s\n' "${worker_grants[5]}"
  exit 0
fi

if [[ "${1:-}" == --print-plan ]]; then
  printf '%s\n' \
    "BAKERY_WORKER_NET_ALLOW=${worker_grants[2]}" \
    "BAKERY_WORKER_RUN_ALLOW=${worker_grants[3]}" \
    "${launcher}" "${common[@]}" -- "${node_command}" \
    "${node_flags[@]}" src/main.ts
  exit 0
fi

worker_sandbox_problem "${userns_restriction}" "${worker_bwrap}" "${worker_bwrap_profile}" || exit 71

export BAKERY_WORKER_NET_ALLOW="${worker_grants[2]}"
export BAKERY_WORKER_RUN_ALLOW="${worker_grants[3]}"

"${launcher}" "${common[@]}" -- "${node_command}" scripts/install-stdio-programs.ts
if [[ "${1:-}" == --probe ]]; then
  exec "${egress_command[@]}" "${common[@]}" -- "${node_command}" "${node_flags[@]}" scripts/probe-native.ts
fi

worker_command=("${egress_command[@]}" "${common[@]}" -- "${node_command}" "${node_flags[@]}" src/main.ts)

if [[ "${BAKERY_WORKER_AUTO_UPDATE:-}" == off || -z "${BAKERY_WORKER_CHECKOUT_COMMIT:-}" ]]; then
  exec "${worker_command[@]}"
fi

update_request="${write_paths[0]}/update-request.json"
worker_status=0
"${worker_command[@]}" <&0 &
worker_pid=$!
trap 'kill -TERM "${worker_pid}" 2>/dev/null || true' TERM INT
while true; do
  wait "${worker_pid}" && worker_status=0 || worker_status=$?
  kill -0 "${worker_pid}" 2>/dev/null || break
done
trap - TERM INT

if [[ "${worker_status}" -eq 75 && -f "${update_request}" ]]; then
  bash "${script_directory}/update-checkout.sh" "${repository_root}" "${update_request}" || true
  exec "$0" "$@"
fi
exit "${worker_status}"
