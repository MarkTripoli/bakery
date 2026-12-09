export const CHECK_HOSTS_MAX = 32;
const HOST_MAX_LENGTH = 253;
const LABEL_MAX_LENGTH = 63;
const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const NUMERIC_LABEL = /^(?:[0-9]+|0x[0-9a-f]*)$/;
const LOOPBACK_NAMES = new Set(["localhost", "localhost.localdomain"]);
const INTERNAL_SUFFIXES = [
  "localhost",
  "local",
  "internal",
  "localdomain",
  "lan",
  "home.arpa",
  "arpa",
] as const;
const PUNYCODE_PREFIX = "xn--";

export const NPM_REGISTRY_HOST = "registry.npmjs.org";
export const JSR_HOST = "jsr.io";
export const JSR_NPM_HOST = "npm.jsr.io";
export const YARN_REGISTRY_HOST = "registry.yarnpkg.com";
const KNOWN_REGISTRY_HOSTS: ReadonlySet<string> = new Set([
  NPM_REGISTRY_HOST,
  JSR_HOST,
  JSR_NPM_HOST,
  YARN_REGISTRY_HOST,
]);

export type CheckHostRefusal =
  | "check_host_invalid"
  | "check_host_duplicate"
  | "check_hosts_too_many";

export type CheckHostListVerdict =
  | { readonly ok: true; readonly hosts: readonly string[] }
  | {
    readonly ok: false;
    readonly reason: CheckHostRefusal;
    readonly index: number;
  };

export function normalizeCheckHost(raw: string): string | null {
  const host = raw.trim().toLowerCase();
  if (host.length === 0 || host.length > HOST_MAX_LENGTH) return null;
  if (LOOPBACK_NAMES.has(host)) return null;
  if (
    INTERNAL_SUFFIXES.some((suffix) =>
      host === suffix || host.endsWith(`.${suffix}`)
    )
  ) return null;
  const labels = host.split(".");
  if (labels.length < 2) return null;
  const valid = labels.every((label) =>
    label.length <= LABEL_MAX_LENGTH && LABEL.test(label) &&
    !NUMERIC_LABEL.test(label) && !label.startsWith(PUNYCODE_PREFIX)
  );
  return valid ? host : null;
}

export function validateCheckHosts(
  entries: readonly string[],
): CheckHostListVerdict {
  if (entries.length > CHECK_HOSTS_MAX) {
    return {
      ok: false,
      reason: "check_hosts_too_many",
      index: CHECK_HOSTS_MAX,
    };
  }
  const seen = new Set<string>();
  const hosts: string[] = [];
  for (const [index, entry] of entries.entries()) {
    const host = normalizeCheckHost(entry);
    if (host === null) {
      return { ok: false, reason: "check_host_invalid", index };
    }
    if (seen.has(host)) {
      return { ok: false, reason: "check_host_duplicate", index };
    }
    seen.add(host);
    hosts.push(host);
  }
  return { ok: true, hosts };
}

export type PackageFile = {
  readonly path: string;
  readonly text: string | null;
};

export type DefaultCheckHost = {
  readonly host: string;
  readonly foundIn: string;
};

export type CheckHostDefaults = {
  readonly hosts: readonly DefaultCheckHost[];
  readonly readable: boolean;
};

const PACKAGE_FILE =
  /(?:^|\/)(?:package\.json|deno\.jsonc?|jsr\.jsonc?|\.npmrc|\.yarnrc\.yml|pnpm-workspace\.yaml)$/;

export function isPackageFilePath(path: string): boolean {
  return PACKAGE_FILE.test(path);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function stripJsonComments(text: string): string {
  let output = "";
  let inString = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    const next = text[index + 1];
    if (inString) {
      output += char;
      if (char === "\\") {
        output += next ?? "";
        index++;
      } else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      output += char;
    } else if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index++;
      output += "\n";
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 1;
    } else output += char;
  }
  return output.replace(/,(\s*[}\]])/g, "$1");
}

export function parseObject(
  text: string,
  comments: boolean,
): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(
      comments ? stripJsonComments(text) : text,
    );
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function stringValues(value: unknown): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }
  return Object.values(value).filter((entry): entry is string =>
    typeof entry === "string"
  );
}

function specifierHosts(specifiers: readonly string[]): string[] {
  const hosts: string[] = [];
  for (const specifier of specifiers) {
    if (specifier.startsWith("jsr:")) hosts.push(JSR_HOST);
    if (specifier.startsWith("npm:")) hosts.push(NPM_REGISTRY_HOST);
  }
  return hosts;
}

