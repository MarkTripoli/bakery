import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  WORKFLOW_START_ACTION,
  WORKFLOW_START_DEPTH_LIMIT,
  type WorkflowStartStepInput,
  WorkflowStartStepInputSchema,
} from "@bakery/contracts/workflow-chains";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../platform/database.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import {
  CHILD_RUN_TERMINAL_STATUSES,
  childRunOutputs,
  childRunStopSentence,
} from "../workflow-adapter/child-run-seat.ts";
import {
  planInputsFromSnapshot,
  planRuntimeFromSnapshot,
  PlanStateError,
} from "../workflow-adapter/plan-state.ts";
import { admitChildRun } from "./child-run-admission.ts";
import { principalMayRunWorkflow } from "./workflow-run-access.ts";

export const WORKFLOW_START_PACING = Object.freeze({
  retryMs: 30_000,
  waitLimitMs: 7 * 86_400_000 + 3_600_000,
});

type ChainRun = Readonly<{ runId: string; workflowId: string | null }>;

type StartedChild = Readonly<{
  id: string;
  status: string;
  versionId: string;
  workflowId: string;
  workflowName: string;
  snapshot: unknown;
}>;

type StartTarget = Readonly<{
  name: string;
  versionId: string | null;
  actorId: string | null;
}>;

export type ChainRefusal =
  | Readonly<{ kind: "too_deep" }>
  | Readonly<{ kind: "loop" }>;

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

export function refuseChainStart(
  chain: readonly ChainRun[],
  target: string,
): ChainRefusal | null {
  if (chain.length + 1 > WORKFLOW_START_DEPTH_LIMIT) {
    return { kind: "too_deep" };
  }
  const repeats = chain.some((run) =>
    run.workflowId?.toLowerCase() === target.toLowerCase()
  );
  return repeats ? { kind: "loop" } : null;
}

function startedOutput(
  child: Pick<StartedChild, "id" | "workflowId" | "versionId">,
  status: "started" | "completed",
  outputs: Record<string, unknown>,
): unknown {
  const schema = (contractSchemas as unknown as Record<
    string,
    { parse(value: unknown): unknown } | undefined
  >).WorkflowStartOutput;
  if (schema === undefined) throw new StandardError({ code: "INTERNAL" });
  return schema.parse({
    runId: child.id,
    workflowId: child.workflowId,
    versionId: child.versionId,
    status,
    outputs,
  });
}

async function stepId(
  transaction: PgTransactionClient,
  request: EngineStepRequest,
): Promise<string | null> {
  const found = await transaction.query<{ id: string }>(
    `select id from bakery.run_steps
      where organization_id = $1 and run_id = $2 and step_key = $3
        and iteration = $4`,
    [request.organizationId, request.runId, request.stepKey, request.iteration],
  );
  return found.rows[0]?.id ?? null;
}

