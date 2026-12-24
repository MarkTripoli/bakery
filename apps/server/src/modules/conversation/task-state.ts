import type { PgDatabase } from "../../platform/database.ts";
import {
  COORDINATOR_TASK_APPROVAL_NOTE_MAX_CHARS,
  COORDINATOR_TASK_BRIEF_MAX_CHARS,
  COORDINATOR_TASK_PLAN_MAX_CHARS,
  COORDINATOR_TASK_QUESTION_MAX_CHARS,
  COORDINATOR_TASK_QUESTIONS_MAX,
  COORDINATOR_TASK_REASON_MAX_CHARS,
  COORDINATOR_TASK_STEPS_MAX,
  type CoordinatorTaskState,
} from "@bakery/contracts/coordinator-turn";
import {
  RUN_PLAN_ARTIFACT_TYPE,
  runPlanVersionSql,
} from "../work/run-plan-read.ts";
import { readCurrentPlanRevision } from "./plan-revisions.ts";

type Plan = NonNullable<CoordinatorTaskState["approvedPlan"]>;
type Run = NonNullable<CoordinatorTaskState["latestRun"]>;

function cut(text: string, max: number): { text: string; truncated: boolean } {
  const chars = Array.from(text);
  return chars.length <= max
    ? { text, truncated: false }
    : { text: chars.slice(0, max).join(""), truncated: true };
}

function cutOrNull(text: string | null, max: number): string | null {
  return text === null || text === "" ? null : cut(text, max).text;
}

async function readRunPlanText(
  database: PgDatabase,
  organizationId: string,
  taskId: string,
): Promise<Plan | null> {
  const found = await database.query<{
    content: Buffer | null;
    approved: boolean;
    decided_at: Date | string | null;
    note: string | null;
  }>(
    `select version.content, plan.approved, plan.decided_at, plan.note
       from (
         select coalesce(question.plan_version_id,
                  case when question.subject_type = 'run_step'
                       then ${runPlanVersionSql("$1", "question.run_id", "$3")}
                  end) as version_id,
                true as approved, question.created_at as at, 0 as rank,
                question.decided_at,
                coalesce(nullif(question.decision_comment, ''),
                         question.answer ->> 'note') as note
           from bakery.questions question
          where question.organization_id = $1 and question.task_id = $2
            and question.kind = 'approval'
            and question.status = 'answered'
            and question.decision = 'approve'
         union all
         select version.id, false, version.created_at, 1, null, null
           from bakery.artifact_versions version
           join bakery.artifacts artifact
             on artifact.organization_id = version.organization_id
            and artifact.id = version.artifact_id
          where version.organization_id = $1 and version.task_id = $2
            and artifact.artifact_type = $3
         union all
         select published.version_id, false, run.created_at, 1, null, null
           from bakery.workflow_runs run
          cross join lateral (
            select ${runPlanVersionSql("$1", "run.id", "$3")} as version_id
          ) published
          where run.organization_id = $1 and run.task_id = $2
       ) plan
       join bakery.artifact_versions version
         on version.organization_id = $1 and version.id = plan.version_id
      where version.purged_at is null and version.content is not null
        and (plan.rank = 1 or version.created_at <= plan.at)
      order by case when plan.rank = 1 then version.created_at else plan.at end
               desc,
               plan.rank asc
      limit 1`,
    [organizationId, taskId, RUN_PLAN_ARTIFACT_TYPE],
  );
  const row = found.rows[0];
  if (row?.content == null) return null;
  const text = cut(
    new TextDecoder().decode(row.content),
    COORDINATOR_TASK_PLAN_MAX_CHARS,
  );
  return {
    source: row.approved ? "run_approval" : "run_published",
    approved: row.approved,
    ...text,
    approval: row.approved
      ? {
        decidedAt: row.decided_at === null
          ? null
          : new Date(row.decided_at).toISOString(),
        note: cutOrNull(row.note, COORDINATOR_TASK_APPROVAL_NOTE_MAX_CHARS),
      }
      : null,
  };
}

async function readTaskPlan(
  database: PgDatabase,
  organizationId: string,
  taskId: string,
): Promise<Plan | null> {
  const fromRun = await readRunPlanText(database, organizationId, taskId);
  if (fromRun?.approved) return fromRun;
  const revision = await readCurrentPlanRevision(
    database,
    organizationId,
    taskId,
  );
  if (revision === null) return fromRun;
  return {
    source: "task_revision",
    approved: revision.status === "approved",
    ...cut(JSON.stringify(revision.body), COORDINATOR_TASK_PLAN_MAX_CHARS),
    approval: revision.status === "approved"
      ? { decidedAt: null, note: null }
      : null,
  };
}

