import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import type { contractSchemas } from "@bakery/contracts/contracts";
import {
  requireCommandMetadata,
  StandardError,
  unprocessable,
} from "@bakery/contracts/http";
import { appendAudit } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  answeringAgentId,
  DEFAULT_AGENT_ROLES,
  defaultAgentId,
  judgeDefaultAgent,
  readDefaultAgents,
  type StoredDefaultAgents,
} from "../work/default-agents.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import { resolveAnsweringAgent } from "../conversation/postgres.ts";

async function choice(
  transaction: PgTransactionClient,
  organizationId: string,
  agentId: string | null,
  liveAnswerOnly = false,
) {
  if (agentId === null) return null;
  const verdict = await judgeDefaultAgent(
    transaction,
    organizationId,
    agentId,
    ["model"],
    liveAnswerOnly,
  );
  if (verdict === null) return null;
  return {
    agentId,
    name: verdict.name,
    state: verdict.state,
    model: verdict.model,
  };
}

export async function defaultChoices(
  rows: readonly Readonly<{ id: string }>[],
  transaction: PgTransactionClient,
  organizationId: string,
) {
  const choices = [];
  for (const { id } of rows) {
    const verdict = await judgeDefaultAgent(
      transaction,
      organizationId,
      id,
      ["model"],
      true,
    );
    if (verdict !== null) {
      choices.push({
        agentId: id,
        name: verdict.name,
        state: verdict.state,
        model: verdict.model,
      });
    }
  }
  return choices;
}

async function projection(
  transaction: PgTransactionClient,
  organizationId: string,
) {
  const stored = await readDefaultAgents(transaction, organizationId);
  return {
    writer: await choice(
      transaction,
      organizationId,
      defaultAgentId(stored, "writer"),
    ),
    reviewer: await choice(
      transaction,
      organizationId,
      defaultAgentId(stored, "reviewer"),
    ),
    answering: await choice(
      transaction,
      organizationId,
      answeringAgentId(stored),
      true,
    ),
    answerer: await choice(
      transaction,
      organizationId,
      (await resolveAnsweringAgent(transaction, organizationId))?.agentId ??
        null,
      true,
    ),
    version: stored?.version ?? 0,
  };
}

export async function getAgentDefaults(context: ActionContext) {
  const { transaction, organizationId } = requireWorkTransaction(context);
  return await projection(transaction, organizationId);
}

async function assertNewChoiceUsable(
  transaction: PgTransactionClient,
  organizationId: string,
  field: string,
  agentId: string,
  liveAnswerOnly = false,
): Promise<void> {
  const verdict = await judgeDefaultAgent(
    transaction,
    organizationId,
    agentId,
    ["model"],
    liveAnswerOnly,
  );
  const path = [field];
  if (verdict === null) throw unprocessable(path, "agent_unknown");
  if (verdict.state !== "ready") {
    throw unprocessable(path, `agent_${verdict.state}`);
  }
}

function assertExpectedVersion(
  stored: StoredDefaultAgents | null,
  expectedVersion: number | undefined,
): void {
  if (stored !== null && expectedVersion === undefined) {
    throw new StandardError({ code: "PRECONDITION_REQUIRED" });
  }
  if (expectedVersion !== undefined && expectedVersion !== stored?.version) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
}

export async function putAgentDefaults(
  context: ActionContext,
  input: z.output<typeof contractSchemas.AgentDefaultsPut>,
) {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const stored = await readDefaultAgents(transaction, organizationId, {
    lock: true,
  });
  assertExpectedVersion(
    stored,
    requireCommandMetadata(context).expectedVersion,
  );
  for (const role of DEFAULT_AGENT_ROLES) {
    const agentId = input[`${role}AgentId`];
    if (agentId !== null && agentId !== defaultAgentId(stored, role)) {
      await assertNewChoiceUsable(
        transaction,
        organizationId,
        `${role}AgentId`,
        agentId,
      );
    }
  }
  const answering = input.answeringAgentId === undefined
    ? answeringAgentId(stored)
    : input.answeringAgentId;
  if (answering !== null && answering !== answeringAgentId(stored)) {
    await assertNewChoiceUsable(
      transaction,
      organizationId,
      "answeringAgentId",
      answering,
      true,
    );
  }
  const saved = await transaction.query<{ version: number }>(
    `insert into bakery.organization_agent_defaults as defaults (
       organization_id, writer_agent_id, reviewer_agent_id,
       answering_agent_id, updated_by_principal_id
     ) values ($1, $2, $3, $4, $5)
     on conflict (organization_id) do update
       set writer_agent_id = excluded.writer_agent_id,
           reviewer_agent_id = excluded.reviewer_agent_id,
           answering_agent_id = excluded.answering_agent_id,
           updated_by_principal_id = excluded.updated_by_principal_id,
           updated_at = now(),
           version = defaults.version + 1
       where defaults.version = $6
     returning version`,
    [
      organizationId,
      input.writerAgentId,
      input.reviewerAgentId,
      answering,
      principalId,
      stored?.version ?? 0,
    ],
  );
  if (saved.rows.length === 0) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "agentDefaults.put",
    resourceType: "organization_agent_defaults",
    resourceId: organizationId,
    requestId: context.requestId,
    traceId: context.traceId,
  });
  return await projection(transaction, organizationId);
}
