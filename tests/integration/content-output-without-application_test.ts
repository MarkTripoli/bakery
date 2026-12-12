import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { batch } from "../helpers/output-ingestion.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { openOutputBinding } from "../../packages/persistence/src/session-output.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import {
  cleanupSeededOrganizations,
  seedOrganization,
} from "../helpers/coordinator-turns.ts";
import { createArtifactPublishStepRunner } from "../../apps/server/src/modules/work/artifact-publish-step.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

async function activeAgent(fixture: WorkerFixture, label: string) {
  const versionId = await seedFundedCodingAgent(fixture, fixture, label);
  const agentId = (await fixture.pgDatabase.query<{ agent_id: string }>(
    "select agent_id from bakery.agent_versions where id = $1",
    [versionId],
  )).rows[0]!.agent_id;
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/agents/${agentId}/activations`,
      {
        body: { versionId },
        headers: { "if-match": '"1"' },
      },
    ),
    200,
  );
  return agentId;
}

async function claimBrief(fixture: WorkerFixture) {
  const task = await expectJson<{ id: string; applicationId: string | null }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      body: {
        taskType: "content",
        title: "Newsletter",
        description: "One paragraph about upload retry.",
      },
    }),
    201,
  );
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        presetId: "content-factory",
        executionMode: "cloud_only",
        budgetLimitUsd: "5",
      },
    }),
    201,
  );
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 1,
    budgetPolicy: presetBudgetPolicy,
    engineSteps: createArtifactPublishStepRunner({
      database: fixture.pgDatabase,
    }),
  });
  const owner = await engine.acquireEngineOwner(
    run.id,
    crypto.randomUUID(),
    600_000,
  );
  assert(owner !== undefined);
  const key = await engine.findNext(run.id, owner);
  assertEquals(key?.stepKey, "brief");
  await engine.admit(key!, owner);
  const worker = await registeredWorker(fixture, { slots: 1 });
  const client = new WorkerApiClient({
    baseUrl: fixture.config.publicBaseUrl,
    credential: worker.credential,
    fetcher: async (input, init) =>
      await fixture.app.fetch(new Request(input, init)),
  });
  const session = {
    workerSessionId: worker.registration.workerSessionId,
    workerSessionGeneration: worker.registration.workerSessionGeneration,
  };
  const assignment = (await client.claim({
    claimKey: crypto.randomUUID(),
    workerHostId: worker.registration.workerHostId,
    capabilities: [...workerFixtureCapabilities],
    ...session,
  })).value;
  assert(assignment);
  return { task, client, session, assignment, worker };
}

test("a content task made without an application opens its brief's output and stays in its organization (#442)", async () => {
  await withWorkerFixture(async (fixture) => {
    try {
      await seedPresetRepository(fixture.pgDatabase, fixture, {});
      const writer = await activeAgent(fixture, "writer");
      const reviewer = await activeAgent(fixture, "reviewer");
      await expectJson(
        await apiCall(fixture, fixture, "PUT", "/v1/agent-defaults", {
          body: { writerAgentId: writer, reviewerAgentId: reviewer },
        }),
        200,
      );
      const { task, client, session, assignment, worker } = await claimBrief(
        fixture,
      );
      assertEquals(task.applicationId ?? null, null);
      const { value: binding } = await client.openOutput(assignment.attemptId, {
        leaseToken: assignment.leaseToken,
        fence: String(assignment.fence),
        workerSessionId: session.workerSessionId,
        workerSessionGeneration: String(session.workerSessionGeneration),
      }, crypto.randomUUID());
      assertEquals(
        [binding.applicationId, binding.taskId, binding.jobId],
        [null, task.id, assignment.jobId],
      );
      const other = await seedOrganization(fixture as never, "elsewhere");
      const refused = await assertRejects(
        () =>
          withPgTransaction(
            fixture.pgDatabase,
            (transaction) =>
              openOutputBinding(transaction, {
                organizationId: other.organizationId,
                attemptId: assignment.attemptId,
                jobId: assignment.jobId,
                workerHostId: worker.registration.workerHostId,
                workerSessionId: session.workerSessionId,
                workerSessionGeneration: String(
                  session.workerSessionGeneration,
                ),
                fence: String(assignment.fence),
              }),
          ),
        StandardError,
      );
      assertEquals((refused as StandardError).code, "RESOURCE_NOT_FOUND");
    } finally {
      await cleanupSeededOrganizations(fixture);
    }
  }, { env: presetBudgetEnv });
});

test("a content task made without an application shows its agent session and archives the closed transcript (#442)", async () => {
  await withWorkerFixture(async (fixture) => {
    await seedPresetRepository(fixture.pgDatabase, fixture, {});
    const writer = await activeAgent(fixture, "writer");
    const reviewer = await activeAgent(fixture, "reviewer");
    await expectJson(
      await apiCall(fixture, fixture, "PUT", "/v1/agent-defaults", {
        body: { writerAgentId: writer, reviewerAgentId: reviewer },
      }),
      200,
    );
    const { task, client, session, assignment } = await claimBrief(fixture);
    const lease = {
      leaseToken: assignment.leaseToken,
      fence: String(assignment.fence),
      workerSessionId: session.workerSessionId,
      workerSessionGeneration: String(session.workerSessionGeneration),
    };
    const { value: binding } = await client.openOutput(
      assignment.attemptId,
      lease,
      crypto.randomUUID(),
    );
    await client.postEvents(assignment.attemptId, {
      ...lease,
      events: [{
        eventId: crypto.randomUUID(),
        localSeq: "1",
        eventType: "job.output",
        payload: await batch(binding, "the agent session text"),
      }],
    });
    await client.closeOutput(assignment.attemptId, {
      ...lease,
      sessionId: binding.sessionId,
      writerGeneration: binding.writerGeneration,
      capture: "complete",
      reason: "clean-end",
    }, crypto.randomUUID());
    const stream = (await fixture.pgDatabase.query<
      { archive_state: string; finalizations: number }
    >(
      `select stream.archive_state,
              (select count(*)::int from bakery.session_output_finalizations grant_row
                where grant_row.organization_id = stream.organization_id
                  and grant_row.session_id = stream.id) as finalizations
         from bakery.session_output_streams stream where stream.job_id = $1`,
      [assignment.jobId],
    )).rows;
    assertEquals(stream.length, 1);
    assert(stream[0].archive_state !== "not_required", stream[0].archive_state);
    assertEquals(stream[0].finalizations, 1);
    const attempts = await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/jobs/${assignment.jobId}/attempts?taskId=${task.id}`,
    );
    assertEquals(attempts.status, 200);
    const page = await attempts.json() as { items: { id: string }[] };
    assertEquals(page.items.map((item) => item.id), [assignment.attemptId]);
    const elsewhere = await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/jobs/${assignment.jobId}/attempts?taskId=${crypto.randomUUID()}`,
    );
    assertEquals(elsewhere.status, 404);
    await elsewhere.body?.cancel();
  }, { env: presetBudgetEnv });
});
