import { assert, assertEquals } from "@std/assert";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { freeformOutcome } from "../../apps/worker/src/harness-freeform.ts";
import { executeTaskBrief } from "../../apps/worker/src/task-brief.ts";
import type {
  JobAssignment,
  WorkerResultRequest,
} from "../../apps/worker/src/types.ts";
import {
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  presetRunBody,
  seedFundedCodingAgent,
  seedPresetRepository,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";
import { onboardObserved } from "../helpers/review-repair/preset-integration-cases.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type KindVersions = {
  items: { revision: number; createdBy: string | null }[];
};

async function claimingWorker(fixture: WorkerFixture) {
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
  return async (action: string) => {
    const assignment = (await client.claim({
      claimKey: crypto.randomUUID(),
      workerHostId: worker.registration.workerHostId,
      capabilities: [...workerFixtureCapabilities],
      ...session,
    })).value;
    assert(assignment, action);
    assertEquals(assignment.action, action);
    const proof = {
      leaseToken: assignment.leaseToken,
      fence: String(assignment.fence),
      workerSessionId: session.workerSessionId,
      workerSessionGeneration: String(session.workerSessionGeneration),
    };
    const publish = (
      request: Omit<
        Parameters<WorkerApiClient["publishArtifact"]>[1],
        keyof typeof proof
      >,
    ) => client.publishArtifact(assignment.attemptId, { ...proof, ...request });
    const complete = (outcome: object) =>
      client.postResult(
        assignment.attemptId,
        {
          ...proof,
          localSeq: "1",
          ...outcome,
        } as unknown as WorkerResultRequest,
        crypto.randomUUID(),
      );
    return { assignment, publish, complete };
  };
}

async function claimAt(
  fixture: WorkerFixture,
  runId: string,
  stepKey: string,
) {
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 1,
    budgetPolicy: presetBudgetPolicy,
  });
  const owner = await engine.acquireEngineOwner(
    runId,
    crypto.randomUUID(),
    60_000,
  );
  assert(owner);
  const claim = await claimingWorker(fixture);
  const briefKey = await engine.findNext(runId, owner);
  assertEquals(briefKey?.stepKey, "brief");
  await engine.admit(briefKey!, owner);
  const brief = await claim("task.brief");
  await brief.complete(
    await executeTaskBrief(
      brief.assignment,
      new AbortController().signal,
      brief.publish,
    ),
  );
  const documentKey = await engine.findNext(runId, owner);
  assertEquals(documentKey?.stepKey, stepKey);
  const admitted = await engine.admit(documentKey!, owner);
  assert(admitted.jobId !== undefined, JSON.stringify(admitted));
  return await claim("agent.freeform");
}

async function deliverResearchStep(fixture: WorkerFixture) {
  const agent = await seedFundedCodingAgent(fixture, fixture, "deliver");
  const repository = await onboardObserved(
    fixture,
    Object.fromEntries(
      [
        "agent.freeform",
        "harness.implement",
        "harness.repair",
        "review.independent",
      ].map((action) => [action, agent]),
    ),
  );
  const task = await createPresetTask(fixture, fixture, repository, {
    title: "Retry uploads for operators",
  });
  const run = await expectJson<{ id: string }>(
    await startPresetRun(fixture, fixture, task, repository, {
      extra: { presetId: "deliver-prd" },
    }),
    201,
  );
  return await claimAt(fixture, run.id, "research");
}

async function contentDraftStep(fixture: WorkerFixture) {
  const { applicationId, ...repository } = await seedPresetRepository(
    fixture.pgDatabase,
    fixture,
    {
      profileExtra: {
        agentBindings: {
          "agent.freeform": await seedFundedCodingAgent(
            fixture,
            fixture,
            "content",
          ),
        },
      },
    },
  );
  const task = await createPresetTask(
    fixture,
    fixture,
    { applicationId, ...repository },
    { taskType: "maintenance" },
  );
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: presetRunBody({ applicationId, ...repository }, {
        presetId: "content-factory",
      }),
    }),
    201,
  );
  return await claimAt(fixture, run.id, "draft");
}

