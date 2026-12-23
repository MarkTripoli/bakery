#!/usr/bin/env bash
set -euo pipefail

repository_root=${1:?repository root required}
request_file=${2:?request file required}
refused_file="$(dirname -- "${request_file}")/update-refused.json"
prefix=

trap 'rm -f -- "${request_file}"' EXIT

requested_prefix() {
  sed -n 's/.*"checkout"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{12\}\)".*/\1/p' "${request_file}" | head -n 1
}

refuse() {
  echo "WORKER_CHECKOUT_UPDATE_REFUSED: $1" >&2
  if [[ -n "${prefix}" ]]; then
    printf '{"checkout":"%s","detail":"%s","at":%s}\n' "${prefix}" "$1" "$(date +%s)" >"${refused_file}"
  fi
  exit 1
}

[[ -f "${request_file}" ]] || refuse "no update request"
prefix=$(requested_prefix)
[[ -n "${prefix}" ]] || refuse "the update request names no build"

[[ -z "$(git -C "${repository_root}" status --porcelain --untracked-files=no)" ]] || refuse "the checkout has local changes"
git -C "${repository_root}" fetch --quiet origin || refuse "fetch failed"
commit=$(git -C "${repository_root}" rev-parse --verify --quiet "${prefix}^{commit}") || refuse "the build is not in this repository"
git -C "${repository_root}" checkout --quiet --detach "${commit}" || refuse "checkout failed"
rm -f -- "${refused_file}"
echo "worker checkout moved to ${commit}"
