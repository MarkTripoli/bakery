import { readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import {
  BASE_BUNDLE,
  BASE_BUNDLE_BYTES,
  BASE_BUNDLE_FILE,
  fixedLauncherCommand,
  gitLauncherArgs,
  makeRepositoryCheckDirectory,
  SERVER_GIT_LAUNCHER,
} from "../../platform/server-exec.ts";
import type { TrustedRepositorySource } from "../knowledge/trusted-repositories.ts";
import { approveAddress } from "../catalog/source-adapters.ts";
import { nodeResolver } from "../../platform/telemetry-destinations/address-policy.ts";

export const CONNECTED_MAPPING_PREFIX = "connection:";
const FETCH_DEADLINE_MS = 60_000;
export const BASE_BUNDLE_DEADLINE_MS = 150_000;
export const BASE_BUNDLE_STEPS_RESERVE_MS = 40_000;
export const BASE_FETCH_DEADLINE_MS = BASE_BUNDLE_DEADLINE_MS -
  BASE_BUNDLE_STEPS_RESERVE_MS;
const FETCH_CONFIG = [
  "-c",
  "credential.helper=",
  "-c",
  "core.askPass=",
  "-c",
  "http.followRedirects=false",
  "-c",
  "protocol.version=2",
];

export type ConnectedTokenMint = (signal: AbortSignal) => Promise<string>;

export type ConnectedRepositoryTokenSource = (
  transaction: PgTransactionClient,
  repository: ConnectedRepositoryRow,
) => Promise<ConnectedTokenMint>;

export type ConnectedBranch = {
  name: string;
  committedAt: string | null;
  headSha: string | null;
};

export type ConnectedBranchLister = (
  repository: { token: string; owner: string; name: string },
  search: { query: string; limit: number },
  signal: AbortSignal,
) => Promise<ConnectedBranch[]>;

export type ConnectedMergeBaseReader = (
  repository: { token: string; owner: string; name: string },
  commits: { base: string; head: string },
  signal: AbortSignal,
) => Promise<string | null>;

export type ConnectedRepositoryDependencies = {
  prepareToken: ConnectedRepositoryTokenSource | null;
  gitOrigin: string;
  makeCheckDirectory?: () => Promise<string>;
  listBranches?: ConnectedBranchLister;
  readMergeBase?: ConnectedMergeBaseReader;
  baseFetchDeadlineMs?: number;
};

export type ConnectedRepositorySnapshot = TrustedRepositorySource & {
  cleanup(): Promise<void>;
};

export type ConnectedRepositoryRow = {
  owner: string;
  name: string;
  defaultBranch: string;
  providerRepoId: string;
  connectionId: string;
  connectionStatus: string;
  installationStatus: string;
  installationExternalId: string;
  registrationId: string;
};

function dependencyUnavailable(): never {
  throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
}

function sourceUnreadable(): never {
  throw new StandardError({
    code: "STATE_CONFLICT",
    params: { reason: "source_unreadable" },
  });
}

export async function connectedMappingDigest(
  scope: {
    organizationId: string;
    applicationId: string;
    repositoryId: string;
  },
  mappingRevision: string,
  snapshotSha: string,
): Promise<string> {
  return await sha256Hex(canonicalJson({
    applicationId: scope.applicationId.toLowerCase(),
    mappingRevision,
    organizationId: scope.organizationId.toLowerCase(),
    repositoryUuid: scope.repositoryId.toLowerCase(),
    snapshotSha,
    source: "provider_connection",
  }));
}

export function connectedMappingRevision(providerRepoId: string): string {
  return `${CONNECTED_MAPPING_PREFIX}${providerRepoId}`;
}

export async function findConnectedRepository(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<ConnectedRepositoryRow | undefined> {
  return (await transaction.query<ConnectedRepositoryRow>(
    `select r.owner, r.name, r.default_branch as "defaultBranch",
            r.provider_repo_id as "providerRepoId",
            c.id as "connectionId", c.status as "connectionStatus",
            i.status as "installationStatus",
            i.external_authorization_id as "installationExternalId",
            i.registration_id as "registrationId"
       from bakery.repositories r
       join bakery.integration_connections c
         on c.organization_id = r.organization_id
        and c.id = r.integration_connection_id
        and c.archived_at is null
       join bakery.integration_installations i on i.id = c.installation_id
      where r.organization_id = $1 and r.id = $2`,
    [organizationId, repositoryId],
  )).rows[0];
}

export async function loadConnectedRepository(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<ConnectedRepositoryRow> {
  const row = await findConnectedRepository(
    transaction,
    organizationId,
    repositoryId,
  );
  if (!row) sourceUnreadable();
  return row;
}

export type ConnectedSourceStage =
  | "configuration"
  | "address"
  | "init"
  | "fetch"
  | "verify"
  | "bundle";

export const LAUNCHER_STDERR_TAIL_CHARACTERS = 2048;

export type ConnectedSourceFailureRecord = {
  component: "projects";
  event: "connected_source_stage_failed";
  stage: ConnectedSourceStage;
  exitCode: number | null;
  stderrTail: string;
};

function tokenForms(token: string | undefined): string[] {
  if (token === undefined || token === "") return [];
  return [token, btoa(`x-access-token:${token}`)];
}

export function connectedSourceFailureRecord(
  stage: ConnectedSourceStage,
  exitCode: number | null,
  stderr: Uint8Array,
  token?: string,
): ConnectedSourceFailureRecord {
  const redacted = tokenForms(token).reduce(
    (text, secret) => text.split(secret).join("[redacted]"),
    new TextDecoder().decode(stderr),
  );
  return {
    component: "projects",
    event: "connected_source_stage_failed",
    stage,
    exitCode,
    stderrTail: redacted.slice(-LAUNCHER_STDERR_TAIL_CHARACTERS),
  };
}

export function reportStageFailure(record: ConnectedSourceFailureRecord): void {
  console.warn(JSON.stringify(record));
}

async function runLauncher(
  directory: string,
  stage: ConnectedSourceStage,
  args: string[],
  signal: AbortSignal,
  readToken?: string,
  deadlineMs = FETCH_DEADLINE_MS,
): Promise<string> {
  signal.throwIfAborted();
  const child = fixedLauncherCommand(SERVER_GIT_LAUNCHER, {
    args: gitLauncherArgs(directory, args),
    cwd: directory,
    clearEnv: true,
    env: {},
    stdin: readToken === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  if (readToken !== undefined) {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(`${readToken}\n`));
    await writer.close();
  }
  let stopped = false;
  const kill = () => {
    stopped = true;
    child.kill("SIGTERM");
  };
  const timer = setTimeout(kill, deadlineMs);
  signal.addEventListener("abort", kill, { once: true });
  try {
    const output = await child.output();
    if (stopped) {
      reportStageFailure(
        connectedSourceFailureRecord(
          stage,
          output.code,
          new TextEncoder().encode(
            signal.aborted
              ? "stopped: the request deadline passed"
              : `stopped: git ran past its ${deadlineMs} ms deadline`,
          ),
        ),
      );
      dependencyUnavailable();
    }
    if (!output.success) {
      reportStageFailure(
        connectedSourceFailureRecord(
          stage,
          output.code,
          output.stderr,
          readToken,
        ),
      );
      sourceUnreadable();
    }
    return new TextDecoder().decode(output.stdout).trim();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", kill);
  }
}

export const SNAPSHOT_PACK_BYTES = 268_435_456;

export async function packReachedSizeCap(directory: string): Promise<boolean> {
  try {
    for (
      const entry of await readdir(`${directory}/objects/pack`, {
        withFileTypes: true,
      })
    ) {
      if (!entry.isFile() || !entry.name.startsWith("tmp_pack_")) continue;
      const { size } = await stat(
        `${directory}/objects/pack/${entry.name}`,
      );
      if (size >= SNAPSHOT_PACK_BYTES) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function sourceTooLarge(): never {
  throw new StandardError({
    code: "STATE_CONFLICT",
    params: { reason: "source_too_large" },
  });
}

export type ConnectedSource = {
  row: ConnectedRepositoryRow;
  token: string;
};

export type PreparedConnectedSource = {
  row: ConnectedRepositoryRow;
  mint: ConnectedTokenMint;
};

export async function prepareConnectedSource(
  transaction: PgTransactionClient,
  dependencies: ConnectedRepositoryDependencies,
  scope: { organizationId: string; repositoryId: string },
): Promise<PreparedConnectedSource> {
  const row = await loadConnectedRepository(
    transaction,
    scope.organizationId,
    scope.repositoryId,
  );
  if (dependencies.prepareToken === null) sourceUnreadable();
  return { row, mint: await dependencies.prepareToken(transaction, row) };
}

export async function openConnectedSource(
  prepared: PreparedConnectedSource,
  signal: AbortSignal,
): Promise<ConnectedSource> {
  return { row: prepared.row, token: await prepared.mint(signal) };
}

export async function fetchConnectedRepositorySnapshot(
  prepared: PreparedConnectedSource,
  dependencies: ConnectedRepositoryDependencies,
  scope: {
    organizationId: string;
    applicationId: string;
    repositoryId: string;
  },
  signal: AbortSignal,
  branch?: string,
): Promise<ConnectedRepositorySnapshot> {
  return await fetchConnectedSnapshot(
    await openConnectedSource(prepared, signal),
    dependencies,
    scope,
    signal,
    branch,
  );
}

function connectedUrl(origin: string, row: ConnectedRepositoryRow): string {
  return `${origin}/${encodeURIComponent(row.owner)}/${
    encodeURIComponent(row.name)
  }.git`;
}

export async function fetchConnectedBaseBundle(
  source: ConnectedSource,
  dependencies: ConnectedRepositoryDependencies,
  baseSha: string,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!/^[0-9a-f]{40}$/.test(baseSha)) sourceUnreadable();
  const { row, token } = source;
  const url = connectedUrl(dependencies.gitOrigin, row);
  const approved = await approveAddress(
    { resolveHost: nodeResolver, publicAddressesOnly: false },
    url,
  ).catch(() => {
    reportStageFailure(
      connectedSourceFailureRecord("address", null, new Uint8Array()),
    );
    return sourceUnreadable();
  });
  const directory = await (dependencies.makeCheckDirectory ??
    makeRepositoryCheckDirectory)();
  try {
    await runLauncher(directory, "init", ["init", "--bare"], signal);
    await runLauncher(
      directory,
      "fetch",
      [
        ...FETCH_CONFIG,
        "-c",
        `http.curloptResolve=${approved.curlResolve}`,
        "fetch",
        "--no-tags",
        "--depth=1",
        "--",
        url,
        baseSha,
      ],
      signal,
      token,
      dependencies.baseFetchDeadlineMs ?? BASE_FETCH_DEADLINE_MS,
    ).catch(async (error) => {
      if (await packReachedSizeCap(directory)) sourceTooLarge();
      throw error;
    });
    const fetched = await runLauncher(
      directory,
      "verify",
      ["rev-parse", "--verify", "FETCH_HEAD^{commit}"],
      signal,
    );
    if (fetched !== baseSha) {
      reportStageFailure(
        connectedSourceFailureRecord(
          "verify",
          0,
          new TextEncoder().encode("fetched commit is not the pinned base"),
        ),
      );
      sourceUnreadable();
    }
    await runLauncher(
      directory,
      "bundle",
      [...BASE_BUNDLE],
      signal,
    ).catch(async (error) => {
      const written = await stat(`${directory}/${BASE_BUNDLE_FILE}`).catch(
        () => null,
      );
      if (written !== null && written.size >= BASE_BUNDLE_BYTES) {
        sourceTooLarge();
      }
      throw error;
    });
    const bundlePath = `${directory}/${BASE_BUNDLE_FILE}`;
    if ((await stat(bundlePath)).size > BASE_BUNDLE_BYTES) sourceTooLarge();
    const read = await readFile(bundlePath);
    const bytes = new Uint8Array(read.byteLength);
    bytes.set(read);
    return bytes;
  } finally {
    await rm(directory, { recursive: true });
  }
}

export async function fetchConnectedSnapshot(
  source: ConnectedSource,
  dependencies: ConnectedRepositoryDependencies,
  scope: {
    organizationId: string;
    applicationId: string;
    repositoryId: string;
  },
  signal: AbortSignal,
  branch?: string,
): Promise<ConnectedRepositorySnapshot> {
  const { row, token } = source;
  const url = connectedUrl(dependencies.gitOrigin, row);
  const approved = await approveAddress(
    { resolveHost: nodeResolver, publicAddressesOnly: false },
    url,
  ).catch(() => {
    reportStageFailure(
      connectedSourceFailureRecord("address", null, new Uint8Array()),
    );
    return sourceUnreadable();
  });
  const directory = await (dependencies.makeCheckDirectory ??
    makeRepositoryCheckDirectory)();
  const cleanup = () => rm(directory, { recursive: true });
  try {
    await runLauncher(directory, "init", ["init", "--bare"], signal);
    await runLauncher(
      directory,
      "fetch",
      [
        ...FETCH_CONFIG,
        "-c",
        `http.curloptResolve=${approved.curlResolve}`,
        "fetch",
        "--no-tags",
        "--depth=1",
        "--",
        url,
        `refs/heads/${branch ?? row.defaultBranch}`,
      ],
      signal,
      token,
    ).catch(async (error) => {
      if (await packReachedSizeCap(directory)) sourceTooLarge();
      if (
        branch !== undefined && error instanceof StandardError &&
        error.params?.reason === "source_unreadable"
      ) {
        throw new StandardError({
          code: "STATE_CONFLICT",
          params: { reason: "branch_not_found" },
        });
      }
      throw error;
    });
    const snapshotSha = await runLauncher(
      directory,
      "verify",
      ["rev-parse", "--verify", "FETCH_HEAD^{commit}"],
      signal,
    );
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(snapshotSha)) {
      sourceUnreadable();
    }
    const mappingRevision = connectedMappingRevision(row.providerRepoId);
    return {
      bareRepositoryPath: await realpath(directory),
      mappingRevision,
      mappingDigest: await connectedMappingDigest(
        scope,
        mappingRevision,
        snapshotSha,
      ),
      snapshotSha,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
