import type { PgTransactionClient } from "@bakery/persistence";
import {
  type ArtifactKindDefinition,
  BUILT_IN_ARTIFACT_KINDS,
} from "@bakery/contracts/artifact-kinds";
import { canonicalJson } from "@bakery/contracts/workflow-compiler";
import { artifactKindVersionDigest } from "./postgres.ts";

type LatestVersion = { revision: number; definition: unknown };

async function latestVersion(
  transaction: PgTransactionClient,
  organizationId: string,
  key: string,
): Promise<LatestVersion | undefined> {
  return (await transaction.query<LatestVersion>(
    `select version.revision, version.definition
       from bakery.artifact_kinds kind
       join bakery.artifact_kind_versions version
         on version.organization_id = kind.organization_id
        and version.kind_id = kind.id
      where kind.organization_id = $1 and kind.key = $2
      order by version.revision desc
      limit 1`,
    [organizationId, key],
  )).rows[0];
}

function isCurrent(
  latest: LatestVersion | undefined,
  definition: ArtifactKindDefinition,
): boolean {
  return latest !== undefined &&
    canonicalJson(latest.definition) === canonicalJson(definition);
}

export async function ensureBuiltInArtifactKind(
  transaction: PgTransactionClient,
  organizationId: string,
  key: string,
): Promise<void> {
  const definition = BUILT_IN_ARTIFACT_KINDS.get(key);
  if (definition === undefined) return;
  if (
    isCurrent(await latestVersion(transaction, organizationId, key), definition)
  ) {
    return;
  }
  await transaction.query(
    `select pg_advisory_xact_lock(
       hashtextextended($1::text || ':built-in:' || $2::text, 0))`,
    [organizationId, key],
  );
  const latest = await latestVersion(transaction, organizationId, key);
  if (isCurrent(latest, definition)) return;
  await transaction.query(
    `insert into bakery.artifact_kinds (id, organization_id, key)
     values ($1, $2, $3)
     on conflict (organization_id, key) do nothing`,
    [crypto.randomUUID(), organizationId, key],
  );
  const revision = (latest?.revision ?? 0) + 1;
  await transaction.query(
    `insert into bakery.artifact_kind_versions (
       id, organization_id, kind_id, revision, definition, digest
     )
     select $1, kind.organization_id, kind.id, $2, $3::jsonb, $4
       from bakery.artifact_kinds kind
      where kind.organization_id = $5 and kind.key = $6`,
    [
      crypto.randomUUID(),
      revision,
      JSON.stringify(definition),
      await artifactKindVersionDigest(key, revision, definition),
      organizationId,
      key,
    ],
  );
}
