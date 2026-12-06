import { readEnvironmentSnapshot } from "@bakery/config";
import { isUuid } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import { hasAsciiControlCharacter } from "../../platform/control-characters.ts";

function refuse(code: "DEPENDENCY_UNAVAILABLE" | "RESOURCE_NOT_FOUND"): never {
  throw new StandardError({ code });
}

const TRUSTED_REPOSITORIES_ENV = "BAKERY_TRUSTED_REPOSITORIES_JSON";
const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_CONFIG_ENTRIES = 128;
export const MAX_PATH_BYTES = 4096;
export const GIT_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const CONFIG_FIELDS: Readonly<Record<string, true>> = {
  schemaVersion: true,
  entries: true,
};

const ENTRY_FIELDS: Readonly<Record<string, true>> = {
  organizationId: true,
  applicationId: true,
  repositoryUuid: true,
  bareRepositoryPath: true,
  mappingRevision: true,
  mappingDigest: true,
  snapshotSha: true,
  status: true,
};

const SOURCE_FIELDS: Readonly<Record<string, true>> = {
  bareRepositoryPath: true,
  mappingRevision: true,
  mappingDigest: true,
  snapshotSha: true,
};

const MAPPING_REVISION_MAX_BYTES = 128;

function isValidMappingRevision(value: string): boolean {
  return value.length > 0 &&
    new TextEncoder().encode(value).byteLength <= MAPPING_REVISION_MAX_BYTES &&
    !hasAsciiControlCharacter(value);
}

export type JsonRecord = Record<string, unknown>;

type EntryStatus = "active" | "revoked";

type OperatorEntry = Readonly<{
  organizationId: string;
  applicationId: string;
  repositoryUuid: string;
  bareRepositoryPath: string;
  mappingRevision: string;
  mappingDigest: string;
  snapshotSha: string;
  status: EntryStatus;
}>;

type OperatorConfig = ReadonlyMap<string, OperatorEntry>;

export type TrustedRepositoryScope = Readonly<{
  organizationId: string;
  applicationId: string;
  repositoryUuid: string;
}>;

export type TrustedRepositorySource = Readonly<{
  bareRepositoryPath: string;
  mappingRevision: string;
  mappingDigest: string;
  snapshotSha: string;
}>;

export interface TrustedRepositoryResolver {
  resolve(scope: TrustedRepositoryScope): Promise<TrustedRepositorySource>;
}

