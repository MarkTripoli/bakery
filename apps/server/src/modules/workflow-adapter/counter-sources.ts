import type { WorkflowCounterKey } from "@bakery/contracts/workflow-compiler";
import type { PgTransactionClient } from "../../platform/database.ts";

export type CounterScope = Readonly<{
  organizationId: string;
  workflowId: string;
  runId: string;
  limitedSteps: string;
}>;

export type CounterSource = (
  transaction: PgTransactionClient,
  scope: CounterScope,
) => Promise<number>;

const sources = new Map<string, CounterSource>();

export function registerCounterSource(
  key: string,
  source: CounterSource,
): void {
  if (sources.has(key)) throw new Error("COUNTER_SOURCE_ALREADY_REGISTERED");
  sources.set(key, source);
}

export function unregisterCounterSource(key: string): void {
  sources.delete(key);
}

export async function readCounter(
  transaction: PgTransactionClient,
  key: string,
  scope: CounterScope,
): Promise<number> {
  const source = sources.get(key);
  if (!source) throw new Error("COUNTER_SOURCE_MISSING");
  return await source(transaction, scope);
}

async function countOtherRuns(
  transaction: PgTransactionClient,
  scope: CounterScope,
  statuses: readonly string[],
  options: Readonly<
    { admittedQueued?: true; waitingForPlace?: true; reached?: string }
  > = {},
): Promise<number> {
  const counted = await transaction.query<{ total: number }>(
    `select count(*)::integer as total
       from bakery.workflow_runs run
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
      where run.organization_id = $1 and version.workflow_id = $2
        and run.id <> $4
        and (run.status = any($3::text[])
             or ($5 and run.status = 'queued' and exists (
               select 1 from bakery.run_steps step
                where step.organization_id = run.organization_id
                  and step.run_id = run.id
                  and step.status in ('pending', 'running', 'waiting')))
             or ($7 and run.status = 'waiting_capacity'
                 and run.seat_wait ->> 'limit' in ('seat', 'sessions')))
        and ($6::text is null or exists (
               select 1 from bakery.run_steps step
                where step.organization_id = run.organization_id
                  and step.run_id = run.id and step.step_key ~ $6))`,
    [
      scope.organizationId,
      scope.workflowId,
      [...statuses],
      scope.runId,
      options.admittedQueued ?? false,
      options.reached ?? null,
      options.waitingForPlace ?? false,
    ],
  );
  return counted.rows[0]?.total ?? 0;
}

const BUILT_IN_COUNTER_SOURCES: Readonly<
  Record<WorkflowCounterKey, CounterSource>
> = {
  items_held: (transaction, scope) =>
    countOtherRuns(
      transaction,
      scope,
      ["running", "waiting_input", "paused", "canceling"],
      {
        admittedQueued: true,
        waitingForPlace: true,
        reached: scope.limitedSteps,
      },
    ),
  items_waiting_people: (transaction, scope) =>
    countOtherRuns(transaction, scope, ["waiting_input"]),
  open_pull_requests: async (transaction, scope) => {
    const counted = await transaction.query<{ total: number }>(
      `select count(*)::integer as total
         from bakery.pull_requests pull_request
         join bakery.workflow_runs run
           on run.organization_id = pull_request.organization_id
          and run.id = pull_request.run_id
         join bakery.workflow_versions version
           on version.organization_id = run.organization_id
          and version.id = run.workflow_version_id
        where pull_request.organization_id = $1 and version.workflow_id = $2
          and pull_request.status = 'open' and run.id <> $3`,
      [scope.organizationId, scope.workflowId, scope.runId],
    );
    return counted.rows[0]?.total ?? 0;
  },
};

for (const [key, source] of Object.entries(BUILT_IN_COUNTER_SOURCES)) {
  registerCounterSource(key, source);
}