function urlHost(value: string): string | null {
  const trimmed = value.trim().replace(/^["']|["']$/g, "");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  return normalizeCheckHost(url.hostname);
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

function packageJsonHosts(text: string): string[] | null {
  const manifest = parseObject(text, false);
  if (manifest === null) return null;
  const specifiers = DEPENDENCY_FIELDS.flatMap((field) =>
    stringValues(manifest[field])
  );
  const names = DEPENDENCY_FIELDS.flatMap((field) => {
    const value = manifest[field];
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.keys(value)
      : [];
  });
  const hosts = specifierHosts(specifiers).map((host) =>
    host === JSR_HOST ? JSR_NPM_HOST : host
  );
  if (names.length > 0) hosts.unshift(NPM_REGISTRY_HOST);
  if (names.some((name) => name.startsWith("@jsr/"))) hosts.push(JSR_NPM_HOST);
  const registry =
    (manifest.publishConfig as Record<string, unknown> | undefined)
      ?.registry;
  if (typeof registry === "string") {
    const host = urlHost(registry);
    if (host !== null) hosts.push(host);
  }
  return hosts;
}

function denoJsonHosts(text: string): string[] | null {
  const config = parseObject(text, true);
  if (config === null) return null;
  const imports = stringValues(config.imports);
  const scopes = config.scopes !== null && typeof config.scopes === "object"
    ? Object.values(config.scopes as Record<string, unknown>).flatMap(
      stringValues,
    )
    : [];
  return specifierHosts([...imports, ...scopes]);
}

function jsrJsonHosts(text: string): string[] | null {
  return parseObject(text, true) === null ? null : [JSR_HOST];
}

const NPMRC_REGISTRY = /^\s*(?:@[a-z0-9._~-]+:)?registry\s*=\s*(\S+)\s*$/i;

function npmrcHosts(text: string): string[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = NPMRC_REGISTRY.exec(line);
    const host = match ? urlHost(match[1]!) : null;
    return host === null ? [] : [host];
  });
}

const YAML_REGISTRY =
  /^\s*"?(?:npmRegistryServer|registry|"?@[a-z0-9._~-]+:registry)"?\s*:\s*(\S+)\s*$/i;

function yamlHosts(text: string): string[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = YAML_REGISTRY.exec(line);
    const host = match ? urlHost(match[1]!) : null;
    return host === null ? [] : [host];
  });
}

function hostsOf(file: PackageFile & { text: string }): string[] | null {
  const name = baseName(file.path);
  if (name === "package.json") return packageJsonHosts(file.text);
  if (name === "deno.json" || name === "deno.jsonc") {
    return denoJsonHosts(file.text);
  }
  if (name === "jsr.json" || name === "jsr.jsonc") {
    return jsrJsonHosts(file.text);
  }
  if (name === ".npmrc") return npmrcHosts(file.text);
  return yamlHosts(file.text);
}

