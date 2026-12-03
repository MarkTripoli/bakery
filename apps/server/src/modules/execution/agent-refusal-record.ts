import { appendAudit, type PgTransactionClient } from "@bakery/persistence";
import { z } from "zod";
import { attemptOrigin } from "../auth/application/agent-power-grants.ts";
import {
  AGENT_REFUSAL_OPERATION,
  AgentActionRefused,
  AgentAttempt,
} from "../work/agent-refusal.ts";
import { SpawnRefusal } from "../work/agent-spawn.ts";
import { SteerRefusal } from "../work/agent-steer.ts";
import { SessionToolError } from "./session-tools.ts";
import { planDeclaresStep } from "./step-notes.ts";

const ATTEMPT_OF_TOOL: Readonly<Record<string, AgentAttempt>> = {
  "tasks.create": AgentAttempt.StartTask,
  "runs.create": AgentAttempt.StartTask,
  "sessions.steer": AgentAttempt.Steer,
  "runSteps.note": AgentAttempt.Steer,
};

const TOOLS_ONLY_A_GRANT_OFFERS: ReadonlySet<string> = new Set([
  "runs.create",
  "sessions.steer",
  "runSteps.note",
]);

const NoteTarget = z.object({
  id: z.uuid().describe("The run the agent named."),
  stepKey: z.string().min(1).describe("The step key the agent named."),
}).describe("The step a refused note named.");

const SessionTarget = z.object({
  id: z.uuid().describe("The session the agent named."),
})
  .describe("The session a refused steer named.");

type Refused = Readonly<{
  attempted: AgentAttempt;
  reason: string;
  limit: number | null;
}>;

export function agentRefusalOf(tool: string, error: unknown): Refused | null {
  if (!Object.hasOwn(ATTEMPT_OF_TOOL, tool)) return null;
  const attempted = ATTEMPT_OF_TOOL[tool];
  if (error instanceof AgentActionRefused) {
    return { attempted, reason: error.reason, limit: error.limit };
  }
  if (
    error instanceof SessionToolError &&
    error.code === "SESSION_TOOL_DENIED" &&
    TOOLS_ONLY_A_GRANT_OFFERS.has(tool)
  ) {
    return {
      attempted,
      reason: attempted === AgentAttempt.Steer
        ? SteerRefusal.RequiresGrant
        : SpawnRefusal.RequiresGrant,
      limit: null,
    };
  }
  return null;
}

type StepTarget = Readonly<{ targetRunId: string; stepKey: string }>;

async function namedStep(
  transaction: PgTransactionClient,
  organizationId: string,
  tool: string,
  args: unknown,
): Promise<StepTarget | null> {
  if (tool === "runSteps.note") {
    const note = NoteTarget.safeParse(args);
    return note.success
      ? { targetRunId: note.data.id, stepKey: note.data.stepKey }
      : null;
  }
  const session = SessionTarget.safeParse(args);
  if (!session.success) return null;
  const found = await transaction.query<StepTarget>(
    `select step.run_id as "targetRunId", step.step_key as "stepKey"
       from bakery.agent_sessions as session
       join bakery.run_steps as step
         on step.organization_id = session.organization_id
        and step.id = session.run_step_id
      where session.organization_id = $1 and session.id = $2`,
    [organizationId, session.data.id],
  );
  return found.rows[0] ?? null;
}

async function stepInOwnTree(
  transaction: PgTransactionClient,
  organizationId: string,
  ownRunId: string,
  target: StepTarget,
): Promise<boolean> {
  const run = await transaction.query<{ snapshot: unknown; started: boolean }>(
    `with recursive up as (
       select id, spawned_by_run_id from bakery.workflow_runs
        where organization_id = $1 and id = $2
       union all
       select parent.id, parent.spawned_by_run_id
         from up
         join bakery.workflow_runs as parent
           on parent.organization_id = $1 and parent.id = up.spawned_by_run_id
     )
     select target.snapshot,
            exists (
              select 1 from bakery.run_steps as step
               where step.organization_id = $1 and step.run_id = target.id
                 and step.step_key = $4
            ) as started
       from bakery.workflow_runs as target
      where target.organization_id = $1 and target.id = $2
        and exists (select 1 from up where up.id = $3)`,
    [organizationId, target.targetRunId, ownRunId, target.stepKey],
  );
  const row = run.rows[0];
  return row !== undefined &&
    (row.started || planDeclaresStep(row.snapshot, target.stepKey));
}

export async function recordAgentRefusal(
  transaction: PgTransactionClient,
  call: Readonly<{
    organizationId: string;
    principalId: string;
    attemptId: string;
    tool: string;
    arguments: unknown;
    error: unknown;
    requestId: string;
    traceId: string;
  }>,
): Promise<void> {
  const refused = agentRefusalOf(call.tool, call.error);
  if (refused === null) return;
  const origin = await attemptOrigin(
    transaction,
    call.organizationId,
    call.attemptId,
  );
  if (origin === null) return;
  const named = refused.attempted === AgentAttempt.Steer
    ? await namedStep(
      transaction,
      call.organizationId,
      call.tool,
      call.arguments,
    )
    : null;
  const target = named !== null &&
      await stepInOwnTree(
        transaction,
        call.organizationId,
        origin.runId,
        named,
      )
    ? named
    : null;
  const operation = AGENT_REFUSAL_OPERATION[refused.attempted];
  const what = {
    actorKind: "agent",
    reason: refused.reason,
    ...(refused.limit === null ? {} : { limit: refused.limit }),
    ...(target ?? {}),
  };
  const recorded = await transaction.query(
    `select 1 from bakery.audit_events
      where organization_id = $1 and resource_type = 'workflow_run'
        and resource_id = $2 and operation = $3
        and details - 'sessionId' - 'onBehalfOf' = $4::jsonb
      limit 1`,
    [call.organizationId, origin.runId, operation, JSON.stringify(what)],
  );
  if (recorded.rows.length > 0) return;
  await appendAudit(transaction, {
    organizationId: call.organizationId,
    principalId: call.principalId,
    operation,
    agentSessionId: origin.agentSessionId,
    resourceType: "workflow_run",
    resourceId: origin.runId,
    outcome: "denied",
    requestId: call.requestId,
    traceId: call.traceId,
    details: {
      ...what,
      onBehalfOf: call.principalId,
      ...(origin.agentSessionId === null
        ? {}
        : { sessionId: origin.agentSessionId }),
    },
  });
}
