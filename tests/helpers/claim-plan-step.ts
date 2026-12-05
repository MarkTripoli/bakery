import { assert, assertEquals } from "@std/assert";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { readPlanHost } from "../../apps/server/src/modules/delivery/plan-host.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { freeformOutcome } from "../../apps/worker/src/harness-freeform.ts";
import { executeTaskBrief } from "../../apps/worker/src/task-brief.ts";
import type {
  JobAssignment,
  WorkerResultRequest,
} from "../../apps/worker/src/types.ts";
import { presetBudgetPolicy } from "./fixed-coding-preset.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "./worker-execution.ts";

export const ONE_PHASE_PLAN = "# Plan\n\n## Phase 1: Retry uploads\n\nOne.\n";

export const TWO_PHASE_PLAN =
  "# Plan\n\n## Phase 1: Retry uploads\n\nOne.\n\n## Phase 2: Show retries\n\nTwo.\n";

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
) {
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 1,
    budgetPolicy: presetBudgetPolicy,
    planHost: readPlanHost,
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
  return { ...await claimNext(stepKey), claimNext, runId, engine, owner };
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
