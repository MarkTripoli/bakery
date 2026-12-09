import { StandardError } from "@bakery/contracts/http";
import {
  type GitHubReferenceTarget,
  type GitHubReferenceType,
  parseReferenceKey,
  referenceKey,
} from "@bakery/contracts/references";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../../../platform/database.ts";
import { spendRateLimitAttempt } from "../../../auth/adapters/rate-limit-postgres.ts";
import { accessScopeClause } from "../../../auth/application/bindings.ts";
import type {
  LocatedRepository,
  ReferenceDetail,
  ReferenceRead,
  ReferenceReader,
  RepositoryHandle,
  RepositoryScope,
} from "../../../work/reference-reader.ts";
import { readAppCredentials } from "../../callbacks.ts";
import { authorityVerdict, forgetFailedToken } from "../../fact-reads.ts";
import type { GitHubPermissions } from "../../github-app.ts";
import type { GitHubReferenceClient } from "./reference-client.ts";
import { GitHubReadFailure } from "../../github-transport.ts";
import {
  issueDocument,
  pullRequestDocument,
  type ReferenceDocument,
  repositoryDocument,
} from "./reference-documents.ts";
import type { InstallationTokenBroker } from "../../token-broker.ts";

const REFERENCE_PERMISSIONS: Readonly<
  Record<GitHubReferenceType, Readonly<GitHubPermissions>>
> = {
  "github.issue": { metadata: "read", issues: "read" },
  "github.pull_request": {
    metadata: "read",
    issues: "read",
    pull_requests: "read",
  },
  "github.repository": { metadata: "read", contents: "read" },
};

const READS_PER_PERSON = { max: 100, windowMs: 5 * 60_000 };

type ResourceRow = {
  resourceId: string;
  connectionId: string;
  externalId: string;
  displayName: string;
  selected: boolean;
  available: boolean;
  connectionStatus: string;
  installationId: string;
  installationStatus: string;
  installationExternalId: string;
  registrationId: string;
};

const RESOURCE_SQL = `
  select resource.id as "resourceId", resource.connection_id as "connectionId",
         resource.external_id as "externalId",
         resource.display_name as "displayName", resource.selected,
         resource.available, connection.status as "connectionStatus",
         connection.installation_id as "installationId",
         installation.status as "installationStatus",
         installation.external_authorization_id as "installationExternalId",
         installation.registration_id as "registrationId"
    from bakery.integration_resources resource
    join bakery.integration_connections connection
      on connection.organization_id = resource.organization_id
     and connection.id = resource.connection_id
     and connection.provider = 'github' and connection.archived_at is null
    join bakery.integration_installations installation
      on installation.id = connection.installation_id
   where resource.organization_id = $1 and resource.kind = 'repository'
     and resource.archived_at is null`;

function isLive(row: ResourceRow): boolean {
  return authorityVerdict(
    {
      purpose: "fact_refresh",
      installationId: row.installationId,
      resourceId: row.resourceId,
      eventKind: "issues",
    },
    {
      connection: {
        status: row.connectionStatus,
        installationId: row.installationId,
      },
      installation: { status: row.installationStatus },
      resource: { selected: row.selected, available: row.available },
      tracked: true,
    },
  ) === null;
}

async function locate(
  transaction: PgTransactionClient,
  request: {
    organizationId: string;
    principalId: string;
    fullName: string;
    scope: RepositoryScope;
  },
): Promise<LocatedRepository> {
  const { organizationId, principalId, fullName, scope } = request;
  if (scope === "none") {
    return { kind: "no_access", reason: "repository_not_shared" };
  }
  const within = scope === "organization" ? null : accessScopeClause(scope, {
    application: "repository.application_id",
    repository: "repository.id",
  }, 3);
  const found = await transaction.query<ResourceRow>(
    `${RESOURCE_SQL}
     and lower(resource.display_name) = lower($2)${
      within === null ? "" : `
     and exists (
       select 1 from bakery.repositories repository
        where repository.organization_id = resource.organization_id
          and repository.integration_connection_id = resource.connection_id
          and repository.provider_repo_id = resource.external_id
          and repository.archived_at is null and ${within.sql}
     )`
    }
     order by resource.created_at, resource.id`,
    [organizationId, fullName, ...(within?.values ?? [])],
  );
  const row = found.rows.find(isLive);
  if (row !== undefined) {
    return {
      kind: "readable",
      handle: {
        organizationId,
        principalId,
        connectionId: row.connectionId,
        resourceId: row.resourceId,
        externalRepositoryId: row.externalId,
        fullName: row.displayName,
      },
    };
  }
  const connected = await transaction.query(
    `select 1 from bakery.integration_connections
      where organization_id = $1 and provider = 'github'
        and status = 'enabled' and archived_at is null limit 1`,
    [organizationId],
  );
  return {
    kind: "no_access",
    reason: connected.rows.length === 0
      ? "not_connected"
      : "repository_not_shared",
  };
}

export type ReferenceReaderDependencies = Readonly<{
  database: PgDatabase;
  broker: InstallationTokenBroker;
  client: GitHubReferenceClient;
}>;

