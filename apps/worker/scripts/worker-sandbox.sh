worker_sandbox_problem() {
  local restriction=$1 bwrap=$2 profile=$3 loaded_profiles=$4
  [[ -r "${restriction}" && "$(<"${restriction}")" == 1 ]] || return 0
  local -a missing=()
  [[ -x "${bwrap}" ]] || missing+=("the Bubblewrap copy ${bwrap}")
  if [[ ! -f "${profile}" ]]; then
    missing+=("the AppArmor profile ${profile}")
  elif [[ -r "${loaded_profiles}" ]] && ! grep -q '^bakery-worker-bwrap ' "${loaded_profiles}"; then
    missing+=("a loaded bakery-worker-bwrap AppArmor profile")
  fi
  [[ "${#missing[@]}" -eq 0 ]] && return 0
  local joined
  joined=$(printf '%s and ' "${missing[@]}")
  echo "WORKER_SANDBOX_UNAVAILABLE: this system blocks user namespaces and the worker is missing ${joined% and }; run the \"On Ubuntu, give the worker its own copy of Bubblewrap\" step of Set it up by hand" >&2
  return 71
}
