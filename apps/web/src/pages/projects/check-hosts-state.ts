import type {
  RepositoryCheckHostEntry,
  RepositoryCheckHostsResponse,
} from "../../api/client.ts";

export const CHECK_HOSTS_LIMIT = 32;

export type HostRow = Readonly<{
  host: string;
  source: RepositoryCheckHostEntry["source"];
  foundIn: string | null;
  addedByName: string | null;
  addedAt: string | null;
  isNew: boolean;
}>;

export type HostsDraft = Readonly<{
  rows: readonly HostRow[];
  removedDefaults: readonly string[];
}>;

export type HostProblem = "empty" | "invalid" | "duplicate" | "tooMany";

export type HostInput =
  | Readonly<{ kind: "host"; host: string; keptOnlyHost: boolean }>
  | Readonly<{ kind: "empty" }>
  | Readonly<{ kind: "invalid" }>;

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_NAME = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);
const ADDRESS_SHAPE = /[/?#@]|^[a-z][a-z0-9+.-]*:\/\//i;
const NUMERIC_LABEL = /^(?:[0-9]+|0x[0-9a-f]*)$/;
const PUNYCODE_PREFIX = "xn--";
const HOST_LENGTH_LIMIT = 253;
const INTERNAL_NAMES = [
  "localhost",
  "local",
  "internal",
  "localdomain",
  "lan",
  "home.arpa",
  "arpa",
] as const;

export function isHostName(text: string): boolean {
  if (text.length > HOST_LENGTH_LIMIT || !HOST_NAME.test(text)) return false;
  const internal = INTERNAL_NAMES.some((name) =>
    text === name || text.endsWith(`.${name}`)
  );
  return !internal &&
    text.split(".").every((label) =>
      !NUMERIC_LABEL.test(label) && !label.startsWith(PUNYCODE_PREFIX)
    );
}

function hostOfAddress(text: string): string | null {
  const withScheme = text.includes("://") ? text : `https://${text}`;
  try {
    const parsed = new URL(withScheme);
    return parsed.username === "" && parsed.password === "" &&
        parsed.port === ""
      ? parsed.hostname
      : null;
  } catch {
    return null;
  }
}

export function readHostInput(text: string): HostInput {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "empty" };
  const address = ADDRESS_SHAPE.test(trimmed);
  const candidate = (address ? hostOfAddress(trimmed) : trimmed)?.toLowerCase();
  return candidate !== undefined && isHostName(candidate)
    ? { kind: "host", host: candidate, keptOnlyHost: address }
    : { kind: "invalid" };
}

export function parseHostParam(text: string | undefined): string[] {
  const found = (text ?? "").split(",").map((part) => part.trim().toLowerCase())
    .filter(isHostName);
  return [...new Set(found)].slice(0, CHECK_HOSTS_LIMIT);
}

export function draftOf(saved: RepositoryCheckHostsResponse): HostsDraft {
  return {
    rows: saved.hosts.map((entry) => ({ ...entry, isNew: false })),
    removedDefaults: saved.removedDefaults,
  };
}

const byHost = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function ordered(rows: readonly HostRow[]): HostRow[] {
  const group = (row: HostRow) =>
    row.source === "default" ? 0 : row.isNew ? 2 : 1;
  return [...rows].sort((a, b) =>
    group(a) - group(b) || byHost(a.host, b.host)
  );
}

export function hostProblem(
  draft: HostsDraft,
  input: HostInput,
): HostProblem | null {
  if (input.kind === "empty") return "empty";
  if (input.kind === "invalid") return "invalid";
  if (draft.rows.some((row) => row.host === input.host)) return "duplicate";
  return draft.rows.length >= CHECK_HOSTS_LIMIT ? "tooMany" : null;
}

export function addHost(draft: HostsDraft, host: string): HostsDraft {
  const restoring = draft.removedDefaults.includes(host);
  const row: HostRow = restoring
    ? {
      host,
      source: "default",
      foundIn: null,
      addedByName: null,
      addedAt: null,
      isNew: false,
    }
    : {
      host,
      source: "added",
      foundIn: null,
      addedByName: null,
      addedAt: null,
      isNew: true,
    };
  return {
    rows: ordered([...draft.rows, row]),
    removedDefaults: draft.removedDefaults.filter((entry) => entry !== host),
  };
}

export function removeHost(draft: HostsDraft, host: string): HostsDraft {
  const row = draft.rows.find((entry) => entry.host === host);
  if (row === undefined) return draft;
  return {
    rows: draft.rows.filter((entry) => entry.host !== host),
    removedDefaults: row.source === "default"
      ? [...draft.removedDefaults, host].sort(byHost)
      : draft.removedDefaults,
  };
}

export function alreadyAllowed(
  saved: RepositoryCheckHostsResponse,
  hosts: readonly string[],
): string[] {
  const allowed = new Set(saved.hosts.map((entry) => entry.host));
  return hosts.filter((host) => allowed.has(host));
}

export function hostsToSave(draft: HostsDraft): string[] {
  return draft.rows.map((row) => row.host).sort(byHost);
}

export function isChanged(
  draft: HostsDraft,
  saved: RepositoryCheckHostsResponse,
): boolean {
  const before = saved.hosts.map((row) => row.host).sort(byHost);
  const after = hostsToSave(draft);
  return before.length !== after.length ||
    before.some((host, index) => host !== after[index]);
}

export type HostsSource =
  | Readonly<{ kind: "default"; foundIn: string | null }>
  | Readonly<{ kind: "new" }>
  | Readonly<{ kind: "added"; name: string | null; at: string | null }>;

export function sourceOf(row: HostRow): HostsSource {
  if (row.source === "default") {
    return { kind: "default", foundIn: row.foundIn };
  }
  if (row.isNew) return { kind: "new" };
  return { kind: "added", name: row.addedByName, at: row.addedAt };
}

export type HostsLoadState =
  | "loading"
  | "error"
  | "empty"
  | "ready";

export function loadStateOf(
  read: Readonly<{
    isPending: boolean;
    isError: boolean;
    data: RepositoryCheckHostsResponse | undefined;
  }>,
): HostsLoadState {
  if (read.data !== undefined) {
    return read.data.hosts.length === 0 &&
        read.data.removedDefaults.length === 0
      ? "empty"
      : "ready";
  }
  return read.isError ? "error" : "loading";
}

export type HostRefusal = Readonly<{
  problem: HostProblem;
  host: string | null;
}>;

export function refusalOf(
  reason: string | null,
  path: string | null,
  hosts: readonly string[],
): HostRefusal | null {
  const index = path === null ? NaN : Number(path.split(/[./]/).at(-1));
  const host = Number.isInteger(index) ? hosts[index] ?? null : null;
  if (reason === "check_host_invalid") return { problem: "invalid", host };
  if (reason === "check_host_duplicate") return { problem: "duplicate", host };
  if (reason === "check_hosts_too_many") {
    return { problem: "tooMany", host: null };
  }
  return null;
}
