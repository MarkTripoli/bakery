import type { ActionContext } from "@bakery/contracts/action-registry";
import type { JsonValue } from "@bakery/contracts/contracts";
import { requireCommandMetadata, StandardError } from "@bakery/contracts/http";
import { appendAudit, appendDomainEvent } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import { lockConversationScope } from "../conversation/postgres.ts";
import {
  assertPersonActs,
  lockAuthoringDefinition,
  requireDraftDefinition,
  requireWorkflowVisible,
  updateWorkflowDraft,
  validateWorkflowDocument,
  type WorkflowWriteFacts,
  writeFactsOf,
} from "./postgres.ts";
import {
  summarizeWorkflowEdit,
  type WorkflowEditChangeSummary,
} from "./edit-proposal-summary.ts";

export const WorkflowEditProposalStatus = Object.freeze(
  {
    Proposed: "proposed",
    Applied: "applied",
    Rejected: "rejected",
  } as const,
);
export type WorkflowEditProposalStatus =
  typeof WorkflowEditProposalStatus[keyof typeof WorkflowEditProposalStatus];

type EditProposalRow = {
  id: string;
  workflow_id: string;
  draft_id: string;
  base_draft_version: number;
  conversation_id: string | null;
  turn_id: string | null;
  definition: JsonValue;
  digest: string;
  change_summary: WorkflowEditChangeSummary;
  status: WorkflowEditProposalStatus;
  proposed_by: string;
  decided_by: string | null;
  decided_at: Date | string | null;
  applied_draft_version: number | null;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
};

const EDIT_PROPOSAL_COLUMNS =
  `id, workflow_id, draft_id, base_draft_version, conversation_id, turn_id,
   definition, digest, change_summary, status, proposed_by, decided_by,
   decided_at, applied_draft_version, created_at, updated_at, version`;

const LIST_ORDERING = "createdAt:asc,id:asc";

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toEditProposal(row: EditProposalRow) {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    draftId: row.draft_id,
    baseDraftVersion: row.base_draft_version,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    definition: row.definition,
    digest: row.digest,
    changeSummary: row.change_summary,
    status: row.status,
    proposedBy: row.proposed_by,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at === null ? null : iso(row.decided_at),
    appliedDraftVersion: row.applied_draft_version,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    version: row.version,
  };
}

function attribution(facts: WorkflowWriteFacts) {
  return {
    actorKind: facts.actorKind ?? "person",
    accessTokenId: facts.accessTokenId ?? null,
  };
}

export type WorkflowEditProposalInput = Readonly<{
  workflowId: string;
  baseDraftVersion: number;
  definition: JsonValue;
  conversationId: string | null;
  turnId: string | null;
}>;

export async function proposeWorkflowEdit(
  transaction: PgTransactionClient,
  facts: WorkflowWriteFacts,
  input: WorkflowEditProposalInput,
) {
  const { organizationId, principalId } = facts;
  const canonical = requireDraftDefinition(input.definition);
  if (input.conversationId !== null) {
    await lockConversationScope(
      transaction,
      organizationId,
      input.conversationId,
      "share",
      principalId,
    );
  }
  await lockAuthoringDefinition(transaction, organizationId, input.workflowId);
  const draft = (await transaction.query<
    { id: string; version: number; definition: JsonValue }
  >(
    `select id, version, definition from bakery.workflow_drafts
      where organization_id = $1 and workflow_id = $2`,
    [organizationId, input.workflowId],
  )).rows[0];
  if (!draft || draft.version !== input.baseDraftVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const report = await validateWorkflowDocument(transaction, {
    organizationId,
    principalId,
    definition: input.definition,
  });
  const summary = summarizeWorkflowEdit(
    draft.definition,
    input.definition,
    report,
  );
  const row = (await transaction.query<EditProposalRow>(
    `insert into bakery.workflow_edit_proposals (
       organization_id, workflow_id, draft_id, base_draft_version,
       conversation_id, turn_id, definition, digest, change_summary,
       proposed_by
     ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10)
     returning ${EDIT_PROPOSAL_COLUMNS}`,
    [
      organizationId,
      input.workflowId,
      draft.id,
      draft.version,
      input.conversationId,
      input.turnId,
      canonical,
      await sha256Hex(canonical),
      canonicalJson(summary),
      principalId,
    ],
  )).rows[0];
  if (!row) throw new Error("WORKFLOW_EDIT_PROPOSAL_INSERT_FAILED");
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "workflowEditProposals.create",
    resourceType: "workflow_edit_proposal",
    resourceId: row.id,
    requestId: facts.requestId,
    traceId: facts.traceId,
    details: {
      ...attribution(facts),
      workflowId: input.workflowId,
      baseDraftVersion: draft.version,
      digest: row.digest,
    },
  });
  await appendDomainEvent(transaction, {
    organizationId,
    conversationId: row.conversation_id,
    eventType: "workflowEditProposal.proposed",
    aggregateId: row.id,
    aggregateVersion: row.version,
    payload: { resourceId: row.id, resourceVersion: row.version },
    traceId: facts.traceId,
  });
  return toEditProposal(row);
}

