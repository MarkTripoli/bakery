import type { JsonValue } from "@bakery/contracts/contracts";
import {
  COORDINATOR_DRAFT_DEFINITIONS_MAX_BYTES,
  type CoordinatorWorkflowDraft,
} from "@bakery/contracts/coordinator-turn";
import type { PgTransactionClient } from "../../platform/database.ts";
import { canonicalJson } from "../../platform/canonical-json.ts";
import { COORDINATOR_ORIGIN_KIND, WorkflowVisibility } from "./postgres.ts";

export type OpenedWorkflowDraft =
  & CoordinatorWorkflowDraft
  & Readonly<{ latestVersionId: string | null }>;

export async function pinTurnWorkflowDrafts(
  transaction: PgTransactionClient,
  facts: Readonly<{
    organizationId: string;
    conversationId: string;
    turnId: string;
  }>,
): Promise<readonly OpenedWorkflowDraft[]> {
  return await pinnedWorkflowDrafts(
    transaction,
    facts.organizationId,
    facts.turnId,
  ) ??
    await openConversationWorkflowDrafts(transaction, {
      ...facts,
      showDefinitions: true,
    });
}

export function maskWorkflowDefinitions(
  drafts: readonly OpenedWorkflowDraft[],
  showDefinitions: boolean,
): readonly OpenedWorkflowDraft[] {
  return showDefinitions
    ? drafts
    : drafts.map((draft) => ({ ...draft, definition: null }));
}

export async function openConversationWorkflowDrafts(
  transaction: PgTransactionClient,
  facts: Readonly<{
    organizationId: string;
    conversationId: string;
    showDefinitions: boolean;
  }>,
): Promise<readonly OpenedWorkflowDraft[]> {
  const found = await transaction.query<{
    workflow_id: string;
    name: string;
    latest_version_id: string | null;
    draft_version: number | null;
    definition: Record<string, JsonValue> | null;
  }>(
    `select target.id as workflow_id, target.name,
            (select version.id
               from bakery.workflow_versions as version
              where version.organization_id = target.organization_id
                and version.workflow_id = target.id
              order by version.revision desc
              limit 1) as latest_version_id,
            draft.version as draft_version,
            coalesce(draft.definition,
              (select published.normalized_spec
                 from bakery.workflow_versions as published
                where published.organization_id = target.organization_id
                  and published.workflow_id = target.id
                  and published.status = 'published'
                order by published.revision desc
                limit 1)) as definition
       from bakery.workflow_definitions as target
       left join bakery.workflow_drafts as draft
         on draft.organization_id = target.organization_id
        and draft.workflow_id = target.id
      where target.organization_id = $1 and target.origin_conversation_id = $2
        and target.origin_kind = $3 and target.visibility = $4
      order by coalesce(draft.updated_at, target.updated_at) desc, target.id`,
    [
      facts.organizationId,
      facts.conversationId,
      COORDINATOR_ORIGIN_KIND,
      WorkflowVisibility.Unlisted,
    ],
  );
  let room = COORDINATOR_DRAFT_DEFINITIONS_MAX_BYTES;
  return found.rows.map((row) => {
    const bytes = row.definition === null
      ? 0
      : new TextEncoder().encode(canonicalJson(row.definition)).byteLength;
    const shown = facts.showDefinitions && bytes <= room;
    if (shown) room -= bytes;
    return {
      workflowId: row.workflow_id,
      name: row.name,
      latestVersionId: row.latest_version_id,
      draftVersion: row.draft_version,
      definition: shown ? row.definition : null,
    };
  });
}

export async function readOpenedWorkflowDrafts(
  transaction: PgTransactionClient,
  organizationId: string,
  turnId: string,
): Promise<readonly OpenedWorkflowDraft[]> {
  return await pinnedWorkflowDrafts(transaction, organizationId, turnId) ?? [];
}

async function pinnedWorkflowDrafts(
  transaction: PgTransactionClient,
  organizationId: string,
  turnId: string,
): Promise<readonly OpenedWorkflowDraft[] | null> {
  const found = await transaction.query<
    { opened_workflow_drafts: OpenedWorkflowDraft[] | null }
  >(
    `select opened_workflow_drafts from bakery.conversation_turns
      where organization_id = $1 and id = $2`,
    [organizationId, turnId],
  );
  return found.rows[0]?.opened_workflow_drafts ?? null;
}