export function detectCheckHostDefaults(
  files: readonly PackageFile[],
): CheckHostDefaults {
  const found = new Map<string, string>();
  let readable = true;
  const ordered = files.filter((file) => isPackageFilePath(file.path))
    .toSorted((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (const file of ordered) {
    if (file.text === null) {
      readable = false;
      continue;
    }
    const hosts = hostsOf({ path: file.path, text: file.text });
    if (hosts === null) {
      readable = false;
      continue;
    }
    for (const host of hosts) {
      if (!KNOWN_REGISTRY_HOSTS.has(host)) continue;
      if (!found.has(host)) found.set(host, file.path);
    }
  }
  return {
    readable,
    hosts: [...found].map(([host, foundIn]) => ({ host, foundIn })).toSorted(
      (a, b) => a.host < b.host ? -1 : a.host > b.host ? 1 : 0,
    ).slice(0, CHECK_HOSTS_MAX),
  };
}

export type StoredCheckHostRow = {
  readonly host: string;
  readonly source: "default" | "added";
  readonly foundIn: string | null;
  readonly removed: boolean;
  readonly addedByName: string | null;
  readonly addedAt: string | null;
};

export type CheckHostState = {
  readonly defaults: readonly DefaultCheckHost[];
  readonly defaultsReadable: boolean;
  readonly saved: boolean;
  readonly rows: readonly StoredCheckHostRow[];
};

export type CheckHostView = {
  readonly host: string;
  readonly source: "default" | "added";
  readonly foundIn: string | null;
  readonly addedByName: string | null;
  readonly addedAt: string | null;
};

export type CheckHostReadModel = {
  readonly hosts: readonly CheckHostView[];
  readonly removedDefaults: readonly string[];
  readonly defaultsReadable: boolean;
};

const byHost = (a: { host: string }, b: { host: string }) =>
  a.host < b.host ? -1 : a.host > b.host ? 1 : 0;

export function assembleCheckHosts(state: CheckHostState): CheckHostReadModel {
  const listed = new Map<string, CheckHostView>();
  const removed = new Set<string>();
  if (state.saved) {
    for (const row of state.rows) {
      if (row.removed) removed.add(row.host);
      else {
        listed.set(row.host, {
          host: row.host,
          source: row.source,
          foundIn: row.foundIn,
          addedByName: row.source === "added" ? row.addedByName : null,
          addedAt: row.source === "added" ? row.addedAt : null,
        });
      }
    }
  }
  for (const entry of state.defaults) {
    if (listed.has(entry.host) || removed.has(entry.host)) continue;
    listed.set(entry.host, {
      host: entry.host,
      source: "default",
      foundIn: entry.foundIn,
      addedByName: null,
      addedAt: null,
    });
  }
  const views = [...listed.values()];
  const added = views.filter((view) => view.source === "added").toSorted(
    byHost,
  );
  const defaults = views.filter((view) => view.source === "default")
    .toSorted(byHost).slice(0, Math.max(0, CHECK_HOSTS_MAX - added.length));
  return {
    hosts: [...defaults, ...added.slice(0, CHECK_HOSTS_MAX)],
    removedDefaults: [...removed].toSorted(),
    defaultsReadable: state.defaultsReadable,
  };
}

export function effectiveCheckHosts(state: CheckHostState): string[] {
  return assembleCheckHosts(state).hosts.map((view) => view.host).toSorted();
}

export type CheckHostWrite = {
  readonly host: string;
  readonly source: "default" | "added";
  readonly foundIn: string | null;
  readonly removed: boolean;
  readonly keepAddedBy: boolean;
};

export function planCheckHostWrite(
  state: CheckHostState,
  hosts: readonly string[],
): CheckHostWrite[] {
  const current = new Map(
    state.saved ? state.rows.map((row) => [row.host, row]) : [],
  );
  const defaults = new Map(
    state.defaults.map((entry) => [entry.host, entry.foundIn]),
  );
  const wanted = new Set(hosts);
  const writes: CheckHostWrite[] = [];
  for (const host of hosts) {
    const row = current.get(host);
    if (defaults.has(host)) {
      writes.push({
        host,
        source: "default",
        foundIn: defaults.get(host)!,
        removed: false,
        keepAddedBy: false,
      });
    } else if (row !== undefined && !row.removed) {
      writes.push({
        host,
        source: row.source,
        foundIn: row.foundIn,
        removed: false,
        keepAddedBy: row.source === "added",
      });
    } else {
      writes.push({
        host,
        source: "added",
        foundIn: null,
        removed: false,
        keepAddedBy: false,
      });
    }
  }
  const removedHosts = new Set<string>();
  for (const [host, foundIn] of defaults) {
    if (wanted.has(host)) continue;
    removedHosts.add(host);
    writes.push({
      host,
      source: "default",
      foundIn,
      removed: true,
      keepAddedBy: false,
    });
  }
  for (const row of current.values()) {
    if (wanted.has(row.host) || removedHosts.has(row.host)) continue;
    if (row.removed || row.source === "default") {
      writes.push({
        host: row.host,
        source: "default",
        foundIn: row.foundIn,
        removed: true,
        keepAddedBy: false,
      });
    }
  }
  return writes.toSorted(byHost);
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

function decodeBase64(value: string): string | null {
  try {
    return utf8.decode(
      Uint8Array.from(atob(value), (char) => char.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}

export function sourcePackageFiles(
  source: {
    readonly entries: readonly { path: string; contentBase64: string }[];
    readonly skipped: readonly { path: string }[];
  },
  registryFiles: readonly PackageFile[],
): PackageFile[] {
  return [
    ...source.entries.filter((entry) => isPackageFilePath(entry.path)).map((
      entry,
    ) => ({ path: entry.path, text: decodeBase64(entry.contentBase64) })),
    ...source.skipped.filter((entry) => isPackageFilePath(entry.path)).map((
      entry,
    ) => ({ path: entry.path, text: null })),
    ...registryFiles,
  ];
}
