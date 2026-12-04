import type { ActionContext } from "@bakery/contracts/action-registry";
import type { PgTransactionClient } from "@bakery/persistence";
import { agentReadableFileIds } from "./agent-file-guard.ts";
import { deniedEntriesCte } from "./folder-access-store.ts";
import { hiddenEntryIds, reviewerIsolationOf } from "./reviewer-isolation.ts";
import { isVisibleTo } from "./storage-areas.ts";
import type { StoragePolicy } from "./storage-tree.ts";

export type EntryStanding = Readonly<{
  visible: boolean;
  trashed: boolean;
  purged: boolean;
  currentVersionId: string | null;
}>;

export type EntryReader = Readonly<{
  context: Pick<ActionContext, "agentSession" | "sessionScopes">;
  organizationId: string;
  principalId: string;
  isAdmin: boolean;
}>;

type StandingRow = {
  id: string;
  kind: string;
  policy: StoragePolicy;
  owner_id: string | null;
  system_key: string | null;
  purged: boolean;
  trashed: boolean;
  in_system: boolean;
  denied: boolean;
  current_version_id: string | null;
};

export async function readEntryStandings(
  transaction: PgTransactionClient,
  reader: EntryReader,
  entryIds: readonly string[],
): Promise<ReadonlyMap<string, EntryStanding>> {
  const { context, organizationId, principalId, isAdmin } = reader;
  if (entryIds.length === 0) return new Map();
  const rows = (await transaction.query<StandingRow>(
    `with recursive chain(seed, id, parent_id, trash_parent_id, system_key,
                          trashed_at) as (
       select id, id, parent_id, trash_parent_id, system_key, trashed_at
         from bakery.storage_entries
        where organization_id = $1::uuid and id = any($3::uuid[])
       union all
       select chain.seed, above.id, above.parent_id, above.trash_parent_id,
              above.system_key, above.trashed_at
         from bakery.storage_entries above
         join chain on above.id = chain.parent_id
        where above.organization_id = $1::uuid
     ),
     ${deniedEntriesCte("$1", "$2")},
     standing as (
       select chain.seed,
              coalesce(bool_or(chain.system_key = 'system'), false)
                as in_system,
              bool_or(chain.trashed_at is not null) as trashed,
              bool_or(
                chain.seed in (select id from denied where not granted)
                or coalesce(chain.trash_parent_id in
                     (select id from denied where not granted), false)
              ) as denied
         from chain
        group by chain.seed
     )
     select entry.id, entry.kind, entry.policy, entry.owner_id,
            entry.system_key, entry.purged_at is not null as purged,
            standing.trashed, standing.in_system, standing.denied,
            coalesce(artifact.current_version_id, entry.current_version_id)
              as current_version_id
       from standing
       join bakery.storage_entries entry
         on entry.organization_id = $1::uuid and entry.id = standing.seed
       left join bakery.artifacts artifact
         on artifact.organization_id = entry.organization_id
        and artifact.id = entry.artifact_id`,
    [organizationId, principalId, entryIds],
  )).rows;
  const open = rows.filter((row) =>
    isVisibleTo(
      { policy: row.policy, ownerId: row.owner_id, systemKey: row.system_key },
      principalId,
    ) && (isAdmin || (!row.in_system && !row.denied))
  );
  const files = open.filter((row) => row.kind === "file");
  const readable = await agentReadableFileIds(transaction, context, {
    organizationId,
    principalId,
    targets: files,
  });
  const withheld = await hiddenEntryIds(
    transaction,
    await reviewerIsolationOf(transaction, context, organizationId),
    organizationId,
    files.map((row) => row.id),
  );
  const visible = new Set(
    open.filter((row) =>
      row.kind !== "file" || (readable.has(row.id) && !withheld.has(row.id))
    ).map((row) => row.id),
  );
  return new Map(rows.map((row) => [row.id, {
    visible: visible.has(row.id),
    trashed: row.trashed,
    purged: row.purged,
    currentVersionId: row.current_version_id,
  }]));
}