export async function createWorkflowEditProposal(
  context: ActionContext,
  rawInput: unknown,
) {
  const { transaction } = requireWorkTransaction(context);
  const workflowId = context.params.id;
  if (!workflowId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const input = rawInput as {
    baseDraftVersion: number;
    definition: JsonValue;
    conversationId?: string;
  };
  return await proposeWorkflowEdit(transaction, writeFactsOf(context), {
    workflowId,
    baseDraftVersion: input.baseDraftVersion,
    definition: input.definition,
    conversationId: input.conversationId ?? null,
    turnId: null,
  });
}

async function readEditProposal(
  transaction: PgTransactionClient,
  organizationId: string,
  proposalId: string,
  lock: boolean,
): Promise<EditProposalRow> {
  const row = (await transaction.query<EditProposalRow>(
    `select ${EDIT_PROPOSAL_COLUMNS} from bakery.workflow_edit_proposals
      where organization_id = $1 and id = $2${lock ? " for update" : ""}`,
    [organizationId, proposalId],
  )).rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return row;
}

export async function getWorkflowEditProposal(context: ActionContext) {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const proposalId = context.params.id;
  if (!proposalId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return toEditProposal(
    await readEditProposal(transaction, organizationId, proposalId, false),
  );
}

export function createWorkflowEditProposalsListHandler(secret: string) {
  return async (context: ActionContext, rawInput: unknown) => {
    const { transaction, organizationId, principalId } = requireWorkTransaction(
      context,
    );
    const workflowId = context.params.id;
    if (!workflowId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    await requireWorkflowVisible(transaction, organizationId, workflowId);
    const input = rawInput as { cursor?: string; limit?: number };
    const binding: CursorBinding = {
      action: "workflowEditProposals.list",
      principalId,
      organizationId,
      ordering: LIST_ORDERING,
      filters: JSON.stringify({ workflowId }),
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, input.cursor, binding);
    const limit = input.limit ?? 25;
    const result = await transaction.query<
      EditProposalRow & { cursor_created_at: string }
    >(
      `select ${EDIT_PROPOSAL_COLUMNS},
              to_char(created_at at time zone 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created_at
         from bakery.workflow_edit_proposals
        where organization_id = $1 and workflow_id = $2
          and ($3::timestamptz is null
            or (created_at, id) > ($3::timestamptz, $4::uuid))
        order by created_at, id
        limit $5`,
      [
        organizationId,
        workflowId,
        position?.createdAt ?? null,
        position?.id ?? null,
        limit + 1,
      ],
    );
    const page = result.rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(toEditProposal),
      nextCursor: result.rows.length > limit && last
        ? await encodeCursor(secret, binding, {
          createdAt: last.cursor_created_at,
          id: last.id,
        })
        : null,
    };
  };
}

export async function decideWorkflowEditProposal(
  context: ActionContext,
  input: unknown,
) {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  assertPersonActs(
    context,
    principalId,
    "workflow_edit_decision_requires_person",
  );
  const { decision } = input as { decision: "approve" | "reject" };
  const proposalId = context.params.id;
  if (!proposalId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const expectedVersion = requireCommandMetadata(context).expectedVersion;
  if (expectedVersion === undefined) {
    throw new StandardError({ code: "PRECONDITION_REQUIRED" });
  }
  const observed = await readEditProposal(
    transaction,
    organizationId,
    proposalId,
    false,
  );
  await lockAuthoringDefinition(
    transaction,
    organizationId,
    observed.workflow_id,
  );
  const row = await readEditProposal(
    transaction,
    organizationId,
    proposalId,
    true,
  );
  if (row.status !== WorkflowEditProposalStatus.Proposed) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "workflow_edit_proposal_decided" },
    });
  }
  if (row.version !== expectedVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const facts = writeFactsOf(context);
  const applied = decision === "approve"
    ? await updateWorkflowDraft(
      transaction,
      facts,
      {
        workflowId: row.workflow_id,
        versionId: row.draft_id,
        expectedVersion: row.base_draft_version,
      },
      { definition: row.definition },
      {
        definitionProposalId: null,
        editProposalId: row.id,
      },
    )
    : null;
  const decided = (await transaction.query<EditProposalRow>(
    `update bakery.workflow_edit_proposals
        set status = $3, decided_by = $4, decided_at = now(),
            applied_draft_version = $5, updated_at = now(),
            version = version + 1
      where organization_id = $1 and id = $2
      returning ${EDIT_PROPOSAL_COLUMNS}`,
    [
      organizationId,
      proposalId,
      applied
        ? WorkflowEditProposalStatus.Applied
        : WorkflowEditProposalStatus.Rejected,
      principalId,
      applied?.version ?? null,
    ],
  )).rows[0];
  if (!decided) throw new Error("WORKFLOW_EDIT_PROPOSAL_DECIDE_FAILED");
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "workflowEditProposalDecisions.create",
    resourceType: "workflow_edit_proposal",
    resourceId: proposalId,
    requestId: context.requestId,
    traceId: context.traceId,
    details: {
      ...attribution(facts),
      decision,
      workflowId: decided.workflow_id,
      draftId: decided.draft_id,
      appliedDraftVersion: decided.applied_draft_version,
    },
  });
  await appendDomainEvent(transaction, {
    organizationId,
    conversationId: decided.conversation_id,
    eventType: "workflowEditProposal.decided",
    aggregateId: proposalId,
    aggregateVersion: decided.version,
    payload: { resourceId: proposalId, resourceVersion: decided.version },
    traceId: context.traceId,
  });
  return toEditProposal(decided);
}