export async function runChain(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<ChainRun[]> {
  const found = await transaction.query<ChainRun & { depth: number }>(
    `with recursive chain (id, spawned_by_run_id, workflow_version_id, depth) as (
       select run.id, run.spawned_by_run_id, run.workflow_version_id, 0
         from bakery.workflow_runs run
        where run.organization_id = $1 and run.id = $2
       union all
       select parent.id, parent.spawned_by_run_id, parent.workflow_version_id,
              chain.depth + 1
         from chain
         join bakery.workflow_runs parent
           on parent.organization_id = $1 and parent.id = chain.spawned_by_run_id
        where chain.depth < $3
     )
     select chain.id as "runId", version.workflow_id as "workflowId",
            chain.depth
       from chain
       left join bakery.workflow_versions version
         on version.organization_id = $1
        and version.id = chain.workflow_version_id
      order by chain.depth`,
    [organizationId, runId, WORKFLOW_START_DEPTH_LIMIT + 1],
  );
  return found.rows.map(({ runId, workflowId }) => ({ runId, workflowId }));
}

async function startTarget(
  transaction: PgTransactionClient,
  organizationId: string,
  workflowId: string,
): Promise<StartTarget | null> {
  const found = await transaction.query<StartTarget>(
    `select definition.name,
            published.id as "versionId",
            coalesce(definition.owner_principal_id,
                     definition.active_version_set_by) as "actorId"
       from bakery.workflow_definitions definition
       left join bakery.workflow_versions published
         on published.organization_id = definition.organization_id
        and published.id = definition.active_version_id
        and published.status = 'published'
        and definition.enabled
      where definition.organization_id = $1 and definition.id = $2`,
    [organizationId, workflowId],
  );
  return found.rows[0] ?? null;
}

async function startedChild(
  transaction: PgTransactionClient,
  organizationId: string,
  parentStepId: string,
): Promise<StartedChild | null> {
  const found = await transaction.query<StartedChild>(
    `select child.id, child.status, child.workflow_version_id as "versionId",
            version.workflow_id as "workflowId",
            definition.name as "workflowName", child.snapshot
       from bakery.workflow_runs child
       join bakery.workflow_versions version
         on version.organization_id = child.organization_id
        and version.id = child.workflow_version_id
       join bakery.workflow_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.workflow_id
      where child.organization_id = $1 and child.parent_step_id = $2
      order by child.created_at desc, child.id desc
      limit 1`,
    [organizationId, parentStepId],
  );
  return found.rows[0] ?? null;
}

async function settleStartedChild(
  transaction: PgTransactionClient,
  organizationId: string,
  child: StartedChild,
): Promise<EngineStepResult> {
  if (!CHILD_RUN_TERMINAL_STATUSES.has(child.status)) {
    return { kind: "pending" };
  }
  if (child.status !== "completed") {
    const reason = await transaction.query<{ message: string | null }>(
      `select error ->> 'message' as message
         from bakery.run_steps
        where organization_id = $1 and run_id = $2 and status = 'failed'
        order by finished_at desc nulls last, position desc
        limit 1`,
      [organizationId, child.id],
    );
    return failed(
      "WORKFLOW_START_CHILD_STOPPED",
      childRunStopSentence(
        child.workflowName,
        child.status,
        reason.rows[0]?.message ?? null,
      ),
    );
  }
  const steps = await transaction.query<
    { stepKey: string; status: string; output: unknown }
  >(
    `select step_key as "stepKey", status, output
       from bakery.run_steps
      where organization_id = $1 and run_id = $2
      order by position, iteration`,
    [organizationId, child.id],
  );
  let declared: Parameters<typeof childRunOutputs>[0];
  try {
    declared = (await planRuntimeFromSnapshot(child.snapshot)).document
      .outputs as Parameters<typeof childRunOutputs>[0];
  } catch (error) {
    if (!(error instanceof PlanStateError)) throw error;
    declared = undefined;
  }
  const outputs = childRunOutputs(
    declared,
    planInputsFromSnapshot(child.snapshot) as Record<string, unknown>,
    steps.rows,
  );
  return {
    kind: "completed",
    output: startedOutput(child, "completed", outputs),
  };
}

function refusalSentence(refusal: ChainRefusal, name: string): string {
  return refusal.kind === "too_deep"
    ? `${name} couldn't start: a chain of started workflows is at most ${WORKFLOW_START_DEPTH_LIMIT} runs deep.`
    : `${name} couldn't start: it is already running earlier in this chain, so starting it again would loop.`;
}

async function startChild(
  transaction: PgTransactionClient,
  request: EngineStepRequest,
  input: WorkflowStartStepInput,
  parentStepId: string,
): Promise<EngineStepResult> {
  const target = await startTarget(
    transaction,
    request.organizationId,
    input.workflow,
  );
  if (target === null) {
    return failed(
      "WORKFLOW_START_UNAVAILABLE",
      "The workflow to start no longer exists in this organization.",
    );
  }
  if (target.versionId === null) {
    return failed(
      "WORKFLOW_START_UNAVAILABLE",
      `${target.name} couldn't start: it has no published version in use.`,
    );
  }
  if (target.actorId === null) {
    return failed(
      "WORKFLOW_START_NO_OWNER",
      `${target.name} couldn't start: it has no owner to run as.`,
    );
  }
  const starter = await transaction.query<{ requestedBy: string }>(
    `select requested_by as "requestedBy" from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [request.organizationId, request.runId],
  );
  const requestedBy = starter.rows[0]?.requestedBy;
  if (
    requestedBy === undefined ||
    !await principalMayRunWorkflow(
      transaction,
      request.organizationId,
      requestedBy,
      input.workflow,
    )
  ) {
    return failed(
      "WORKFLOW_START_NOT_ALLOWED",
      `${target.name} wasn't started: the person who started this run can't run it.`,
    );
  }
  const chain = await runChain(
    transaction,
    request.organizationId,
    request.runId,
  );
  const refusal = refuseChainStart(chain, input.workflow);
  if (refusal !== null) {
    return failed(
      refusal.kind === "too_deep"
        ? "WORKFLOW_START_TOO_DEEP"
        : "WORKFLOW_START_LOOP",
      refusalSentence(refusal, target.name),
    );
  }
  const admitted = await admitChildRun(transaction, {
    organizationId: request.organizationId,
    parentRunId: request.runId,
    parentStepId,
    requestedBy: target.actorId,
    versionId: target.versionId,
    workflowName: target.name,
    inputs: { ...(input.with ?? {}) },
    traceId: request.traceId,
  });
  if (admitted.kind === "refused") {
    return failed("WORKFLOW_START_REFUSED", admitted.message);
  }
  if (input.wait === true) return { kind: "pending" };
  return {
    kind: "completed",
    output: startedOutput(
      {
        id: admitted.childRunId,
        workflowId: input.workflow.toLowerCase(),
        versionId: target.versionId,
      },
      "started",
      {},
    ),
  };
}

export function createWorkflowStartStepRunner(
  deps: Readonly<{ database: PgDatabase }>,
): EngineStepRunner {
  async function run(request: EngineStepRequest): Promise<EngineStepResult> {
    const parsed = WorkflowStartStepInputSchema.safeParse(request.input);
    if (!parsed.success) {
      return failed(
        "WORKFLOW_START_INPUT_INVALID",
        parsed.error.issues[0]?.message ??
          "The step input does not match the Start a workflow contract.",
      );
    }
    const input = parsed.data;
    try {
      return await withPgTransaction(deps.database, async (transaction) => {
        const parentStepId = await stepId(transaction, request);
        if (parentStepId === null) {
          return failed(
            "WORKFLOW_START_STEP_UNKNOWN",
            "The run has no such step.",
          );
        }
        const child = await startedChild(
          transaction,
          request.organizationId,
          parentStepId,
        );
        if (child === null) {
          return await startChild(transaction, request, input, parentStepId);
        }
        if (input.wait !== true) {
          return {
            kind: "completed",
            output: startedOutput(child, "started", {}),
          };
        }
        return await settleStartedChild(
          transaction,
          request.organizationId,
          child,
        );
      });
    } catch (error) {
      if (!(error instanceof StandardError)) throw error;
      return failed(
        "WORKFLOW_START_REFUSED",
        `The workflow was not started: ${error.code}.`,
      );
    }
  }

  return {
    handles: (action) => action === WORKFLOW_START_ACTION,
    pacing: (action) =>
      action === WORKFLOW_START_ACTION ? WORKFLOW_START_PACING : undefined,
    run(request) {
      if (request.action !== WORKFLOW_START_ACTION) {
        return Promise.resolve(
          failed(
            "WORKFLOW_START_ACTION_UNKNOWN",
            "This runner does not own that action.",
          ),
        );
      }
      return run(request);
    },
  };
}
