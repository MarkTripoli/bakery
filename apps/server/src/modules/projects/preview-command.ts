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
  effectivePreviewCommand,
  type PreviewCommandDefault,
  type PreviewCommandSource,
  validatePreviewCommand,
} from "./preview-command-rules.ts";
import { recordAudit } from "./postgres.ts";

type RepositoryPreviewCommand = z.output<
  typeof contractSchemas.RepositoryPreviewCommand
>;
type RepositoryPreviewCommandPut = z.output<
  typeof contractSchemas.RepositoryPreviewCommandPut
>;
type Queryable = Pick<PgTransactionClient, "query">;

type CommandRow = {
  version: number;
  command: string | null;
  port: number | null;
  default_command: string | null;
  default_source: string | null;
  default_readable: boolean;
  default_observed_at: string | null;
  updated_at: string | null;
  updated_by_name: string | null;
};

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const UNSAVED_VERSION = 1;

export type StoredPreviewCommand = {
  readonly version: number;
  readonly command: string | null;
  readonly port: number | null;
  readonly defaultCommand: string | null;
  readonly defaultSource: PreviewCommandSource | null;
  readonly defaultReadable: boolean;
  readonly defaultObservedAt: string | null;
  readonly updatedAt: string | null;
  readonly updatedByName: string | null;
};

function sourceOf(value: string | null): PreviewCommandSource | null {
  return value === "package.json" || value === "deno.json" ? value : null;
}

export async function readPreviewCommandState(
  transaction: Queryable,
  organizationId: string,
  repositoryId: string,
  options: { readonly lock?: boolean } = {},
): Promise<StoredPreviewCommand> {
  const result = await transaction.query<CommandRow>(
    `select c.version, c.command, c.port, c.default_command, c.default_source,
       c.default_readable,
       to_char(c.default_observed_at at time zone 'UTC', ${ISO}) as default_observed_at,
       to_char(c.updated_at at time zone 'UTC', ${ISO}) as updated_at,
       p.display_name as updated_by_name
       from bakery.repository_preview_commands c
       left join bakery.principals p on p.id = c.updated_by
      where c.organization_id = $1 and c.repository_id = $2${
      options.lock ? " for update of c" : ""
    }`,
    [organizationId, repositoryId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return {
      version: UNSAVED_VERSION,
      command: null,
      port: null,
      defaultCommand: null,
      defaultSource: null,
      defaultReadable: false,
      defaultObservedAt: null,
      updatedAt: null,
      updatedByName: null,
    };
  }
  return {
    version: row.version,
    command: row.command,
    port: row.port,
    defaultCommand: row.default_command,
    defaultSource: sourceOf(row.default_source),
    defaultReadable: row.default_readable,
    defaultObservedAt: row.default_observed_at,
    updatedAt: row.updated_at,
    updatedByName: row.updated_by_name,
  };
}

export type PreviewStartCommand = {
  readonly command: string;
  readonly port: number | null;
};

export async function readPreviewCommandForStart(
  transaction: Queryable,
  organizationId: string,
  repositoryId: string,
): Promise<PreviewStartCommand | null> {
  const stored = await readPreviewCommandState(
    transaction,
    organizationId,
    repositoryId,
  );
  const effective = effectivePreviewCommand(stored);
  return effective.command === null
    ? null
    : { command: effective.command, port: stored.port };
}

export async function recordPreviewCommandDefault(
  transaction: Queryable,
  organizationId: string,
  repositoryId: string,
  detected: PreviewCommandDefault,
): Promise<void> {
  await transaction.query(
    `insert into bakery.repository_preview_commands (organization_id,
       repository_id, default_command, default_source, default_readable,
       default_observed_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (organization_id, repository_id) do update
       set default_command = excluded.default_command,
           default_source = excluded.default_source,
           default_readable = excluded.default_readable,
           default_observed_at = excluded.default_observed_at`,
    [
      organizationId,
      repositoryId,
      detected.command,
      detected.source,
      detected.readable,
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
  stored: StoredPreviewCommand,
): RepositoryPreviewCommand {
  const effective = effectivePreviewCommand(stored);
  return {
    repositoryId,
    version: stored.version,
    command: effective.command,
    commandSource: effective.source,
    defaultCommand: stored.defaultCommand,
    defaultSource: stored.defaultSource,
    defaultReadable: stored.defaultReadable,
    defaultObservedAt: stored.defaultObservedAt,
    port: stored.port,
    updatedAt: stored.updatedAt,
    updatedByName: stored.updatedByName,
  };
}

export async function getRepositoryPreviewCommand(
  context: ActionContext,
): Promise<RepositoryPreviewCommand> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const repositoryId = requireRepositoryId(context);
  await readRepositoryArchived(transaction, organizationId, repositoryId);
  return projection(
    repositoryId,
    await readPreviewCommandState(transaction, organizationId, repositoryId),
  );
}

export async function putRepositoryPreviewCommand(
  context: ActionContext,
  input: RepositoryPreviewCommandPut,
): Promise<RepositoryPreviewCommand> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const repositoryId = requireRepositoryId(context);
  const verdict = validatePreviewCommand(input.command);
  if (!verdict.ok) throw unprocessable(["command"], verdict.reason);
  const expectedVersion = requireCommandMetadata(context).expectedVersion;
  if (expectedVersion === undefined) {
    throw new StandardError({ code: "PRECONDITION_REQUIRED" });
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
  const stored = await readPreviewCommandState(
    transaction,
    organizationId,
    repositoryId,
    { lock: true },
  );
  if (expectedVersion !== stored.version) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const version = stored.version + 1;
  const written = await transaction.query(
    `insert into bakery.repository_preview_commands (organization_id,
       repository_id, version, command, port, updated_at, updated_by)
     values ($1, $2, $3, $4, $5, now(), $6)
     on conflict (organization_id, repository_id) do update
       set version = excluded.version, command = excluded.command,
           port = excluded.port, updated_at = excluded.updated_at,
           updated_by = excluded.updated_by
       where bakery.repository_preview_commands.version = $7
     returning version`,
    [
      organizationId,
      repositoryId,
      version,
      verdict.command,
      input.port,
      principalId,
      stored.version,
    ],
  );
  if (written.rows.length !== 1) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  await recordAudit(transaction, {
    organizationId,
    principalId,
    operation: ProjectsImplementedAction.RepositoryPreviewCommandPut,
    resourceType: "repository_preview_command",
    resourceId: repositoryId,
    requestId: context.requestId,
    traceId: context.traceId,
    details: {
      version,
      commandLength: verdict.command?.length ?? 0,
      port: input.port ?? 0,
    },
  });
  return projection(
    repositoryId,
    await readPreviewCommandState(transaction, organizationId, repositoryId),
  );
}