function failureReason(error: unknown): string | null {
  if (error === null || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  const parts = [record.code, record.message, record.detail]
    .filter((part): part is string => typeof part === "string" && part !== "");
  return parts.length === 0
    ? cutOrNull(JSON.stringify(error), COORDINATOR_TASK_REASON_MAX_CHARS)
    : cutOrNull(parts.join(": "), COORDINATOR_TASK_REASON_MAX_CHARS);
}

async function readLatestRun(
  database: PgDatabase,
  organizationId: string,
  taskId: string,
): Promise<Run | null> {
  const run = (await database.query<{
    id: string;
    status: string;
    outcome: string | null;
    outcome_reason: string | null;
    workflow_name: string | null;
  }>(
    `select run.id, run.status, run.outcome, run.outcome_reason,
            definition.name as workflow_name
       from bakery.workflow_runs run
       left join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
       left join bakery.workflow_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.workflow_id
      where run.organization_id = $1 and run.task_id = $2
        and run.parent_step_id is null
      order by run.created_at desc, run.id desc
      limit 1`,
    [organizationId, taskId],
  )).rows[0];
  if (run === undefined) return null;
  const steps = await database.query<{
    step_key: string;
    status: string;
    error: unknown;
  }>(
    `select step_key, status, error from (
       select distinct on (step_key) step_key, status, error, position
         from bakery.run_steps
        where organization_id = $1 and run_id = $2 and iteration >= 0
        order by step_key, iteration desc, created_at desc
     ) latest order by position asc, step_key asc
      limit $3`,
    [organizationId, run.id, COORDINATOR_TASK_STEPS_MAX + 1],
  );
  const kept = steps.rows.slice(0, COORDINATOR_TASK_STEPS_MAX);
  const total = steps.rows.length > COORDINATOR_TASK_STEPS_MAX
    ? Number(
      (await database.query<{ total: string }>(
        `select count(distinct step_key)::text as total from bakery.run_steps
        where organization_id = $1 and run_id = $2 and iteration >= 0`,
        [organizationId, run.id],
      )).rows[0]?.total ?? kept.length,
    )
    : kept.length;
  return {
    id: run.id,
    workflowName: run.workflow_name === null
      ? null
      : cut(run.workflow_name, 200).text,
    status: run.status,
    outcome: run.outcome,
    outcomeReason: cutOrNull(
      run.outcome_reason,
      COORDINATOR_TASK_REASON_MAX_CHARS,
    ),
    steps: kept.map((step) => ({
      stepKey: cut(step.step_key, 200).text,
      status: step.status,
      failureReason: step.status === "failed" || step.error !== null
        ? failureReason(step.error)
        : null,
    })),
    stepsOmitted: total - kept.length,
  };
}

async function readOpenTaskQuestions(
  database: PgDatabase,
  organizationId: string,
  taskId: string,
): Promise<CoordinatorTaskState["openQuestions"]> {
  const found = await database.query<{ kind: string; prompt: string }>(
    `select kind, prompt from bakery.questions
      where organization_id = $1 and task_id = $2 and status = 'open'
        and (expires_at is null or expires_at > now())
      order by created_at asc, id asc
      limit $3`,
    [organizationId, taskId, COORDINATOR_TASK_QUESTIONS_MAX],
  );
  return found.rows.map((row) => ({
    kind: row.kind,
    prompt: cut(row.prompt, COORDINATOR_TASK_QUESTION_MAX_CHARS).text,
  }));
}

export async function readTaskState(
  database: PgDatabase,
  organizationId: string,
  taskId: string | null,
): Promise<CoordinatorTaskState | null> {
  if (taskId === null) return null;
  const task = (await database.query<
    { title: string; status: string; description: string }
  >(
    `select title, status, description from bakery.tasks
      where organization_id = $1 and id = $2`,
    [organizationId, taskId],
  )).rows[0];
  if (task === undefined) return null;
  const brief = cut(task.description, COORDINATOR_TASK_BRIEF_MAX_CHARS);
  return {
    title: task.title,
    status: task.status,
    brief: brief.text,
    briefTruncated: brief.truncated,
    approvedPlan: await readTaskPlan(database, organizationId, taskId),
    latestRun: await readLatestRun(database, organizationId, taskId),
    openQuestions: await readOpenTaskQuestions(
      database,
      organizationId,
      taskId,
    ),
  };
}
