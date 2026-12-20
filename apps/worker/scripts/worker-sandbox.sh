worker_sandbox_problem() {
  local restriction=$1 bwrap=$2 profile=$3
  [[ -r "${restriction}" && "$(<"${restriction}")" == 1 ]] || return 0
  local -a missing=()
  if [[ ! -x "${bwrap}" ]]; then
    missing+=("the Bubblewrap copy ${bwrap}")
  fi
  if [[ ! -f "${profile}" ]]; then
    missing+=("the AppArmor profile ${profile}")
  elif [[ -x "${bwrap}" ]] && ! "${bwrap}" --unshare-user --ro-bind / / true >/dev/null 2>&1; then
    missing+=("a loaded bakery-worker-bwrap AppArmor profile")
  fi
  [[ "${#missing[@]}" -eq 0 ]] && return 0
  local joined
  joined=$(printf '%s and ' "${missing[@]}")
  echo "WORKER_SANDBOX_UNAVAILABLE: this system blocks user namespaces and the worker is missing ${joined% and }; load the profile with: sudo apparmor_parser -r -W ${profile} then restart the worker; see the \"On Ubuntu, give the worker its own copy of Bubblewrap\" step of Set it up by hand" >&2
  return 71
}
