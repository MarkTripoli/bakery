import {
  type CaptureRefusal,
  judgeCapture,
  type WorkspaceCapture,
  type WorkspaceDeclaration,
} from "@bakery/contracts/workspace-contract";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  POSTGRES_UNIQUE_VIOLATION,
  postgresErrorCode,
} from "../../platform/postgres-errors.ts";

export type WorkspaceChainKey = Readonly<{
  organizationId: string;
  runId: string;
  workspace: string;
}>;

export type WorkspaceStart =
  & WorkspaceChainKey
  & Readonly<{ kind: "files" | "repository"; revision: string }>;

export type WorkspaceAppend =
  & WorkspaceChainKey
  & Readonly<{
    runStepId: string;
    capture: Pick<WorkspaceCapture, "baseRevision" | "revision">;
    access: WorkspaceDeclaration["access"];
  }>;

export type WorkspaceChainRefusal =
  | CaptureRefusal
  | "WORKSPACE_NOT_STARTED"
  | "WORKSPACE_START_DIFFERS";

export type WorkspaceChainResult =
  | Readonly<{ ok: true; id: string; head: string }>
  | Readonly<{ ok: false; code: WorkspaceChainRefusal }>;

type HeadRow = Readonly<
  { id: string; revision: string; workspace_kind: string }
>;

async function headOf(
  client: PgTransactionClient,
  key: WorkspaceChainKey,
): Promise<HeadRow | undefined> {
  const result = await client.query<HeadRow>(
    `select r.id, r.revision, r.workspace_kind
       from bakery.workspace_revisions r
      where r.organization_id = $1 and r.run_id = $2 and r.workspace_name = $3
        and not exists (
          select 1 from bakery.workspace_revisions next
           where next.organization_id = r.organization_id
             and next.base_id = r.id
        )`,
    [key.organizationId, key.runId, key.workspace],
  );
  return result.rows[0];
}

export async function workspaceHead(
  client: PgTransactionClient,
  key: WorkspaceChainKey,
): Promise<string | null> {
  return (await headOf(client, key))?.revision ?? null;
}

export async function workspaceHeads(
  client: PgTransactionClient,
  run: Pick<WorkspaceChainKey, "organizationId" | "runId">,
): Promise<Record<string, { revision: string }>> {
  const result = await client.query<
    { workspace_name: string; revision: string }
  >(
    `select r.workspace_name, r.revision
       from bakery.workspace_revisions r
      where r.organization_id = $1 and r.run_id = $2
        and not exists (
          select 1 from bakery.workspace_revisions next
           where next.organization_id = r.organization_id
             and next.base_id = r.id
        )`,
    [run.organizationId, run.runId],
  );
  return Object.fromEntries(
    result.rows.map((row) => [row.workspace_name, { revision: row.revision }]),
  );
}

export async function startWorkspaceChain(
  client: PgTransactionClient,
  start: WorkspaceStart,
): Promise<WorkspaceChainResult> {
  const id = crypto.randomUUID();
  const inserted = await client.query<{ id: string }>(
    `insert into bakery.workspace_revisions
       (id, organization_id, run_id, workspace_name, workspace_kind, revision)
     values ($1, $2, $3, $4, $5, $6)
     on conflict do nothing
     returning id`,
    [
      id,
      start.organizationId,
      start.runId,
      start.workspace,
      start.kind,
      start.revision,
    ],
  );
  if (inserted.rows[0]) return { ok: true, id, head: start.revision };
  const root = await client.query<{ revision: string; workspace_kind: string }>(
    `select revision, workspace_kind from bakery.workspace_revisions
      where organization_id = $1 and run_id = $2 and workspace_name = $3
        and base_id is null`,
    [start.organizationId, start.runId, start.workspace],
  );
  const existing = root.rows[0];
  const head = await headOf(client, start);
  if (
    head && existing?.revision === start.revision &&
    existing.workspace_kind === start.kind
  ) {
    return { ok: true, id: head.id, head: head.revision };
  }
  return { ok: false, code: "WORKSPACE_START_DIFFERS" };
}

export async function appendWorkspaceRevision(
  client: PgTransactionClient,
  append: WorkspaceAppend,
): Promise<WorkspaceChainResult> {
  const head = await headOf(client, append);
  if (!head) return { ok: false, code: "WORKSPACE_NOT_STARTED" };
  const judged = judgeCapture(head.revision, append.capture, append.access);
  if (!judged.ok) return judged;
  const id = crypto.randomUUID();
  await client.query("savepoint workspace_append");
  try {
    await client.query(
      `insert into bakery.workspace_revisions
         (id, organization_id, run_id, run_step_id, workspace_name,
          workspace_kind, revision, base_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        append.organizationId,
        append.runId,
        append.runStepId,
        append.workspace,
        head.workspace_kind,
        judged.head,
        head.id,
      ],
    );
  } catch (error) {
    await client.query("rollback to savepoint workspace_append");
    if (postgresErrorCode(error) === POSTGRES_UNIQUE_VIOLATION) {
      return { ok: false, code: "WORKSPACE_BASE_STALE" };
    }
    throw error;
  }
  await client.query("release savepoint workspace_append");
  return { ok: true, id, head: judged.head };
}
