import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import {
  gitLauncherArgs,
  SERVER_GIT_LAUNCHER,
} from "../../platform/server-exec.ts";
import { readAppCredentials } from "../integrations/callbacks.ts";
import { GitHubReadFailure } from "../integrations/github-transport.ts";
import type {
  InstallationTokenBroker,
  TokenTarget,
} from "../integrations/token-broker.ts";
import type { TrustedRepositorySource } from "../knowledge/import.ts";

export const CONNECTED_MAPPING_PREFIX = "github:";
const GITHUB_GIT_ORIGIN = "https://github.com";
const FETCH_DEADLINE_MS = 60_000;
const READ_PERMISSIONS = { metadata: "read", contents: "read" } as const;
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

export type ConnectedRepositoryTokenSource = (
  transaction: PgTransactionClient,
  repository: ConnectedRepositoryRow,
  signal: AbortSignal,
) => Promise<string>;

export type ConnectedRepositoryDependencies = {
  readToken: ConnectedRepositoryTokenSource | null;
  gitOrigin?: string;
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
    source: "github_connection",
  }));
}

export function connectedMappingRevision(providerRepoId: string): string {
  return `${CONNECTED_MAPPING_PREFIX}${providerRepoId}`;
}

async function loadConnectedRepository(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<ConnectedRepositoryRow> {
  const row = (await transaction.query<ConnectedRepositoryRow>(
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
  if (!row) sourceUnreadable();
  return row;
}

export function brokerTokenSource(
  broker: InstallationTokenBroker,
): ConnectedRepositoryTokenSource {
  return (transaction, row, signal) =>
    mintReadToken(transaction, broker, row, signal);
}

async function mintReadToken(
  transaction: PgTransactionClient,
  broker: InstallationTokenBroker,
  row: ConnectedRepositoryRow,
  signal: AbortSignal,
): Promise<string> {
  const credentials = await readAppCredentials(transaction);
  if (
    credentials === null || credentials.registrationId !== row.registrationId
  ) sourceUnreadable();
  const target: TokenTarget = {
    connectionId: row.connectionId,
    generation: broker.generation(row.connectionId),
    status: row.connectionStatus,
    installationStatus: row.installationStatus,
    appId: credentials.appId,
    privateKey: credentials.privateKey,
    installationId: Number(row.installationExternalId),
    repositoryIds: [Number(row.providerRepoId)],
    permissions: { ...READ_PERMISSIONS },
  };
  let minted: Awaited<ReturnType<InstallationTokenBroker["token"]>>;
  try {
    minted = await broker.token(target, signal);
  } catch (error) {
    if (error instanceof GitHubReadFailure) {
      if (error.kind === "rate_limited" || error.kind === "timeout") {
        throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
      }
      sourceUnreadable();
    }
    if (
      error instanceof StandardError &&
      error.code === "STATE_CONFLICT"
    ) sourceUnreadable();
    throw error;
  }
  if (minted.kind !== "minted") sourceUnreadable();
  return minted.token;
}

async function runLauncher(
  directory: string,
  args: string[],
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const child = new Deno.Command(SERVER_GIT_LAUNCHER, {
    args: gitLauncherArgs(directory, args),
    cwd: directory,
    clearEnv: true,
    env: {},
    stdin: "null",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const kill = () => {
    try {
      child.kill("SIGKILL");
    } catch {
      return;
    }
  };
  const timer = setTimeout(kill, FETCH_DEADLINE_MS);
  signal.addEventListener("abort", kill, { once: true });
  try {
    const output = await child.output();
    if (!output.success) sourceUnreadable();
    return new TextDecoder().decode(output.stdout).trim();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", kill);
  }
}

function basicAuthorization(token: string): string {
  return btoa(`x-access-token:${token}`);
}

export async function fetchConnectedRepositorySnapshot(
  transaction: PgTransactionClient,
  dependencies: ConnectedRepositoryDependencies,
  scope: {
    organizationId: string;
    applicationId: string;
    repositoryId: string;
  },
  signal: AbortSignal,
): Promise<ConnectedRepositorySnapshot> {
  const row = await loadConnectedRepository(
    transaction,
    scope.organizationId,
    scope.repositoryId,
  );
  if (dependencies.readToken === null) sourceUnreadable();
  const token = await dependencies.readToken(transaction, row, signal);
  const origin = dependencies.gitOrigin ?? GITHUB_GIT_ORIGIN;
  const url = `${origin}/${encodeURIComponent(row.owner)}/${
    encodeURIComponent(row.name)
  }.git`;
  const directory = await Deno.makeTempDir({
    prefix: "bakery-repository-check-",
  });
  const cleanup = () => Deno.remove(directory, { recursive: true });
  try {
    await runLauncher(directory, ["init", "--bare"], signal);
    const configPath = `${directory}/config`;
    const config = await Deno.readTextFile(configPath);
    await Deno.writeTextFile(
      configPath,
      `${config}[http]\n\textraHeader = Authorization: Basic ${
        basicAuthorization(token)
      }\n`,
    );
    try {
      await runLauncher(directory, [
        ...FETCH_CONFIG,
        "fetch",
        "--no-tags",
        "--depth=1",
        "--",
        url,
        `refs/heads/${row.defaultBranch}`,
      ], signal);
    } finally {
      await Deno.writeTextFile(configPath, config);
    }
    const snapshotSha = await runLauncher(
      directory,
      ["rev-parse", "--verify", "FETCH_HEAD^{commit}"],
      signal,
    );
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(snapshotSha)) {
      sourceUnreadable();
    }
    const mappingRevision = connectedMappingRevision(row.providerRepoId);
    return {
      bareRepositoryPath: await Deno.realPath(directory),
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
