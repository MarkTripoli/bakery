import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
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
const OFFSET_DIGITS = 12;

function header(sha256: string, entry: string, offset: string): string {
  return [
    "#!/bin/sh",
    "set -eu",
    `payload_sha256=${sha256}`,
    `payload_offset=${offset}`,
    `entry=${entry}`,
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
    'self=$(readlink -f "$0")',
    "unpacked=",
    'for base in "$(dirname "$self")" "${XDG_CACHE_HOME:-${HOME:-/nonexistent}/.cache}/bakery-worker"; do',
    '  target="$base/.bakery-worker-$payload_sha256"',
    '  if [ -f "$target/.complete" ]; then unpacked=$target; break; fi',
    '  mkdir -p "$base" 2>/dev/null || continue',
    '  work=$(mktemp -d "$base/.bakery-worker-unpack.XXXXXXXX" 2>/dev/null) || continue',
    '  tail -c "+$payload_offset" "$self" > "$work/payload.tgz"',
    '  actual=$(sha256sum "$work/payload.tgz" | cut -d " " -f 1)',
    '  if [ "$actual" != "$payload_sha256" ]; then',
    '    rm -rf "$work"',
    `    printf '%s\\n' '${PAYLOAD_DAMAGED_MESSAGE}' >&2`,
    `    exit ${PAYLOAD_DAMAGED_EXIT_CODE}`,
    "  fi",
    '  mkdir "$work/root"',
    '  if tar -xzf "$work/payload.tgz" -C "$work/root" && : > "$work/root/.complete" &&',
    '    { mv -T "$work/root" "$target" 2>/dev/null || [ -f "$target/.complete" ]; }; then',
    '    rm -rf "$work"',
    "    unpacked=$target",
    "    break",
    "  fi",
    '  rm -rf "$work"',
    "done",
    'if [ -z "$unpacked" ]; then',
    `  printf '%s\\n' '${UNPACK_FAILED_MESSAGE}' >&2`,
    `  exit ${UNPACK_FAILED_EXIT_CODE}`,
    "fi",
    'PATH="$(dirname "$node"):${PATH:-/usr/bin:/bin}"',
    "export PATH",
    'exec "$unpacked/$entry" "$@"',
    "exit 70",
    "",
  ].join("\n");
}

export function launcherFor(payload: Uint8Array, entry: string): Uint8Array {
  if (!/^[A-Za-z0-9._/-]+$/.test(entry) || entry.includes("..")) {
    throw new Error("The launcher entry must be a plain relative path.");
  }
  const sha256 = createHash("sha256").update(payload).digest("hex");
  const sized = header(sha256, entry, "0".repeat(OFFSET_DIGITS));
  const offset = String(Buffer.byteLength(sized) + 1).padStart(
    OFFSET_DIGITS,
    "0",
  );
  const text = Buffer.from(header(sha256, entry, offset));
  const out = new Uint8Array(text.byteLength + payload.byteLength);
  out.set(text, 0);
  out.set(payload, text.byteLength);
  return out;
}
