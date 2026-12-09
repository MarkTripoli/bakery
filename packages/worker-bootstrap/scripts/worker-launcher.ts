import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { isExactRelease } from "../src/manifest.ts";
import {
  MINIMUM_NODE_MAJOR,
  NODE_REQUIREMENT_MESSAGE,
  NODE_TOO_OLD_EXIT_CODE,
} from "../src/node-requirement.ts";

export const PAYLOAD_DAMAGED_EXIT_CODE = 65;
export const UNPACK_FAILED_EXIT_CODE = 73;
export const PAYLOAD_DAMAGED_MESSAGE =
  "Bakery worker download is damaged: install the release again";
export const UNPACK_FAILED_MESSAGE =
  "Bakery worker could not unpack itself: check that its folder or HOME is writable";
export const CGROUP_FAILED_EXIT_CODE = 78;
export const CGROUP_FAILED_MESSAGE =
  "Bakery worker could not set up its control group: run it as the bakery-worker service";
const OFFSET_DIGITS = 12;
const STALE_UNPACK_MINUTES = 60;

export type CgroupSource = Readonly<{ membership: string; mount: string }>;

export type LauncherOptions = Readonly<{
  release?: string;
  cgroup?: CgroupSource;
  selfCheckModule?: string;
}>;

export const SELF_CHECK_PASSED_MESSAGE = "Bakery worker self-check passed";
export const ROLLBACK_AFTER_STARTS = 3;

const HOST_CGROUP: CgroupSource = {
  membership: "/proc/self/cgroup",
  mount: "/sys/fs/cgroup",
};

const PLAIN_PATH = /^[A-Za-z0-9._/-]+$/;

function versionLines(release: string | undefined): string[] {
  return release === undefined
    ? []
    : [`BAKERY_VERSION=${release}`, "export BAKERY_VERSION"];
}

const RELEASE_NAME_PATTERN = "[A-Za-z0-9._-]*";

const ROLLBACK_LINES: readonly string[] = [
  "update_root=",
  'if [ "${1:-}" != --self-check ]; then',
  '  update_self=$(readlink -f "$0")',
  '  case "$update_self" in',
  '    */releases/*/bakery-worker) update_root=$(dirname "$(dirname "$(dirname "$update_self")")") ;;',
  "  esac",
  "fi",
  'if [ -n "$update_root" ]; then',
  '  mkdir -p "$update_root/candidate" 2>/dev/null || true',
  '  if [ ! -e "$update_root/candidate/bakery-worker" ]; then : > "$update_root/candidate/bakery-worker" 2>/dev/null || true; fi',
  "fi",
  'trial="$update_root/update-trial.json"',
  'if [ -n "$update_root" ] && [ -f "$trial" ]; then',
  `  from=$(sed -n 's/.*"from": *"\\(${RELEASE_NAME_PATTERN}\\)".*/\\1/p' "$trial")`,
  `  to=$(sed -n 's/.*"to": *"\\(${RELEASE_NAME_PATTERN}\\)".*/\\1/p' "$trial")`,
  '  starts=$(sed -n \'s/.*"starts": *\\([0-9]\\{1,6\\}\\).*/\\1/p\' "$trial")',
  "  starts=$((${starts:-0} + 1))",
  `  if [ "$starts" -ge ${ROLLBACK_AFTER_STARTS} ] && [ -n "$from" ] && [ -f "$update_root/releases/$from/bakery-worker" ]; then`,
  '    ln -s "releases/$from" "$update_root/.current-rollback-$$"',
  '    mv -T "$update_root/.current-rollback-$$" "$update_root/current"',
  `    printf '{"version": "%s"}\\n' "\${to%-linux-*}" > "$update_root/update-rolled-back.json.$$"`,
  '    mv -f "$update_root/update-rolled-back.json.$$" "$update_root/update-rolled-back.json"',
  '    rm -f "$trial"',
  '    exec "$update_root/releases/$from/bakery-worker" "$@"',
  "  fi",
  `  printf '{"from": "%s", "to": "%s", "starts": %s}\\n' "$from" "$to" "$starts" > "$trial.$$"`,
  '  mv -f "$trial.$$" "$trial"',
  "fi",
];

