#!/usr/bin/env bash
set -euo pipefail

probe_interval_seconds="${BAKERY_INNGEST_PROBE_INTERVAL_SECONDS:-60}"
stalled_after_seconds="${BAKERY_INNGEST_STALLED_AFTER_SECONDS:-600}"
strikes_before_restart="${BAKERY_INNGEST_STRIKES_BEFORE_RESTART:-3}"
probe_timeout_seconds="${BAKERY_INNGEST_PROBE_TIMEOUT_SECONDS:-30}"
stop_grace_seconds="${BAKERY_INNGEST_STOP_GRACE_SECONDS:-30}"
inngest_port="${BAKERY_INNGEST_LISTEN_PORT:-8288}"
inngest_binary="${BAKERY_INNGEST_BINARY:-inngest}"
look_back_seconds=86400

log() {
  printf '{"level":"%s","msg":"bakery inngest supervisor: %s"}\n' "$1" "$2" >&2
}

"$inngest_binary" start "$@" &
inngest_pid=$!

stop_inngest() {
  kill -TERM "$inngest_pid" 2>/dev/null || true
  local waited=0
  while kill -0 "$inngest_pid" 2>/dev/null && ((waited < stop_grace_seconds)); do
    sleep 1
    waited=$((waited + 1))
  done
  kill -KILL "$inngest_pid" 2>/dev/null || true
}

forward_stop() {
  stop_inngest
  wait "$inngest_pid" 2>/dev/null || true
  exit 0
}
trap forward_stop TERM INT

utc_seconds_ago() {
  date -u -d "@$(($(date +%s) - $1))" +%Y-%m-%dT%H:%M:%SZ
}

stalled_runs_request() {
  printf '{"query":"query{runs(first:1,orderBy:[{field:QUEUED_AT,direction:ASC}],filter:{from:\\"%s\\",until:\\"%s\\",status:[QUEUED]}){edges{node{id}}}}"}' \
    "$(utc_seconds_ago "$look_back_seconds")" "$(utc_seconds_ago "$stalled_after_seconds")"
}

ask_inngest() {
  timeout "$probe_timeout_seconds" bash -c '
    exec 3<>"/dev/tcp/127.0.0.1/$1"
    printf "POST /v0/gql HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: %s\r\nConnection: close\r\n\r\n%s" "${#2}" "$2" >&3
    cat <&3
  ' ask-inngest "$inngest_port" "$1"
}

recently_started_runs_request() {
  printf '{"query":"query{runs(first:1,orderBy:[{field:STARTED_AT,direction:DESC}],filter:{from:\\"%s\\",timeField:STARTED_AT,status:[RUNNING,COMPLETED,FAILED,CANCELLED]}){edges{node{id}}}}"}' \
    "$(utc_seconds_ago "$stalled_after_seconds")"
}

executor_is_moving() {
  local stalled started
  stalled="$(ask_inngest "$(stalled_runs_request)" 2>/dev/null || true)"
  [[ "$stalled" == *'"edges":[]'* ]] && return 0
  started="$(ask_inngest "$(recently_started_runs_request)" 2>/dev/null || true)"
  [[ "$started" == *'"edges":[{'* ]]
}

strikes=0
while kill -0 "$inngest_pid" 2>/dev/null; do
  sleep "$probe_interval_seconds" &
  wait $! || true
  kill -0 "$inngest_pid" 2>/dev/null || break
  if executor_is_moving; then
    strikes=0
    continue
  fi
  strikes=$((strikes + 1))
  log WARN "a run has been queued for over ${stalled_after_seconds}s and none started in that time, or the run list did not answer (strike ${strikes} of ${strikes_before_restart})"
  if ((strikes >= strikes_before_restart)); then
    log ERROR "the executor is not starting queued runs; stopping inngest so the container restarts"
    stop_inngest
    wait "$inngest_pid" 2>/dev/null || true
    exit 70
  fi
done

inngest_status=0
wait "$inngest_pid" || inngest_status=$?
exit "$inngest_status"
