import type { ActionContext } from "@bakery/contracts/action-registry";
import type { JsonValue } from "@bakery/contracts/contracts";
import { requireCommandMetadata, StandardError } from "@bakery/contracts/http";
import { appendAudit } from "@bakery/persistence";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  requireWorkflowVisible,
  toWorkflowVersion,
  updateWorkflowDraft,
  writeFactsOf,
} from "./postgres.ts";

type DraftRevisionRow = {
  id: string;
  workflow_id: string;
  draft_id: string;
  draft_version: number;
  source_yaml: string;
  definition: JsonValue;
  digest: string;
  starts: JsonValue;
  written_by: string;
  replaced_by: string;
  replaced_at: Date | string;
};

const DRAFT_REVISION_COLUMNS =
  `id, workflow_id, draft_id, draft_version, source_yaml, definition, digest,
   starts, written_by, replaced_by, replaced_at`;

const LIST_ORDERING = "revision:desc,id:desc";

function toDraftRevision(row: DraftRevisionRow) {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    draftId: row.draft_id,
    draftVersion: row.draft_version,
    sourceYaml: row.source_yaml,
    definition: row.definition,
    digest: row.digest,
    starts: row.starts,
    writtenBy: row.written_by,
    replacedBy: row.replaced_by,
    replacedAt:
      (row.replaced_at instanceof Date
        ? row.replaced_at
        : new Date(row.replaced_at)).toISOString(),
  };
}

export function createWorkflowDraftRevisionsListHandler(secret: string) {
  return async (context: ActionContext, rawInput: unknown) => {
    const { transaction, organizationId, principalId } = requireWorkTransaction(
      context,
    );
    const workflowId = context.params.id;
    if (!workflowId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    await requireWorkflowVisible(transaction, organizationId, workflowId);
    const input = rawInput as { cursor?: string; limit?: number };
    const binding: CursorBinding = {
      action: "workflowDraftRevisions.list",
      principalId,
      organizationId,
      ordering: LIST_ORDERING,
      filters: JSON.stringify({ workflowId }),
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, input.cursor, binding);
    const limit = input.limit ?? 25;
    const result = await transaction.query<DraftRevisionRow>(
      `select ${DRAFT_REVISION_COLUMNS}
         from bakery.workflow_draft_revisions
        where organization_id = $1 and workflow_id = $2
          and ($3::integer is null
            or (draft_version, id) < ($3::integer, $4::uuid))
        order by draft_version desc, id desc
        limit $5`,
      [
        organizationId,
        workflowId,
        position?.position ?? null,
        position?.id ?? null,
        limit + 1,
      ],
    );
    const page = result.rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(toDraftRevision),
      nextCursor: result.rows.length > limit && last
        ? await encodeCursor(secret, binding, {
          position: last.draft_version,
          iteration: 0,
          id: last.id,
        })
        : null,
    };
  };
}

export async function undoWorkflowDraft(context: ActionContext) {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const workflowId = context.params.id;
  const versionId = context.params.versionId;
  if (!workflowId || !versionId) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const expectedVersion = requireCommandMetadata(context).expectedVersion;
  if (expectedVersion === undefined) {
    throw new StandardError({ code: "PRECONDITION_REQUIRED" });
  }
  await requireWorkflowVisible(transaction, organizationId, workflowId);
  const previous = (await transaction.query<DraftRevisionRow>(
    `select ${DRAFT_REVISION_COLUMNS}
       from bakery.workflow_draft_revisions
      where organization_id = $1 and workflow_id = $2 and draft_id = $3
        and draft_version = $4`,
    [organizationId, workflowId, versionId, expectedVersion - 1],
  )).rows[0];
  const facts = writeFactsOf(context);
  if (!previous) {
    const current = await transaction.query<{ version: number }>(
      `select version from bakery.workflow_drafts
        where organization_id = $1 and workflow_id = $2 and id = $3`,
      [organizationId, workflowId, versionId],
    );
    const draft = current.rows[0];
    if (!draft) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    if (draft.version !== expectedVersion) {
      throw new StandardError({ code: "PRECONDITION_FAILED" });
    }
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "draft_nothing_to_undo" },
    });
  }
  const restored = await updateWorkflowDraft(
    transaction,
    facts,
    { workflowId, versionId, expectedVersion },
    {
      definition: previous.definition,
      sourceYaml: previous.source_yaml,
      starts: previous.starts,
    },
  );
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "workflowDraftUndos.create",
    resourceType: "workflow_version",
    resourceId: versionId,
    requestId: context.requestId,
    traceId: context.traceId,
    details: {
      actorKind: facts.actorKind ?? "person",
      accessTokenId: facts.accessTokenId ?? null,
      workflowId,
      revisionId: previous.id,
      restoredDraftVersion: previous.draft_version,
      replacedDraftVersion: expectedVersion,
      draftVersion: restored.version,
    },
  });
  return toWorkflowVersion(restored);
}
