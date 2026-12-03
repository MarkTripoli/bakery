import type { z } from "zod";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { OrganizationActor } from "../auth/application/authority.ts";
import { authorize } from "../auth/application/authorize.ts";
import {
  accessScopeClause,
  accessScopeFor,
} from "../auth/application/bindings.ts";
import { scopeAllows } from "../auth/application/scopes.ts";
import { toIso } from "./postgres.ts";

const TASK_READ = "task:read";
const TASK_COLUMNS_IN_SCOPE = {
  application: "task.application_id",
  repository: "task.repository_id",
} as const;

export function readableTaskClause(
  actor: OrganizationActor,
  firstParam: number,
): { sql: string; values: unknown[] } {
  try {
    authorize(actor, TASK_READ);
    return { sql: "true", values: [] };
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
  }
  const tokenAllows = actor.tokenScopes === undefined ||
    scopeAllows(TASK_READ, actor.tokenScopes);
  const reach = accessScopeFor(actor.bindings ?? [], TASK_READ);
  return tokenAllows && reach !== undefined
    ? accessScopeClause(reach, TASK_COLUMNS_IN_SCOPE, firstParam)
    : { sql: "false", values: [] };
}

export const runActivitySql = (taskReach: string) => `
with entries as (
  select decision.id, 'steered' as kind, decision.decided_at as at,
         coalesce(decision.detail ->> 'actorKind', 'person') as actor_kind,
         case when decision.detail ->> 'actorKind' = 'agent' then null
              else person.display_name end as actor_name,
         coalesce(decision.detail ->> 'stepKey', steered.step_key) as step_key,
         decision.text as message,
         coalesce((decision.detail ->> 'steersReviewer')::boolean, false)
           as steers_reviewer,
         null::uuid as task_id, null::text as task_title,
         null::text as refusal_reason, null::integer as bound
    from bakery.decisions_ledger as decision
    left join bakery.principals as person on person.id = decision.decided_by
    left join bakery.agent_sessions as session
      on decision.subject_kind = 'session'
     and session.organization_id = decision.organization_id
     and session.id = decision.subject_id
    left join bakery.run_steps as steered
      on steered.organization_id = session.organization_id
     and steered.id = session.run_step_id
   where decision.organization_id = $1 and decision.run_id = $2::uuid
     and decision.kind = 'steer'
  union all
  select child.id, 'started_task', child.created_at, 'agent', null, null, null,
         false, task.id, task.title, null, null
    from bakery.workflow_runs as child
    left join bakery.tasks as task
      on task.organization_id = child.organization_id and task.id = child.task_id
     and ${taskReach}
   where child.organization_id = $1 and child.spawned_by_run_id = $2::uuid
  union all
  select run.id, 'started_by_agent', run.created_at, 'agent', null, null, null,
         false, task.id, task.title, null, null
    from bakery.workflow_runs as run
    join bakery.workflow_runs as parent
      on parent.organization_id = run.organization_id
     and parent.id = run.spawned_by_run_id
    left join bakery.tasks as task
      on task.organization_id = parent.organization_id
     and task.id = parent.task_id
     and ${taskReach}
   where run.organization_id = $1 and run.id = $2::uuid
  union all
  select event.id,
         case event.operation when 'runs.spawn.refused'
              then 'refused_start_task' else 'refused_steer' end,
         event.created_at, 'agent', null, event.details ->> 'stepKey', null,
         false, null, null, event.details ->> 'reason',
         (event.details ->> 'limit')::integer
    from bakery.audit_events as event
   where event.organization_id = $1 and event.resource_type = 'workflow_run'
     and event.resource_id = $2::uuid::text
     and event.operation in ('runs.spawn.refused', 'runs.steer.refused')
)
select entries.*,
       to_char(entries.at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
         as cursor_at
  from entries
 where $3::timestamptz is null
    or (entries.at, entries.id) > ($3::timestamptz, $4::uuid)
 order by entries.at asc, entries.id asc
 limit $5`;

export type RunActivityRow = {
  id: string;
  kind: string;
  at: Date | string;
  cursor_at: string;
  actor_kind: string;
  actor_name: string | null;
  step_key: string | null;
  message: string | null;
  steers_reviewer: boolean;
  task_id: string | null;
  task_title: string | null;
  refusal_reason: string | null;
  bound: number | null;
};

export function toRunActivityEntry(
  row: RunActivityRow,
): z.output<typeof contractSchemas.RunActivityEntry> {
  return contractSchemas.RunActivityEntry.parse({
    id: row.id,
    kind: row.kind,
    at: toIso(row.at),
    actorKind: row.actor_kind,
    actorName: row.actor_name,
    stepKey: row.step_key,
    message: row.message,
    steersReviewer: row.steers_reviewer,
    taskId: row.task_id,
    taskTitle: row.task_title,
    refusalReason: row.refusal_reason,
    limit: row.bound,
  });
}