const NODE_LINES: readonly string[] = [
  'node="${BAKERY_NODE:-}"',
  'if [ -z "$node" ]; then node=$(command -v node 2>/dev/null || true); fi',
  "major=",
  'if [ -n "$node" ] && [ -x "$node" ]; then',
  '  major=$("$node" -p \'process.versions.node.split(".")[0]\' 2>/dev/null || true)',
  "fi",
  'case "$major" in "" | *[!0-9]*) major=0 ;; esac',
  `if [ "$major" -lt ${MINIMUM_NODE_MAJOR} ]; then`,
  `  printf '%s\\n' '${NODE_REQUIREMENT_MESSAGE}' >&2`,
  `  exit ${NODE_TOO_OLD_EXIT_CODE}`,
  "fi",
  'case "$node" in /*) ;; *) node=$(cd "$(dirname "$node")" && pwd -P)/$(basename "$node") ;; esac',
];

const TRUST_LINES: readonly string[] = [
  'self=$(readlink -f "$0")',
  'beside=$(dirname "$self")',
  'cache="${XDG_CACHE_HOME:-${HOME:-/nonexistent}/.cache}/bakery-worker"',
  "uid=$(id -u)",
  "work=",
  "discard_work() {",
  '  if [ -n "$work" ]; then rm -rf "$work" 2>/dev/null || true; fi',
  "  work=",
  "}",
  "trap discard_work EXIT",
  "trap 'exit 129' HUP",
  "trap 'exit 130' INT",
  "trap 'exit 143' TERM",
  "tree_digest() {",
  '  (cd "$1" && find . ! -type d ! -path ./.complete -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) |',
  '    sha256sum | cut -d " " -f 1',
  "}",
  "trusted() {",
  '  [ -d "$1" ] && [ ! -L "$1" ] && [ -f "$1/.complete" ] || return 1',
  '  [ -z "$(find "$1" \\( -type l -o ! -uid "$uid" -o -perm /022 \\) -print -quit 2>/dev/null)" ] || return 1',
  '  [ "$(cat "$1/.complete")" = "$(tree_digest "$1")" ]',
  "}",
];

const UNPACK_LINES: readonly string[] = [
  "unpacked=",
  'for base in "$beside" "$cache"; do',
  '  target="$base/.bakery-worker-$payload_sha256"',
  '  if trusted "$target"; then unpacked=$target; break; fi',
  '  mkdir -p "$base" 2>/dev/null || continue',
  '  work=$(mktemp -d "$base/.bakery-worker-unpack.XXXXXXXX" 2>/dev/null) || continue',
  '  tail -c "+$payload_offset" "$self" > "$work/payload.tgz" || { discard_work; continue; }',
  '  actual=$(sha256sum "$work/payload.tgz" | cut -d " " -f 1)',
  '  if [ "$actual" != "$payload_sha256" ]; then',
  `    printf '%s\\n' '${PAYLOAD_DAMAGED_MESSAGE}' >&2`,
  `    exit ${PAYLOAD_DAMAGED_EXIT_CODE}`,
  "  fi",
  '  if (umask 077 && mkdir "$work/root" && tar --no-same-owner --no-same-permissions -xzf "$work/payload.tgz" -C "$work/root" &&',
  '    tree_digest "$work/root" > "$work/complete" && mv "$work/complete" "$work/root/.complete" &&',
  '    { sync -f "$work/root" 2>/dev/null || sync; }); then',
  '    if [ -e "$target" ] || [ -L "$target" ]; then',
  '      trusted "$target" || mv -T "$target" "$work/replaced" 2>/dev/null || true',
  "    fi",
  '    mv -T "$work/root" "$target" 2>/dev/null || true',
  '    if trusted "$target"; then unpacked=$target; fi',
  "  fi",
  "  discard_work",
  '  if [ -n "$unpacked" ]; then break; fi',
  "done",
  'if [ -z "$unpacked" ]; then',
  `  printf '%s\\n' '${UNPACK_FAILED_MESSAGE}' >&2`,
  `  exit ${UNPACK_FAILED_EXIT_CODE}`,
  "fi",
];

