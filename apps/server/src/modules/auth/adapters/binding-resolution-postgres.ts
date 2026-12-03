import type { PgTransactionClient } from "../../../platform/database.ts";
import {
  type BindableKind,
  type BindingTarget,
  isBindingRole,
  isBindingScopeType,
  type ResourceBinding,
} from "../application/bindings.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Live bindings the principal holds in the organization. */
export async function loadResourceBindings(
  client: PgTransactionClient,
  principalId: string,
  organizationId: string,
): Promise<ResourceBinding[]> {
  const result = await client.query<
    {
      roleKey: string;
      scopeType: string;
      applicationId: string | null;
      repositoryId: string | null;
    }
  >(
    `select role_key as "roleKey", scope_type as "scopeType",
      application_id as "applicationId", repository_id as "repositoryId"
    from bakery.access_bindings
    where organization_id = $1 and principal_id = $2`,
    [organizationId, principalId],
  );
  const bindings: ResourceBinding[] = [];
  for (const row of result.rows) {
    const scopeId = row.scopeType === "application"
      ? row.applicationId
      : row.repositoryId;
    if (
      !isBindingRole(row.roleKey) || !isBindingScopeType(row.scopeType) ||
      scopeId === null
    ) continue;
    bindings.push({
      roleKey: row.roleKey,
      scopeType: row.scopeType,
      scopeId,
    });
  }
  return bindings;
}

/**
 * The application and repository a request touches, or undefined when the
 * resource does not exist in the organization (or the id is malformed).
 */
export async function resolveBindingTarget(
  client: PgTransactionClient,
  organizationId: string,
  kind: BindableKind,
  source: Readonly<{ id?: string; input: unknown }>,
): Promise<BindingTarget | undefined> {
  const one = async (sql: string, id: string | undefined) => {
    if (id === undefined || !UUID.test(id)) return undefined;
    const result = await client.query<
      { applicationId: string; repositoryId: string | null }
    >(sql, [organizationId, id]);
    return result.rows[0];
  };
  switch (kind) {
    case "application":
      return await one(
        `select id as "applicationId", null::uuid as "repositoryId"
        from bakery.applications where organization_id = $1 and id = $2`,
        source.id,
      );
    case "repository":
      return await one(
        `select application_id as "applicationId", id as "repositoryId"
        from bakery.repositories where organization_id = $1 and id = $2`,
        source.id,
      );
    case "task":
      return await one(
        `select application_id as "applicationId",
          repository_id as "repositoryId"
        from bakery.tasks where organization_id = $1 and id = $2`,
        source.id,
      );
    case "run":
      return await one(
        `select task.application_id as "applicationId",
          task.repository_id as "repositoryId"
        from bakery.workflow_runs as run
        join bakery.tasks as task
          on task.organization_id = run.organization_id
          and task.id = run.task_id
        where run.organization_id = $1 and run.id = $2`,
        source.id,
      );
    case "taskInput": {
      const input = source.input as {
        applicationId?: string;
        repositoryId?: string | null;
      };
      if (
        input.applicationId === undefined || !UUID.test(input.applicationId)
      ) return undefined;
      if (input.repositoryId === undefined || input.repositoryId === null) {
        return await one(
          `select id as "applicationId", null::uuid as "repositoryId"
          from bakery.applications where organization_id = $1 and id = $2`,
          input.applicationId,
        );
      }
      // The pair must agree, or a repository binding could file a task
      // under an application it does not belong to.
      const repository = await one(
        `select application_id as "applicationId", id as "repositoryId"
        from bakery.repositories where organization_id = $1 and id = $2`,
        input.repositoryId,
      );
      return repository?.applicationId === input.applicationId
        ? repository
        : undefined;
    }
    case "taskQuery": {
      const input = source.input as { taskId?: string; runStepId?: string };
      if (input.taskId !== undefined) {
        return await one(
          `select application_id as "applicationId",
            repository_id as "repositoryId"
          from bakery.tasks where organization_id = $1 and id = $2`,
          input.taskId,
        );
      }
      return await one(
        `select task.application_id as "applicationId",
          task.repository_id as "repositoryId"
        from bakery.run_steps as step
        join bakery.workflow_runs as run
          on run.organization_id = step.organization_id
          and run.id = step.run_id
        join bakery.tasks as task
          on task.organization_id = run.organization_id
          and task.id = run.task_id
        where step.organization_id = $1 and step.id = $2`,
        input.runStepId,
      );
    }
    case "conversation":
      return await one(
        `select min(task.application_id::text)::uuid as "applicationId",
          min(task.repository_id::text)::uuid as "repositoryId"
        from bakery.tasks as task
        where task.organization_id = $1 and task.conversation_id = $2
        having count(distinct task.application_id) = 1
          and count(distinct coalesce(task.repository_id::text, '')) = 1`,
        source.id,
      );
    case "session":
      return await one(
        `select task.application_id as "applicationId",
          task.repository_id as "repositoryId"
        from bakery.agent_sessions as session
        join bakery.run_steps as step
          on step.organization_id = session.organization_id
          and step.id = session.run_step_id
        join bakery.workflow_runs as run
          on run.organization_id = step.organization_id
          and run.id = step.run_id
        join bakery.tasks as task
          on task.organization_id = run.organization_id
          and task.id = run.task_id
        where session.organization_id = $1 and session.id = $2`,
        source.id,
      );
    case "outputStream":
      return await one(
        `select task.application_id as "applicationId",
          task.repository_id as "repositoryId"
        from bakery.session_output_streams as stream
        join bakery.jobs as job
          on job.organization_id = stream.organization_id
          and job.id = stream.job_id
        join bakery.run_steps as step
          on step.organization_id = job.organization_id
          and step.id = job.run_step_id
        join bakery.workflow_runs as run
          on run.organization_id = step.organization_id
          and run.id = step.run_id
        join bakery.tasks as task
          on task.organization_id = run.organization_id
          and task.id = run.task_id
        where stream.organization_id = $1 and stream.id = $2`,
        source.id,
      );
    case "list":
      return undefined;
  }
}
