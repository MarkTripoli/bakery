import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import type { contractSchemas } from "@bakery/contracts/contracts";
import {
  requireCommandMetadata,
  StandardError,
  unprocessable,
} from "@bakery/contracts/http";
import { ProjectsImplementedAction } from "@bakery/contracts/implemented-actions";
import type { PgTransactionClient } from "../../platform/database.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  assembleCheckHosts,
  type CheckHostDefaults,
  type CheckHostState,
  type DefaultCheckHost,
  effectiveCheckHosts,
  planCheckHostWrite,
  validateCheckHosts,
} from "./check-host-rules.ts";
import { recordAudit } from "./postgres.ts";

type RepositoryCheckHosts = z.output<
  typeof contractSchemas.RepositoryCheckHosts
>;
type RepositoryCheckHostsPut = z.output<
  typeof contractSchemas.RepositoryCheckHostsPut
>;
type Queryable = Pick<PgTransactionClient, "query">;

type ListRow = {
  version: number;
  defaults: unknown;
  defaults_readable: boolean;
  updated_at: string | null;
};

type HostRow = {
  host: string;
  source: string;
  found_in: string | null;
  removed: boolean;
  added_by_name: string | null;
  added_at: string | null;
};

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

type StoredCheckHosts = CheckHostState & {
  readonly version: number;
  readonly updatedAt: string | null;
};

function storedDefaults(value: unknown): DefaultCheckHost[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    entry !== null && typeof entry === "object" &&
      typeof (entry as DefaultCheckHost).host === "string" &&
      typeof (entry as DefaultCheckHost).foundIn === "string"
      ? [{
        host: (entry as DefaultCheckHost).host,
        foundIn: (entry as DefaultCheckHost).foundIn,
      }]
      : []
  );
}

export async function readCheckHostState(
  transaction: Queryable,
  organizationId: string,
  repositoryId: string,
  options: { readonly lock?: boolean } = {},
): Promise<StoredCheckHosts> {
  const list = await transaction.query<ListRow>(
    `select version, defaults, defaults_readable,
       to_char(updated_at at time zone 'UTC', ${ISO}) as updated_at
       from bakery.repository_check_host_lists
      where organization_id = $1 and repository_id = $2${
      options.lock ? " for update" : ""
    }`,
    [organizationId, repositoryId],
  );
  const row = list.rows[0];
  if (row === undefined) {
    return {
      version: 0,
      updatedAt: null,
      defaults: [],
      defaultsReadable: false,
      saved: false,
      rows: [],
    };
  }
  const hosts = row.version === 0
    ? { rows: [] as HostRow[] }
    : await transaction
      .query<HostRow>(
        `select h.host, h.source, h.found_in, h.removed,
         p.display_name as added_by_name,
         to_char(h.added_at at time zone 'UTC', ${ISO}) as added_at
         from bakery.repository_check_hosts h
         left join bakery.principals p on p.id = h.added_by
        where h.organization_id = $1 and h.repository_id = $2`,
        [organizationId, repositoryId],
      );
  return {
    version: row.version,
    updatedAt: row.updated_at,
    defaults: storedDefaults(row.defaults),
    defaultsReadable: row.defaults_readable,
    saved: row.version > 0,
    rows: hosts.rows.map((host) => ({
      host: host.host,
      source: host.source === "added" ? "added" : "default",
      foundIn: host.found_in,
      removed: host.removed,
      addedByName: host.added_by_name,
      addedAt: host.added_at,
    })),
  };
}

export async function readRepositoryCheckHostsForJob(
  transaction: Queryable,
  organizationId: string,
  repositoryId: string,
): Promise<string[]> {
  return effectiveCheckHosts(
    await readCheckHostState(transaction, organizationId, repositoryId),
  );
}

export async function recordCheckHostDefaults(
  transaction: Queryable,
  organizationId: string,
  repositoryId: string,
  defaults: CheckHostDefaults,
): Promise<void> {
  await transaction.query(
    `insert into bakery.repository_check_host_lists (organization_id,
       repository_id, defaults, defaults_readable, defaults_observed_at)
     values ($1, $2, $3::jsonb, $4, now())
     on conflict (organization_id, repository_id) do update
       set defaults = excluded.defaults,
           defaults_readable = excluded.defaults_readable,
           defaults_observed_at = excluded.defaults_observed_at`,
    [
      organizationId,
      repositoryId,
      JSON.stringify(defaults.hosts),
      defaults.readable,
    ],
  );
}

function requireRepositoryId(context: ActionContext): string {
  const id = context.params.id;
  if (!id) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return id;
}

