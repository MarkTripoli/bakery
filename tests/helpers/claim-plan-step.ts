import { assert, assertEquals } from "./assert.ts";
import {
  createBakeryPostgresWorkflowRepository,
  type FailingRunContextReader,
} from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { readPlanHost } from "../../apps/server/src/modules/delivery/plan-host.ts";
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
  presetBudgetPolicy,
  presetRunBody,
  seedFundedCodingAgent,
  seedPresetRepository,
  startPresetRun,
} from "./fixed-coding-preset.ts";
import { onboardObserved } from "./review-repair/preset-integration-cases.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "./worker-execution.ts";

export const ONE_PHASE_PLAN = "# Plan\n\n## Phase 1: Retry uploads\n\nOne.\n";

export const TWO_PHASE_PLAN =
  "# Plan\n\n## Phase 1: Retry uploads\n\nOne.\n\n## Phase 2: Show retries\n\nTwo.\n";

export async function claimingWorker(fixture: WorkerFixture) {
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
    const readContext = async () =>
      (await client.attemptContext(assignment.attemptId, proof)).value;
    const readRange = async (versionId: string, length: number) =>
      (await client.attemptContextRange(assignment.attemptId, proof, {
        versionId,
        offset: 0,
        length,
      })).value;
    return { assignment, publish, complete, readContext, readRange };
  };
}

export async function claimAt(
  fixture: WorkerFixture,
  runId: string,
  stepKey: string,
  failingRunContext?: FailingRunContextReader,
) {
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 1,
    budgetPolicy: presetBudgetPolicy,
    planHost: readPlanHost,
    failingRunContext,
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
  const claimNext = async (next: string) => {
    const key = await engine.findNext(runId, owner);
    assertEquals(key?.stepKey, next);
    const admitted = await engine.admit(key!, owner);
    assert(admitted.jobId !== undefined, JSON.stringify(admitted));
    return await claim("agent.freeform");
  };
  return {
    ...await claimNext(stepKey),
    claim,
    claimNext,
    runId,
    engine,
    owner,
  };
}

export function answer(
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

export async function deliverResearchStep(fixture: WorkerFixture) {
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

export async function contentDraftStep(fixture: WorkerFixture) {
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
