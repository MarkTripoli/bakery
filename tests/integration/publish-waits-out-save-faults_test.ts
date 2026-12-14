import { test } from "node:test";
import process from "node:process";
import { assert, assertEquals, assertNotEquals } from "../helpers/assert.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { executeTaskBrief } from "../../apps/worker/src/task-brief.ts";
import type { WorkerResultRequest } from "../../apps/worker/src/types.ts";
import { createArtifactPublishStepRunner } from "../../apps/server/src/modules/work/artifact-publish-step.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { addMember } from "../helpers/run-requests.ts";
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
import {
  clearInstallationMaintenance,
  holdInstallation,
} from "../helpers/installation-maintenance.ts";

type Agent = { agentId: string; versionId: string };

async function activeAgent(
  fixture: WorkerFixture,
  label: string,
): Promise<Agent> {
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
      { body: { versionId }, headers: { "if-match": '"1"' } },
    ),
    200,
  );
  return { agentId, versionId };
}

const save = (
  fixture: WorkerFixture,
  writerAgentId: string | null,
  reviewerAgentId: string | null,
  version?: number,
) =>
  apiCall(fixture, fixture, "PUT", "/v1/agent-defaults", {
    body: { writerAgentId, reviewerAgentId },
    headers: version === undefined ? {} : { "if-match": `"${version}"` },
  });

async function completeNextJob(
  fixture: WorkerFixture,
  text = "Upload retry is automatic.",
) {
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
  const proof = {
    leaseToken: assignment.leaseToken,
    fence: String(assignment.fence),
    workerSessionId: session.workerSessionId,
    workerSessionGeneration: String(session.workerSessionGeneration),
  };
  let versionId = "";
  const publish: Parameters<typeof executeTaskBrief>[2] = async (request) => {
    const reference = await client.publishArtifact(assignment.attemptId, {
      ...proof,
      ...request,
    });
    versionId = reference.versionId;
    return reference;
  };
  const outcome = assignment.action === "task.brief"
    ? await executeTaskBrief(assignment, new AbortController().signal, publish)
    : {
      status: "completed" as const,
      result: {
        sessionId: assignment.agentSessionId,
        status: "completed",
        artifacts: [
          await publish({
            idempotencyKey: `document:${assignment.jobId}`,
            artifactType: "other",
            mediaType: "text/markdown",
            name: `document-${assignment.jobId}.md`,
            bytes: new TextEncoder().encode(text),
            metadata: { immutable: true },
          }),
        ],
      },
    };
  assert(outcome.status === "completed", JSON.stringify(outcome));
  await client.postResult(
    assignment.attemptId,
    { ...proof, localSeq: "1", ...outcome } as unknown as WorkerResultRequest,
    crypto.randomUUID(),
  );
  return {
    action: assignment.action,
    versionId,
    contextInputs: assignment.contextInputs ?? [],
  };
}

type Fault = "none" | "storage-full" | "backup-hold";

