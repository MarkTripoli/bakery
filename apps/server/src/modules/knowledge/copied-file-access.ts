import type { ActionContext } from "@bakery/contracts/action-registry";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  isOrganizationAdmin,
  openToPerson,
  placedEntries,
} from "./folder-access-store.ts";

export type CopyReader = Readonly<{
  context: Pick<ActionContext, "agentSession">;
  organizationId: string;
  principalId: string;
}>;

type Query = Pick<PgTransactionClient, "query">;

function isFileCopySql(artifact: string): string {
  return `${artifact}.artifact_type = 'attachment' and exists (
    select 1 from bakery.artifact_versions copied
     where copied.organization_id = ${artifact}.organization_id
       and copied.artifact_id = ${artifact}.id
       and copied.metadata ? 'targetVersionId')`;
}

const COPY_SOURCES = `with recursive source(copy_id, file_id) as (
  select artifact.id, target.file_id
    from bakery.artifacts artifact
    join bakery.task_targets target
      on target.organization_id = artifact.organization_id
     and target.task_id = artifact.task_id
   where artifact.organization_id = $1::uuid
     and artifact.id = any($2::uuid[]) and ${isFileCopySql("artifact")}
  union
  select source.copy_id, target.file_id
    from source
    join bakery.storage_entries entry
      on entry.organization_id = $1::uuid and entry.id = source.file_id
    join bakery.artifacts artifact
      on artifact.organization_id = entry.organization_id
     and artifact.id = entry.artifact_id
    join bakery.task_targets target
      on target.organization_id = artifact.organization_id
     and target.task_id = artifact.task_id
   where ${isFileCopySql("artifact")}
) select copy_id, file_id from source`;

export async function withheldCopyArtifactIds(
  tx: Query,
  reader: CopyReader,
  artifactIds: readonly string[],
): Promise<Set<string>> {
  const { context, organizationId, principalId } = reader;
  if (context.agentSession !== undefined || artifactIds.length === 0) {
    return new Set();
  }
  const sources = (await tx.query<{ copy_id: string; file_id: string }>(
    COPY_SOURCES,
    [organizationId, artifactIds],
  )).rows;
  if (sources.length === 0) return new Set();
  const isAdmin = await isOrganizationAdmin(tx, organizationId, principalId);
  const placed = new Map(
    (await placedEntries(
      tx,
      organizationId,
      principalId,
      sources.map((source) => source.file_id),
    )).map((row) => [row.id, row]),
  );
  const opens = (fileId: string): boolean => {
    const row = placed.get(fileId);
    return row ? openToPerson(row, principalId, isAdmin) : isAdmin;
  };
  return new Set(
    sources.filter((source) => !opens(source.file_id)).map((source) =>
      source.copy_id
    ),
  );
}

async function withheldAmong(
  tx: Query,
  reader: CopyReader,
  ids: readonly string[],
  artifactOfSql: string,
): Promise<Set<string>> {
  if (reader.context.agentSession !== undefined || ids.length === 0) {
    return new Set();
  }
  const named = (await tx.query<{ id: string; artifact_id: string }>(
    artifactOfSql,
    [reader.organizationId, ids],
  )).rows;
  const withheld = await withheldCopyArtifactIds(
    tx,
    reader,
    named.map((row) => row.artifact_id),
  );
  return new Set(
    named.filter((row) => withheld.has(row.artifact_id)).map((row) => row.id),
  );
}

export function withheldCopyEntryIds(
  tx: Query,
  reader: CopyReader,
  entryIds: readonly string[],
): Promise<Set<string>> {
  return withheldAmong(
    tx,
    reader,
    entryIds,
    `select id, artifact_id from bakery.storage_entries
      where organization_id = $1 and id = any($2::uuid[])
        and artifact_id is not null`,
  );
}

export function withheldCopyVersionIds(
  tx: Query,
  reader: CopyReader,
  versionIds: readonly string[],
): Promise<Set<string>> {
  return withheldAmong(
    tx,
    reader,
    versionIds,
    `select id, artifact_id from bakery.artifact_versions
      where organization_id = $1 and id = any($2::uuid[])`,
  );
}

const ROUTE_ARTIFACT: ReadonlyArray<readonly [string, string]> = [
  [
    "/v1/artifacts/:id",
    `select id as artifact_id from bakery.artifacts
      where organization_id = $1 and id = $2`,
  ],
  [
    "/v1/artifact-versions/:id",
    `select artifact_id from bakery.artifact_versions
      where organization_id = $1 and id = $2`,
  ],
  [
    "/v1/artifact-comments/:id",
    `select version.artifact_id
       from bakery.artifact_comments comment
       join bakery.artifact_versions version
         on version.organization_id = comment.organization_id
        and version.id = comment.artifact_version_id
      where comment.organization_id = $1 and comment.id = $2`,
  ],
  [
    "/v1/drafts/:id",
    `select artifact_id from bakery.artifact_drafts
      where organization_id = $1 and id = $2`,
  ],
  [
    "/v1/draft-references/:id",
    `select draft.artifact_id
       from bakery.artifact_draft_references reference
       join bakery.artifact_drafts draft
         on draft.organization_id = reference.organization_id
        and draft.id = reference.draft_id
      where reference.organization_id = $1 and reference.id = $2`,
  ],
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function refuseRouteToWithheldCopy(
  tx: Query,
  reader: CopyReader,
  path: string,
  routeId: string | undefined,
): Promise<void> {
  const route = ROUTE_ARTIFACT.find(([prefix]) =>
    path === prefix || path.startsWith(`${prefix}/`)
  );
  if (!route || routeId === undefined || !UUID.test(routeId)) return;
  const named = (await tx.query<{ artifact_id: string }>(route[1], [
    reader.organizationId,
    routeId,
  ])).rows;
  const withheld = await withheldCopyArtifactIds(
    tx,
    reader,
    named.map((row) => row.artifact_id),
  );
  if (withheld.size) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
}
