import {
  CHECK_BLOCKED_HOST_MAX_LENGTH,
  CHECK_BLOCKED_HOSTS_MAX_ITEMS,
} from "../../../packages/contracts/src/check-evidence.ts";

export const CHECK_HOSTS_MAX = 32;
export const CHECK_HOST_PORT = 443;
export const CHECK_HOSTS_INVALID_CODE = "CHECK_HOSTS_INVALID";

const HOST_MAX_LENGTH = 253;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_OR_HEX = /^(?:[0-9]+|0x[0-9a-f]*)$/;
const REFUSED_SUFFIXES = Object.freeze([
  "local",
  "localhost",
  "localdomain",
  "internal",
  "intranet",
  "lan",
  "home",
  "corp",
  "private",
  "home.arpa",
]);
const PUNYCODE_PREFIX = "xn--";

export function isCheckHost(value: unknown): value is string {
  if (typeof value !== "string" || value.length > HOST_MAX_LENGTH) return false;
  const labels = value.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((label) => LABEL.test(label))) return false;
  if (labels.some((label) => label.startsWith(PUNYCODE_PREFIX))) return false;
  if (NUMERIC_OR_HEX.test(labels[labels.length - 1]!)) return false;
  return !REFUSED_SUFFIXES.some((suffix) =>
    value === suffix || value.endsWith(`.${suffix}`)
  );
}

export type CheckHostsRead =
  | { readonly ok: true; readonly hosts: readonly string[] }
  | { readonly ok: false; readonly detail: string };

export function readCheckHosts(value: unknown): CheckHostsRead {
  if (value === undefined) return { ok: true, hosts: [] };
  if (!Array.isArray(value)) {
    return {
      ok: false,
      detail: "checkHosts must be a list of host names; no process started.",
    };
  }
  if (value.length > CHECK_HOSTS_MAX) {
    return {
      ok: false,
      detail:
        `checkHosts holds more than ${CHECK_HOSTS_MAX} hosts; no process started.`,
    };
  }
  const invalid = value.findIndex((entry) => !isCheckHost(entry));
  if (invalid >= 0) {
    return {
      ok: false,
      detail:
        `checkHosts entry ${invalid} is not an exact lowercase DNS name with at least two labels and no port, scheme, path, wildcard or address; no process started.`,
    };
  }
  return { ok: true, hosts: [...new Set(value as string[])] };
}

export function checkEgressList(hosts: readonly string[]): string {
  return hosts.map((host) => `${host}:${CHECK_HOST_PORT}`).join(",");
}

const HOST_TOKEN = "((?:[A-Za-z0-9-]{1,63}\\.){1,126}[A-Za-z0-9-]{1,63})";
const SPAN = "[^\\n]{0,300}?";
const USERINFO = "(?:[^\\s/@]{1,100}@)?";
const SCAN_LIMIT_BYTES = 262_144;

const BLOCKED_HOST_PATTERNS: readonly RegExp[] = Object.freeze([
  new RegExp(
    `\\b(?:ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_FAIL)[ \\t]+${HOST_TOKEN}`,
    "gi",
  ),
  new RegExp(
    `\\bgetaddrinfo\\b[^\\n]{0,120}?\\s${HOST_TOKEN}(?::\\d{1,5})?[\\s.,;:'")\\]]{0,8}$`,
    "gim",
  ),
  new RegExp(
    `\\bfailed to (?:load|fetch|download|get|resolve)\\b${SPAN}https?://${USERINFO}${HOST_TOKEN}`,
    "gi",
  ),
  new RegExp(
    `\\bImport ["'\`]https?://${USERINFO}${HOST_TOKEN}${SPAN}failed`,
    "gi",
  ),
  new RegExp(
    `\\berror sending request for url \\(https?://${USERINFO}${HOST_TOKEN}`,
    "gi",
  ),
  new RegExp(`\\bCould not resolve host(?:name)?:?[ \\t]+${HOST_TOKEN}`, "gi"),
  new RegExp(
    `\\brequest to https?://${USERINFO}${HOST_TOKEN}${SPAN}failed`,
    "gi",
  ),
  new RegExp(`\\bunable to access ['"]https?://${USERINFO}${HOST_TOKEN}`, "gi"),
  new RegExp(`\\bHTTPSConnectionPool\\(host=['"]${HOST_TOKEN}['"]`, "gi"),
  new RegExp(`\\bFailed to resolve ['"]${HOST_TOKEN}['"]`, "gi"),
  new RegExp(
    `\\blookup ${HOST_TOKEN}(?: on [^:\\s]{1,64}:\\d{1,5})?: (?:no such host|server misbehaving|Temporary failure)`,
    "gi",
  ),
  new RegExp(`\\bUnknownHostException:?[ \\t]+${HOST_TOKEN}`, "gi"),
  new RegExp(`\\bUnknown host[ \\t]+${HOST_TOKEN}`, "gi"),
]);

export function extractBlockedHosts(
  text: string,
  allowed: readonly string[],
): string[] {
  const permitted = new Set(allowed);
  const found = new Set<string>();
  const scanned = text.slice(-SCAN_LIMIT_BYTES);
  for (const pattern of BLOCKED_HOST_PATTERNS) {
    for (const match of scanned.matchAll(pattern)) {
      const host = match[1]!.toLowerCase();
      if (
        isCheckHost(host) && host.length <= CHECK_BLOCKED_HOST_MAX_LENGTH &&
        !permitted.has(host)
      ) found.add(host);
      if (found.size >= CHECK_BLOCKED_HOSTS_MAX_ITEMS) return [...found];
    }
  }
  return [...found];
}