async function readRepositoryArchived(
  transaction: Queryable,
  organizationId: string,
  repositoryId: string,
  options: { readonly lock?: boolean } = {},
): Promise<boolean> {
  const result = await transaction.query<{ archived: boolean }>(
    `select archived_at is not null as archived from bakery.repositories
      where organization_id = $1 and id = $2${
      options.lock ? " for update" : ""
    }`,
    [organizationId, repositoryId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return row.archived;
}

function projection(
  repositoryId: string,
  stored: StoredCheckHosts,
): RepositoryCheckHosts {
  const model = assembleCheckHosts(stored);
  return {
    repositoryId,
    version: stored.version,
    hosts: model.hosts.map((host) => ({ ...host })),
    removedDefaults: [...model.removedDefaults],
    defaultsReadable: model.defaultsReadable,
    updatedAt: stored.updatedAt,
  };
}

export async function getRepositoryCheckHosts(
  context: ActionContext,
): Promise<RepositoryCheckHosts> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const repositoryId = requireRepositoryId(context);
  await readRepositoryArchived(transaction, organizationId, repositoryId);
  return projection(
    repositoryId,
    await readCheckHostState(transaction, organizationId, repositoryId),
  );
}

export async function putRepositoryCheckHosts(
  context: ActionContext,
  input: RepositoryCheckHostsPut,
): Promise<RepositoryCheckHosts> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const repositoryId = requireRepositoryId(context);
  const verdict = validateCheckHosts(input.hosts);
  if (!verdict.ok) {
    throw unprocessable(["hosts", String(verdict.index)], verdict.reason);
  }
  const archived = await readRepositoryArchived(
    transaction,
    organizationId,
    repositoryId,
    { lock: true },
  );
  if (archived) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_archived" },
    });
  }
  const expectedVersion = requireCommandMetadata(context).expectedVersion;
  const stored = await readCheckHostState(
    transaction,
    organizationId,
    repositoryId,
    { lock: true },
  );
  if (stored.version === 0) {
    if (expectedVersion !== undefined && expectedVersion !== 0) {
      throw new StandardError({ code: "PRECONDITION_FAILED" });
    }
  } else {
    if (expectedVersion === undefined) {
      throw new StandardError({ code: "PRECONDITION_REQUIRED" });
    }
    if (expectedVersion !== stored.version) {
      throw new StandardError({ code: "PRECONDITION_FAILED" });
    }
  }
  const version = stored.version + 1;
  const written = await transaction.query(
    `insert into bakery.repository_check_host_lists (organization_id,
       repository_id, version, updated_at, updated_by)
     values ($1, $2, $3, now(), $4)
     on conflict (organization_id, repository_id) do update
       set version = excluded.version, updated_at = excluded.updated_at,
           updated_by = excluded.updated_by
       where bakery.repository_check_host_lists.version = $5
     returning version`,
    [organizationId, repositoryId, version, principalId, stored.version],
  );
  if (written.rows.length !== 1) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const writes = planCheckHostWrite(stored, verdict.hosts);
  await transaction.query(
    `delete from bakery.repository_check_hosts
      where organization_id = $1 and repository_id = $2
        and not (host = any($3::text[]))`,
    [organizationId, repositoryId, writes.map((write) => write.host)],
  );
  for (const write of writes) {
    await transaction.query(
      `insert into bakery.repository_check_hosts (organization_id,
         repository_id, host, source, found_in, removed, added_by, added_at)
       values ($1, $2, $3, $4, $5, $6,
         case when $4 = 'added' then $7::uuid end,
         case when $4 = 'added' then now() end)
       on conflict (organization_id, repository_id, host) do update
         set source = excluded.source, found_in = excluded.found_in,
             removed = excluded.removed,
             added_by = case when $8::boolean
               then bakery.repository_check_hosts.added_by
               else excluded.added_by end,
             added_at = case when $8::boolean
               then bakery.repository_check_hosts.added_at
               else excluded.added_at end`,
      [
        organizationId,
        repositoryId,
        write.host,
        write.source,
        write.foundIn,
        write.removed,
        principalId,
        write.keepAddedBy,
      ],
    );
  }
  const next = await readCheckHostState(
    transaction,
    organizationId,
    repositoryId,
  );
  const model = assembleCheckHosts(next);
  await recordAudit(transaction, {
    organizationId,
    principalId,
    operation: ProjectsImplementedAction.RepositoryCheckHostsPut,
    resourceType: "repository_check_hosts",
    resourceId: repositoryId,
    requestId: context.requestId,
    traceId: context.traceId,
    details: {
      version,
      hostCount: model.hosts.length,
      removedDefaultCount: model.removedDefaults.length,
    },
  });
  return projection(repositoryId, next);
}
