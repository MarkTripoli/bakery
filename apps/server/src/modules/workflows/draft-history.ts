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
  origin_definition_proposal_id: string | null;
  origin_edit_proposal_id: string | null;
  origin_conversation_id: string | null;
};

const DRAFT_REVISION_COLUMNS =
  `r.id, r.workflow_id, r.draft_id, r.draft_version, r.source_yaml,
   r.definition, r.digest, r.starts, r.written_by, r.replaced_by,
   r.replaced_at, r.origin_definition_proposal_id, r.origin_edit_proposal_id,
   coalesce(dp.conversation_id, ep.conversation_id) as origin_conversation_id`;

const DRAFT_REVISION_SOURCE = `bakery.workflow_draft_revisions r
  left join bakery.workflow_definition_proposals dp
    on dp.organization_id = r.organization_id
   and dp.id = r.origin_definition_proposal_id
  left join bakery.workflow_edit_proposals ep
    on ep.organization_id = r.organization_id
   and ep.id = r.origin_edit_proposal_id`;

function originOf(row: DraftRevisionRow) {
  if (row.origin_definition_proposal_id !== null) {
    return {
      originKind: "definition_proposal",
      originProposalId: row.origin_definition_proposal_id,
    };
  }
  if (row.origin_edit_proposal_id !== null) {
    return {
      originKind: "edit_proposal",
      originProposalId: row.origin_edit_proposal_id,
    };
  }
  return { originKind: "person", originProposalId: null };
}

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
    ...originOf(row),
    originConversationId: row.origin_conversation_id,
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
         from ${DRAFT_REVISION_SOURCE}
        where r.organization_id = $1 and r.workflow_id = $2
          and ($3::integer is null
            or (r.draft_version, r.id) < ($3::integer, $4::uuid))
        order by r.draft_version desc, r.id desc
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
       from ${DRAFT_REVISION_SOURCE}
      where r.organization_id = $1 and r.workflow_id = $2 and r.draft_id = $3
        and r.draft_version = $4`,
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
