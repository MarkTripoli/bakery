import type { SocketFixture } from "./events-socket.ts";

export type SeededRun = { runId: string; stepId: string };

export async function seedRun(
  fixture: SocketFixture,
  status: string,
  taskId = fixture.taskId,
): Promise<SeededRun> {
  const db = fixture.pgDatabase;
  const workflowId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const stepId = crypto.randomUUID();
  await db.query(
    `insert into bakery.workflow_definitions (id, organization_id, slug, name)
     values ($1, $2, $3, 'Producers')`,
    [workflowId, fixture.organizationId, `p-${workflowId}`],
  );
  await db.query(
    `insert into bakery.workflow_versions (id, organization_id, workflow_id,
       revision, source_yaml, normalized_spec, digest, status, created_by)
     values ($1, $2, $3, 1, 'name: p', '{"name":"p"}', $4, 'published', $5)`,
    [
      versionId,
      fixture.organizationId,
      workflowId,
      `p-${versionId}`,
      fixture.principalId,
    ],
  );
  await db.query(
    `insert into bakery.workflow_runs (id, organization_id, task_id,
       workflow_version_id, requested_by, status, snapshot, budget_limit_usd)
     values ($1, $2, $3, $4, $5, $6, '{"name":"p"}', 0)`,
    [
      runId,
      fixture.organizationId,
      taskId,
      versionId,
      fixture.principalId,
      status,
    ],
  );
  await db.query(
    `insert into bakery.run_steps (id, organization_id, run_id, step_key,
       position, iteration, status, input)
     values ($1, $2, $3, 'build', 1, 0, 'failed', '{}')`,
    [stepId, fixture.organizationId, runId],
  );
  return { runId, stepId };
}
