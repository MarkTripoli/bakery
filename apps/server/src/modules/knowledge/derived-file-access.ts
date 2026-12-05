import type { ActionContext } from "@bakery/contracts/action-registry";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  isOrganizationAdmin,
  openToPerson,
  placedEntries,
} from "./folder-access-store.ts";

export type DerivedReader = Readonly<{
  context: Pick<ActionContext, "agentSession">;
  organizationId: string;
  principalId: string;
}>;

type Query = Pick<PgTransactionClient, "query">;

function carriesTargetFileSql(artifact: string): string {
  return `exists (
    select 1 from bakery.artifact_versions carried
     where carried.organization_id = ${artifact}.organization_id
       and carried.artifact_id = ${artifact}.id
       and (carried.run_step_id is not null
         or carried.agent_session_id is not null
         or ${artifact}.artifact_type = 'attachment'
            and carried.metadata ? 'targetVersionId'))`;
}

const TARGET_SOURCES = `with recursive source(derived_id, file_id) as (
  select artifact.id, target.file_id
    from bakery.artifacts artifact
    join bakery.task_targets target
      on target.organization_id = artifact.organization_id
     and target.task_id = artifact.task_id
   where artifact.organization_id = $1::uuid
     and artifact.id = any($2::uuid[]) and ${carriesTargetFileSql("artifact")}
  union
  select source.derived_id, target.file_id
    from source
    join bakery.storage_entries entry
      on entry.organization_id = $1::uuid and entry.id = source.file_id
    join bakery.artifacts artifact
      on artifact.organization_id = entry.organization_id
     and artifact.id = entry.artifact_id
    join bakery.task_targets target
      on target.organization_id = artifact.organization_id
     and target.task_id = artifact.task_id
   where ${carriesTargetFileSql("artifact")}
) select derived_id, file_id from source`;

export async function withheldDerivedArtifactIds(
  tx: Query,
  reader: DerivedReader,
  artifactIds: readonly string[],
): Promise<Set<string>> {
  const { context, organizationId, principalId } = reader;
  if (context.agentSession !== undefined || artifactIds.length === 0) {
    return new Set();
  }
  const sources = (await tx.query<{ derived_id: string; file_id: string }>(
    TARGET_SOURCES,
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
      source.derived_id
    ),
  );
}

async function openedSourceFiles(
  tx: Query,
  reader: DerivedReader,
  fileIds: readonly string[],
): Promise<Set<string>> {
  const { organizationId, principalId } = reader;
  const isAdmin = await isOrganizationAdmin(tx, organizationId, principalId);
  const placed = new Map(
    (await placedEntries(tx, organizationId, principalId, [...fileIds]))
      .map((row) => [row.id, row]),
  );
  const kept = (fileId: string) => {
    const row = placed.get(fileId);
    return row && !row.purged ? row : undefined;
  };
  const reached = fileIds.filter((fileId) => {
    const row = kept(fileId);
    return row ? openToPerson(row, principalId, isAdmin) : isAdmin;
  });
  const withheld = await withheldDerivedEntryIds(
    tx,
    reader,
    reached.filter((fileId) => kept(fileId) !== undefined),
  );
  return new Set(reached.filter((fileId) => !withheld.has(fileId)));
}

export async function opensSourceFile(
  tx: Query,
  reader: DerivedReader,
  fileId: string,
): Promise<boolean> {
  return (await openedSourceFiles(tx, reader, [fileId])).has(fileId);
}

export async function tasksWithClosedTargets(
  tx: Query,
  reader: DerivedReader,
  taskIds: readonly string[],
): Promise<Set<string>> {
  if (reader.context.agentSession !== undefined || taskIds.length === 0) {
    return new Set();
  }
  const targets = (await tx.query<{ task_id: string; file_id: string }>(
    `select task_id, file_id from bakery.task_targets
      where organization_id = $1 and task_id = any($2::uuid[])`,
    [reader.organizationId, [...new Set(taskIds)]],
  )).rows;
  if (targets.length === 0) return new Set();
  const opened = await openedSourceFiles(
    tx,
    reader,
    [...new Set(targets.map((target) => target.file_id))],
  );
  return new Set(
    targets.filter((target) => !opened.has(target.file_id)).map((target) =>
      target.task_id
    ),
  );
}

export async function opensTaskTarget(
  tx: Query,
  reader: DerivedReader,
  taskId: string,
): Promise<boolean> {
  return !(await tasksWithClosedTargets(tx, reader, [taskId])).has(taskId);
}

async function withheldAmong(
  tx: Query,
  reader: DerivedReader,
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
  const withheld = await withheldDerivedArtifactIds(
    tx,
    reader,
    named.map((row) => row.artifact_id),
  );
  return new Set(
    named.filter((row) => withheld.has(row.artifact_id)).map((row) => row.id),
  );
}

export function withheldDerivedEntryIds(
  tx: Query,
  reader: DerivedReader,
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

export function withheldDerivedVersionIds(
  tx: Query,
  reader: DerivedReader,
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

export async function refuseRouteToWithheldDerived(
  tx: Query,
  reader: DerivedReader,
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
  const withheld = await withheldDerivedArtifactIds(
    tx,
    reader,
    named.map((row) => row.artifact_id),
  );
  if (withheld.size) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
}
