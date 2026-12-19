import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { TaskImplementedAction } from "../../packages/contracts/src/implemented-actions.ts";
import { createWorkTaskHandlers } from "../../apps/server/src/modules/work/index.ts";
import { PostgresAuthorityRunner } from "../../apps/server/src/modules/auth/adapters/authority-postgres.ts";
import {
  type Database,
  withPgTransaction,
} from "../../apps/server/src/platform/database.ts";
import { appendAudit } from "../../packages/persistence/src/event-audit.ts";
import { createTaskActionRegistry } from "../../apps/server/src/task-actions.ts";
import { openOutboxTestFixture } from "../helpers/outbox-fixture.ts";

const cursorSecret = "run-end-reason-test-secret";
const now = new Date("2026-12-19T08:53:00.000Z");

type RunView = { readonly id: string; readonly endReason?: unknown };

function contextFor(
  organizationId: string,
  principalId: string,
  runId: string,
): ActionContext {
  return {
    request: new Request(`http://test/v1/runs/${runId}`, {
      headers: { "Bakery-Organization-Id": organizationId },
    }),
    params: { id: runId },
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
    signal: new AbortController().signal,
    principal: {
      principalId,
      principalType: "service",
      displayName: "End reason regression",
    },
  };
}

test("the run read says why a failed or canceled run ended", async () => {
  const fixture = await openOutboxTestFixture();
  const owner: Database = fixture.owner;
  const organizationId = fixture.organizationId;
  const principalId = crypto.randomUUID();
  const applicationId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const workflowId = crypto.randomUUID();
  const workflowVersionId = crypto.randomUUID();
  const insertRun = async (status: string) => {
    const runId = crypto.randomUUID();
    await owner`
      insert into bakery.workflow_runs (
        id, organization_id, task_id, workflow_version_id, requested_by,
        status, snapshot, budget_limit_usd, created_at, updated_at, version
      ) values (
        ${runId}, ${organizationId}, ${taskId}, ${workflowVersionId},
        ${principalId}, ${status}, ${owner.json({ schemaVersion: 1 })}, 0,
        ${now}, ${now}, 1
      )`;
    return runId;
  };
  try {
    await owner`
      insert into bakery.principals (
        id, provider_user_id, display_name, principal_type
      ) values (${principalId}, null, 'End reason regression', 'service')`;
    await owner`
      insert into bakery.organization_memberships (
        id, organization_id, principal_id, role, status, joined_at,
        created_at, updated_at, version
      ) values (
        ${crypto.randomUUID()}, ${organizationId}, ${principalId},
        'developer', 'active', ${now}, ${now}, ${now}, 1
      )`;
    await owner`
      insert into bakery.applications (id, organization_id, slug, name, description)
      values (${applicationId}, ${organizationId}, 'end-reason',
        'End reason regression', '')`;
    await owner`
      insert into bakery.conversations (
        id, organization_id, application_id, title, created_by
      ) values (${conversationId}, ${organizationId}, ${applicationId},
        'End reason regression', ${principalId})`;
    await owner`
      insert into bakery.tasks (
        id, organization_id, application_id, conversation_id, title,
        description, task_type, status, created_by
      ) values (${taskId}, ${organizationId}, ${applicationId},
        ${conversationId}, 'End reason regression', '', 'feature',
        'draft', ${principalId})`;
    await owner`
      insert into bakery.workflow_definitions (id, organization_id, slug, name)
      values (${workflowId}, ${organizationId}, 'end-reason',
        'End reason regression')`;
    await owner`
      insert into bakery.workflow_versions (
        id, organization_id, workflow_id, revision, source_yaml,
        normalized_spec, digest, status, created_by
      ) values (
        ${workflowVersionId}, ${organizationId}, ${workflowId}, 1,
        'name: end-reason', ${owner.json({ name: "end-reason" })},
        'end-reason-test-digest', 'published', ${principalId}
      )`;
    await owner`
      update bakery.workflow_definitions
         set active_version_id = ${workflowVersionId}
       where organization_id = ${organizationId} and id = ${workflowId}`;

    const record = (
      runId: string,
      operation: string,
      details: Record<string, unknown>,
    ) =>
      withPgTransaction(
        fixture.appPg,
        (transaction) =>
          appendAudit(transaction, {
            organizationId,
            principalId,
            operation,
            resourceType: "workflow_run",
            resourceId: runId,
            requestId: crypto.randomUUID(),
            traceId: crypto.randomUUID(),
            details,
          }),
      );
    const halted = await insertRun("failed");
    await record(halted, "workflow.plan_failed", {
      code: "step_halted",
      stepKey: "build_result.stop_on_a_failed_phase",
      stepOutcome: "failed",
    });
    const unnamed = await insertRun("failed");
    await record(unnamed, "workflow.plan_failed", { code: "run_failed" });
    const ruled = await insertRun("canceled");
    await record(ruled, "workflow.plan_canceled", {
      code: "step_halted",
      stepKey: "review.ruling",
      stepOutcome: "canceled",
    });
    const reopened = await insertRun("running");
    await record(reopened, "workflow.plan_failed", { code: "run_failed" });
    const bare = await insertRun("failed");

    const registry = createTaskActionRegistry(
      createWorkTaskHandlers(cursorSecret),
      { authorityRunner: new PostgresAuthorityRunner(fixture.appPg) },
    );
    const reasonOf = async (runId: string) =>
      (await registry.execute(
        TaskImplementedAction.RunsGet,
        contextFor(organizationId, principalId, runId),
        { id: runId },
      ) as RunView).endReason;
    assertEquals(await reasonOf(halted), {
      code: "step_halted",
      stepKey: "build_result.stop_on_a_failed_phase",
      stepOutcome: "failed",
    });
    assertEquals(await reasonOf(unnamed), { code: "run_failed" });
    assertEquals(await reasonOf(ruled), {
      code: "step_halted",
      stepKey: "review.ruling",
      stepOutcome: "canceled",
    });
    assertEquals(await reasonOf(reopened), null);
    assertEquals(await reasonOf(bare), null);
  } finally {
    await owner`
      delete from bakery.organization_memberships
       where organization_id = ${organizationId}
         and principal_id = ${principalId}`;
    await fixture.close();
  }
});