const SWEEP_LINES: readonly string[] = [
  'for base in "$beside" "$cache"; do',
  `  find "$base" -mindepth 1 -maxdepth 1 -type d -name '.bakery-worker-unpack.*' -uid "$uid" -mmin +${STALE_UNPACK_MINUTES} -exec rm -rf {} + 2>/dev/null || true`,
  "done",
  'touch "$unpacked" 2>/dev/null || true',
  'find "$(dirname "$unpacked")" -mindepth 1 -maxdepth 1 -type d -uid "$uid" \\',
  "  -regextype posix-extended -regex '.*/\\.bakery-worker-[0-9a-f]{64}' \\",
  "  ! -name \".bakery-worker-$payload_sha256\" -printf '%T@ %p\\n' 2>/dev/null |",
  "  sort -rn | tail -n +2 | cut -d ' ' -f 2- |",
  '  while IFS= read -r old; do rm -rf "$old" 2>/dev/null || true; done',
];

function selfCheckLines(module: string | undefined): string[] {
  const load = module === undefined ? [] : [
    `  "$node" --input-type=module -e 'await import(process.argv[1]); process.exit(0)' "$unpacked/${module}" > /dev/null`,
  ];
  return [
    'if [ "${1:-}" = --self-check ]; then',
    ...load,
    `  printf '%s\\n' '${SELF_CHECK_PASSED_MESSAGE}'`,
    "  exit 0",
    "fi",
  ];
}

function cgroupLines(source: CgroupSource): string[] {
  if (!PLAIN_PATH.test(source.membership) || !PLAIN_PATH.test(source.mount)) {
    throw new Error("The control group paths must be plain paths.");
  }
  return [
    `if [ -z "\${BAKERY_WORKER_CGROUP_ROOT:-}" ] && [ -r ${source.membership} ]; then`,
    `  membership=$(sed -n 's/^0:://p' ${source.membership})`,
    '  case "$membership" in',
    "    */supervisor)",
    `      BAKERY_WORKER_CGROUP_ROOT="${source.mount}\${membership%/supervisor}"`,
    "      export BAKERY_WORKER_CGROUP_ROOT",
    `      if ! { printf '%s\\n' '+pids +memory' > "$BAKERY_WORKER_CGROUP_ROOT/cgroup.subtree_control"; } 2>/dev/null; then`,
    `        printf '%s\\n' '${CGROUP_FAILED_MESSAGE}' >&2`,
    `        exit ${CGROUP_FAILED_EXIT_CODE}`,
    "      fi",
    "      ;;",
    "  esac",
    "fi",
  ];
}

function header(
  sha256: string,
  entry: string,
  offset: string,
  options: LauncherOptions,
): string {
  return [
    "#!/bin/sh",
    "set -eu",
    `payload_sha256=${sha256}`,
    `payload_offset=${offset}`,
    `entry=${entry}`,
    ...versionLines(options.release),
    ...ROLLBACK_LINES,
    ...NODE_LINES,
    ...TRUST_LINES,
    ...UNPACK_LINES,
    ...SWEEP_LINES,
    ...selfCheckLines(options.selfCheckModule),
    ...cgroupLines(options.cgroup ?? HOST_CGROUP),
    'BAKERY_NODE="$node"',
    'PATH="$(dirname "$node"):${PATH:-/usr/bin:/bin}"',
    "export BAKERY_NODE PATH",
    "trap - EXIT HUP INT TERM",
    'exec "$unpacked/$entry" "$@"',
    "",
  ].join("\n");
}

export function launcherFor(
  payload: Uint8Array,
  entry: string,
  options: LauncherOptions = {},
): Uint8Array {
  if (!PLAIN_PATH.test(entry) || entry.includes("..")) {
    throw new Error("The launcher entry must be a plain relative path.");
  }
  if (
    options.selfCheckModule !== undefined &&
    (!PLAIN_PATH.test(options.selfCheckModule) ||
      options.selfCheckModule.includes(".."))
  ) {
    throw new Error("The self-check module must be a plain relative path.");
  }
  if (options.release !== undefined && !isExactRelease(options.release)) {
    throw new Error("The launcher release must be an exact version.");
  }
  const sha256 = createHash("sha256").update(payload).digest("hex");
  const sized = header(sha256, entry, "0".repeat(OFFSET_DIGITS), options);
  const offset = String(Buffer.byteLength(sized) + 1).padStart(
    OFFSET_DIGITS,
    "0",
  );
  const text = Buffer.from(header(sha256, entry, offset, options));
  const out = new Uint8Array(text.byteLength + payload.byteLength);
  out.set(text, 0);
  out.set(payload, text.byteLength);
  return out;
}