export function isPlainRecord(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function hasExactFields(
  value: JsonRecord,
  fields: Readonly<Record<string, true>>,
): boolean {
  const keys = Object.keys(value);
  return keys.length === Object.keys(fields).length &&
    keys.every((key) => Object.hasOwn(fields, key));
}

function boundedJsonBytes(value: unknown): number {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  if (typeof serialized !== "string") refuse("DEPENDENCY_UNAVAILABLE");
  const bytes = new TextEncoder().encode(serialized).byteLength;
  if (bytes > MAX_CONFIG_BYTES) refuse("DEPENDENCY_UNAVAILABLE");
  return bytes;
}

function canonicalBareRepositoryPath(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  if (
    new TextEncoder().encode(value).byteLength > MAX_PATH_BYTES ||
    hasAsciiControlCharacter(value) || value.includes("\\") ||
    !value.startsWith("/") || value === "/" || value.endsWith("/") ||
    value.includes("//")
  ) refuse("DEPENDENCY_UNAVAILABLE");
  const parts = value.slice(1).split("/");
  if (
    parts.length === 0 ||
    parts.some((part) => part.length === 0 || part === "." || part === "..")
  ) refuse("DEPENDENCY_UNAVAILABLE");
  const canonical = `/${parts.join("/")}`;
  if (canonical !== value) refuse("DEPENDENCY_UNAVAILABLE");
  return value;
}

function requireUuid(value: unknown): string {
  if (typeof value !== "string" || !isUuid(value)) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  return value.toLowerCase();
}

export function requireGitObjectId(value: unknown): string {
  if (typeof value !== "string" || !GIT_OBJECT_ID.test(value)) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  return value;
}

function requireMappingRevision(value: unknown): string {
  if (typeof value !== "string" || !isValidMappingRevision(value)) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  return value;
}

function requireMappingDigest(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  return value;
}

function mappingMaterial(entry: OperatorEntry): JsonRecord {
  return {
    applicationId: entry.applicationId,
    bareRepositoryPath: entry.bareRepositoryPath,
    mappingRevision: entry.mappingRevision,
    organizationId: entry.organizationId,
    repositoryUuid: entry.repositoryUuid,
    snapshotSha: entry.snapshotSha,
    status: entry.status,
  };
}

function configKey(scope: TrustedRepositoryScope): string {
  return `${scope.organizationId.toLowerCase()}\u001f${scope.applicationId.toLowerCase()}\u001f${scope.repositoryUuid.toLowerCase()}`;
}

function parseOperatorConfig(candidate: unknown): OperatorConfig {
  let decoded = candidate;
  if (typeof candidate === "string") {
    if (new TextEncoder().encode(candidate).byteLength > MAX_CONFIG_BYTES) {
      refuse("DEPENDENCY_UNAVAILABLE");
    }
    try {
      decoded = JSON.parse(candidate);
    } catch {
      refuse("DEPENDENCY_UNAVAILABLE");
    }
  }
  if (!isPlainRecord(decoded) || !hasExactFields(decoded, CONFIG_FIELDS)) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  boundedJsonBytes(decoded);
  if (decoded.schemaVersion !== 1 || !Array.isArray(decoded.entries)) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  if (decoded.entries.length > MAX_CONFIG_ENTRIES) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  const entries = new Map<string, OperatorEntry>();
  for (const candidateEntry of decoded.entries) {
    if (
      !isPlainRecord(candidateEntry) ||
      !hasExactFields(candidateEntry, ENTRY_FIELDS)
    ) {
      refuse("DEPENDENCY_UNAVAILABLE");
    }
    const entry: OperatorEntry = Object.freeze({
      organizationId: requireUuid(candidateEntry.organizationId),
      applicationId: requireUuid(candidateEntry.applicationId),
      repositoryUuid: requireUuid(candidateEntry.repositoryUuid),
      bareRepositoryPath: canonicalBareRepositoryPath(
        candidateEntry.bareRepositoryPath,
      ),
      mappingRevision: requireMappingRevision(candidateEntry.mappingRevision),
      mappingDigest: requireMappingDigest(candidateEntry.mappingDigest),
      snapshotSha: requireGitObjectId(candidateEntry.snapshotSha),
      status: candidateEntry.status === "active" ||
          candidateEntry.status === "revoked"
        ? candidateEntry.status
        : (() => refuse("DEPENDENCY_UNAVAILABLE"))(),
    });
    const key = configKey(entry);
    if (entries.has(key)) refuse("DEPENDENCY_UNAVAILABLE");
    entries.set(key, entry);
  }
  return entries;
}

function readEnvironmentConfig(): unknown {
  const encoded = readEnvironmentSnapshot([TRUSTED_REPOSITORIES_ENV])[
    TRUSTED_REPOSITORIES_ENV
  ];
  if (encoded === undefined) return undefined;
  if (new TextEncoder().encode(encoded).byteLength > MAX_CONFIG_BYTES) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  try {
    return JSON.parse(encoded);
  } catch {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
}

function invalidResolver(): TrustedRepositoryResolver {
  return Object.freeze({
    resolve(): Promise<TrustedRepositorySource> {
      return Promise.reject(
        new StandardError({ code: "DEPENDENCY_UNAVAILABLE" }),
      );
    },
  });
}

export async function validateTrustedRepositorySource(
  value: unknown,
  scope: TrustedRepositoryScope,
): Promise<TrustedRepositorySource> {
  if (!isPlainRecord(value) || !hasExactFields(value, SOURCE_FIELDS)) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  const source = Object.freeze({
    bareRepositoryPath: canonicalBareRepositoryPath(value.bareRepositoryPath),
    mappingRevision: requireMappingRevision(value.mappingRevision),
    mappingDigest: requireMappingDigest(value.mappingDigest),
    snapshotSha: requireGitObjectId(value.snapshotSha),
  });
  let computedDigest: string;
  try {
    computedDigest = await sha256Hex(canonicalJson({
      applicationId: scope.applicationId.toLowerCase(),
      bareRepositoryPath: source.bareRepositoryPath,
      mappingRevision: source.mappingRevision,
      organizationId: scope.organizationId.toLowerCase(),
      repositoryUuid: scope.repositoryUuid.toLowerCase(),
      snapshotSha: source.snapshotSha,
      status: "active",
    }));
  } catch {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  if (computedDigest !== source.mappingDigest) {
    refuse("DEPENDENCY_UNAVAILABLE");
  }
  return source;
}

export function hasOperatorRepositoryEntry(
  scope: TrustedRepositoryScope,
  operatorConfig?: unknown,
): boolean {
  try {
    const config = parseOperatorConfig(
      operatorConfig === undefined ? readEnvironmentConfig() : operatorConfig,
    );
    return config.has(configKey(scope));
  } catch {
    return false;
  }
}

export function createTrustedRepositoryResolver(
  operatorConfig?: unknown,
): TrustedRepositoryResolver {
  let config: OperatorConfig;
  try {
    config = parseOperatorConfig(
      operatorConfig === undefined ? readEnvironmentConfig() : operatorConfig,
    );
  } catch {
    return invalidResolver();
  }
  return Object.freeze({
    async resolve(
      scope: TrustedRepositoryScope,
    ): Promise<TrustedRepositorySource> {
      if (
        !isUuid(scope.organizationId) || !isUuid(scope.applicationId) ||
        !isUuid(scope.repositoryUuid)
      ) refuse("RESOURCE_NOT_FOUND");
      const entry = config.get(configKey(scope));
      if (!entry || entry.status !== "active") {
        refuse("DEPENDENCY_UNAVAILABLE");
      }
      let computedDigest: string;
      try {
        computedDigest = await sha256Hex(canonicalJson(mappingMaterial(entry)));
      } catch {
        refuse("DEPENDENCY_UNAVAILABLE");
      }
      if (computedDigest !== entry.mappingDigest) {
        refuse("DEPENDENCY_UNAVAILABLE");
      }
      return Object.freeze({
        bareRepositoryPath: entry.bareRepositoryPath,
        mappingRevision: entry.mappingRevision,
        mappingDigest: entry.mappingDigest,
        snapshotSha: entry.snapshotSha,
      });
    },
  });
}