function answer(
  step: {
    assignment: JobAssignment;
    publish: Parameters<typeof freeformOutcome>[0]["publish"];
  },
  text: string,
) {
  return freeformOutcome({
    assignment: step.assignment,
    publish: step.publish,
    signal: new AbortController().signal,
    bytes: new TextEncoder().encode(text),
    answer: text,
    route: undefined,
    stop: undefined,
    limits: { maxTurns: 3, maxCostUsd: 1, timeoutMs: 60_000 },
    source: "test",
  });
}

const boundKinds = async (fixture: WorkerFixture) =>
  (await fixture.pgDatabase.query<{ key: string; revision: number }>(
    `select kind.key, version.revision
       from bakery.artifacts artifact
       join bakery.artifact_kind_versions version
         on version.id = artifact.kind_version_id
       join bakery.artifact_kinds kind on kind.id = version.kind_id
      where artifact.organization_id = $1
      order by kind.key`,
    [fixture.organizationId],
  )).rows;

const publishKind = (fixture: WorkerFixture, key: string) =>
  apiCall(
    fixture,
    fixture,
    "POST",
    `/v1/organizations/${fixture.organizationId}/artifact-kinds/${key}/versions`,
    {
      body: {
        expectedRevision: 0,
        definition: {
          key,
          name: "Short note",
          description: "A note of at most twenty characters.",
          text: true,
          facts: [],
          rules: [{
            type: "maxLength",
            severity: "require",
            options: { value: 20 },
          }],
        },
      },
    },
  );

function refusedForGood(
  outcome: Awaited<ReturnType<typeof answer>>,
  refusal: string,
) {
  assert(outcome.status === "failed", JSON.stringify(outcome));
  const fault = outcome.fault as {
    code: string;
    detail: string;
    retryable: boolean;
  };
  assert(fault.detail.endsWith(` ${refusal}`), fault.detail);
  assertEquals(
    [fault.code, fault.retryable],
    ["FREEFORM_DOCUMENT_REFUSED", false],
    JSON.stringify(outcome),
  );
}

Deno.test("a Deliver step's document is held to Bakery's kind for it, and nobody else can publish under that key (#429)", () =>
  withWorkerFixture(async (fixture) => {
    const research = await deliverResearchStep(fixture);
    let refused: unknown;
    try {
      await research.publish({
        idempotencyKey: "wrong-media-type",
        artifactType: "other",
        mediaType: "text/plain",
        name: "wrong.txt",
        bytes: new TextEncoder().encode("Findings."),
        metadata: {},
      });
    } catch (error) {
      refused = error;
    }
    assertEquals((refused as { status?: number }).status, 422);
    assertEquals(await boundKinds(fixture), []);

    const outcome = await answer(research, "## Findings\n\nUploads retry.");
    assert(outcome.status === "completed", JSON.stringify(outcome));
    assertEquals(await boundKinds(fixture), [
      { key: "bakery-research", revision: 1 },
    ]);
    const versions = await expectJson<KindVersions>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/organizations/${fixture.organizationId}/artifact-kinds/bakery-research/versions`,
      ),
      200,
    );
    assertEquals(
      versions.items.map((item) => [item.revision, item.createdBy]),
      [[1, null]],
    );
    const reserved = await publishKind(fixture, "bakery-mine");
    assertEquals(reserved.status, 422);
    assert((await reserved.text()).includes("kind_key_reserved"));
  }, { env: presetBudgetEnv }));

Deno.test("an organization's own kind holds a step whose output slot names it (#429)", () =>
  withWorkerFixture(async (fixture) => {
    await expectJson(await publishKind(fixture, "draft"), 201);
    const draft = await contentDraftStep(fixture);
    refusedForGood(
      await answer(draft, "A note far longer than twenty characters."),
      'The document kind "draft" refused it under its maxLength rule.',
    );
    const outcome = await answer(draft, "A short note.");
    assert(outcome.status === "completed", JSON.stringify(outcome));
    assertEquals(await boundKinds(fixture), [{ key: "draft", revision: 1 }]);
  }, { env: presetBudgetEnv }));