for (const fault of ["none", "storage-full", "backup-hold"] as Fault[]) {
  test(`a publish by an approver who may save waits out a ${fault} fault and then publishes (#442)`, () =>
    withWorkerFixture(async (fixture) => {
      await seedPresetRepository(fixture.pgDatabase, fixture, {});
      const writer = await activeAgent(fixture, "writer");
      const reviewer = await activeAgent(fixture, "reviewer");
      await expectJson(
        await save(fixture, writer.agentId, reviewer.agentId),
        200,
      );
      const approver = await addMember(fixture, "Dana Reed", "developer");
      const as = { cookie: approver.cookie };
      const task = await expectJson<{ id: string }>(
        await apiCall(fixture, fixture, "POST", "/v1/tasks", {
          ...as,
          body: {
            taskType: "content",
            title: "Newsletter",
            description: "One paragraph about the release for operators.",
          },
        }),
        201,
      );
      const run = await expectJson<{ id: string }>(
        await apiCall(
          fixture,
          fixture,
          "POST",
          "/v1/tasks/" + task.id + "/runs",
          {
            ...as,
            body: {
              presetId: "content-factory",
              executionMode: "cloud_only",
              budgetLimitUsd: "5",
            },
          },
        ),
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
      for (const stepKey of ["brief", "draft", "review", "revise"]) {
        const key = await engine.findNext(run.id, owner);
        assertEquals(key?.stepKey, stepKey);
        await engine.admit(key!, owner);
        await completeNextJob(fixture, "Upload retry is automatic.");
      }
      const approval = await engine.findNext(run.id, owner);
      const listed = await expectJson<
        { items: { id: string; version: number; status: string }[] }
      >(
        await apiCall(
          fixture,
          fixture,
          "GET",
          "/v1/approvals?taskId=" + task.id + "&limit=100",
          as,
        ),
        200,
      );
      const open = listed.items.find((item) => item.status === "open")!;
      await expectJson(
        await apiCall(
          fixture,
          fixture,
          "POST",
          "/v1/approvals/" + open.id + "/decision",
          {
            ...as,
            body: { decision: "approve", expectedVersion: open.version },
          },
        ),
        200,
      );
      assertEquals(await engine.completeApprovalWait(approval!, owner), true);
      const publish = await engine.findNext(run.id, owner);
      assertEquals(publish?.stepKey, "publish");
      const state = async () => ({
        step: (await fixture.pgDatabase.query<
          { status: string; code: string | null }
        >(
          "select status, error->>'code' as code, error->>'message' as message from bakery.run_steps where run_id = $1 and step_key = 'publish'",
          [run.id],
        )).rows[0] ?? null,
        run: (await fixture.pgDatabase.query<{ status: string }>(
          "select status from bakery.workflow_runs where id = $1",
          [run.id],
        )).rows[0]!.status,
        documents: (await fixture.pgDatabase.query<{ name: string }>(
          "select name from bakery.artifacts where task_id = $1 and name like 'Newsletter%'",
          [task.id],
        )).rows.map((r) => r.name),
      });
      const attempt = async () => {
        try {
          const key = await engine.findNext(run.id, owner);
          if (key?.stepKey !== "publish") {
            return "nothing to admit: " + (key?.stepKey ?? "none");
          }
          await engine.admit(key, owner);
          return "returned";
        } catch (error) {
          return "threw " +
            ((error as { code?: string }).code ?? String(error));
        }
      };
      try {
        if (fault === "storage-full") {
          process.env["BAKERY_ARTIFACT_DATA_DIRECTORY"] = "/tmp";
          process.env["BAKERY_ARTIFACT_CAPACITY_WARN_PERCENT"] = "0.0001";
          process.env["BAKERY_ARTIFACT_CAPACITY_PAUSE_PERCENT"] = "0.0002";
        }
        if (fault === "backup-hold") await holdInstallation(fixture.pgDatabase);
        const first = await attempt();
        const during = await state();
        if (fault === "none") {
          assertEquals(first, "returned");
        } else {
          assert(first.startsWith("threw "), first);
          assertNotEquals(during.step?.status, "failed");
          assertNotEquals(during.run, "failed");
          assertEquals(during.documents, []);
        }
      } finally {
        delete process.env["BAKERY_ARTIFACT_DATA_DIRECTORY"];
        delete process.env["BAKERY_ARTIFACT_CAPACITY_WARN_PERCENT"];
        delete process.env["BAKERY_ARTIFACT_CAPACITY_PAUSE_PERCENT"];
        await clearInstallationMaintenance(fixture.pgDatabase);
      }
      if (fault !== "none") assertEquals(await attempt(), "returned");
      const after = await state();
      assertEquals(after.step?.status, "completed");
      assertEquals(after.step?.code, null);
      assertEquals(after.documents, ["Newsletter.md"]);
    }, { env: presetBudgetEnv }));
}