function failureOf(error: unknown): ReferenceRead {
  if (error instanceof GitHubReadFailure) {
    return { kind: error.kind === "forbidden" ? "no_access" : "unavailable" };
  }
  if (error instanceof StandardError) {
    if (
      error.code === "STATE_CONFLICT" || error.code === "RESOURCE_NOT_FOUND"
    ) return { kind: "no_access" };
    return { kind: "unavailable" };
  }
  console.warn(JSON.stringify({
    event: "references.read_failed",
    error: error instanceof Error ? error.name : "unknown",
  }));
  return { kind: "unavailable" };
}

export function createReferenceReader(
  dependencies: ReferenceReaderDependencies,
): ReferenceReader {
  const { database, broker, client } = dependencies;

  async function mint(
    handle: RepositoryHandle,
    type: GitHubReferenceType,
    signal: AbortSignal,
  ): Promise<string | null> {
    const generation = broker.generation(handle.connectionId);
    const loaded = await withPgTransaction(database, async (transaction) => {
      const row = (await transaction.query<ResourceRow>(
        `${RESOURCE_SQL} and resource.id = $2 and resource.connection_id = $3`,
        [handle.organizationId, handle.resourceId, handle.connectionId],
      )).rows[0];
      if (
        row === undefined || !isLive(row) ||
        row.externalId !== handle.externalRepositoryId
      ) return null;
      return { row, credentials: await readAppCredentials(transaction) };
    });
    if (loaded === null) return null;
    const { row, credentials } = loaded;
    if (
      credentials === null ||
      credentials.registrationId !== row.registrationId
    ) throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
    const minted = await broker.token({
      connectionId: handle.connectionId,
      generation,
      status: row.connectionStatus,
      installationStatus: row.installationStatus,
      appId: credentials.appId,
      privateKey: credentials.privateKey,
      installationId: Number(row.installationExternalId),
      repositoryIds: [Number(row.externalId)],
      permissions: { ...REFERENCE_PERMISSIONS[type] },
    }, signal);
    return minted.kind === "refused" ? null : minted.token;
  }

  async function gone(
    handle: RepositoryHandle,
    token: string,
    signal: AbortSignal,
  ): Promise<ReferenceRead> {
    const repository = await client.repository({
      token,
      fullName: handle.fullName,
    }, signal);
    return {
      kind: String(repository?.id) === handle.externalRepositoryId
        ? "not_found"
        : "unavailable",
    };
  }

  async function readWith(
    handle: RepositoryHandle,
    target: GitHubReferenceTarget,
    detail: ReferenceDetail,
    token: string,
    tokenFor: (type: GitHubReferenceType) => Promise<string | null>,
    signal: AbortSignal,
  ): Promise<ReferenceRead> {
    const parts = parseReferenceKey(target);
    if (parts === null) return { kind: "not_found" };
    const repository = { token, fullName: handle.fullName };
    const withContent = detail === "content";
    const found = (
      type: GitHubReferenceType,
      document: ReferenceDocument,
    ): ReferenceRead => ({
      kind: "read",
      type,
      key: referenceKey(type, handle.fullName, parts.number),
      ...document,
    });
    if (parts.number === null) {
      const document = await repositoryDocument(
        client,
        repository,
        withContent,
        signal,
      );
      return document === null
        ? { kind: "unavailable" }
        : found("github.repository", document);
    }
    const item = { ...repository, number: parts.number };
    if (target.type === "github.issue") {
      const issue = await client.issue(item, signal);
      if (issue === null) return await gone(handle, token, signal);
      if (!issue.pull_request) {
        return found(
          "github.issue",
          await issueDocument(client, item, issue, withContent, signal),
        );
      }
      const pullToken = await tokenFor("github.pull_request");
      if (pullToken === null) return { kind: "no_access" };
      return await readWith(
        handle,
        {
          type: "github.pull_request",
          key: referenceKey(
            "github.pull_request",
            handle.fullName,
            parts.number,
          ),
        },
        detail,
        pullToken,
        tokenFor,
        signal,
      );
    }
    const document = await pullRequestDocument(
      client,
      item,
      withContent,
      signal,
    );
    return document === null
      ? await gone(handle, token, signal)
      : found("github.pull_request", document);
  }

  return {
    locate,
    async read(handle, target, detail, signal) {
      let token: string | null = null;
      const tokenFor = async (type: GitHubReferenceType) =>
        token = await mint(handle, type, signal);
      try {
        const retryAfter = await spendRateLimitAttempt(
          database,
          `bakery:reference-reads:${handle.organizationId}:${handle.principalId}`,
          READS_PER_PERSON,
          Date.now(),
        );
        if (retryAfter !== undefined) return { kind: "unavailable" };
        const first = await tokenFor(target.type);
        if (first === null) return { kind: "no_access" };
        return await readWith(
          handle,
          target,
          detail,
          first,
          tokenFor,
          signal,
        );
      } catch (error) {
        if (token !== null) {
          forgetFailedToken(
            dependencies,
            handle.connectionId,
            token,
            error,
            signal,
          );
        }
        if (signal.aborted) return { kind: "unavailable" };
        return failureOf(error);
      }
    },
  };
}
