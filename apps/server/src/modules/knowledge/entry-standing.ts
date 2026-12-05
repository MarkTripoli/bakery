import type { ActionContext } from "@bakery/contracts/action-registry";
import type { PgTransactionClient } from "@bakery/persistence";
import { agentReadableFileIds } from "./agent-file-guard.ts";
import { withheldDerivedEntryIds } from "./derived-file-access.ts";
import { openToPerson, placedEntries } from "./folder-access-store.ts";
import { hiddenEntryIds, reviewerIsolationOf } from "./reviewer-isolation.ts";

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

export async function readEntryStandings(
  transaction: PgTransactionClient,
  reader: EntryReader,
  entryIds: readonly string[],
): Promise<ReadonlyMap<string, EntryStanding>> {
  const { context, organizationId, principalId, isAdmin } = reader;
  if (entryIds.length === 0) return new Map();
  const rows = await placedEntries(
    transaction,
    organizationId,
    principalId,
    entryIds,
  );
  const open = rows.filter((row) => openToPerson(row, principalId, isAdmin));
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
  const derived = await withheldDerivedEntryIds(
    transaction,
    reader,
    files.map((row) => row.id),
  );
  const visible = new Set(
    open.filter((row) =>
      row.kind !== "file" ||
      (readable.has(row.id) && !withheld.has(row.id) && !derived.has(row.id))
    ).map((row) => row.id),
  );
  return new Map(rows.map((row) => [row.id, {
    visible: visible.has(row.id),
    trashed: row.trashed,
    purged: row.purged,
    currentVersionId: row.current_version_id,
  }]));
}
