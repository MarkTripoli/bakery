import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerRequest,
} from "../helpers/worker-execution.ts";
import { seedEligibleNonmodelJob } from "../helpers/worker-execution/nonmodel-job.ts";
import {
  claimAssignment,
  resultBody,
  withWorkerFixture,
} from "../helpers/worker-execution/scenarios.ts";
import {
  attemptProducedCandidateSql,
  KEPT_WORK_BUNDLE_MEDIA_TYPE,
  keptWorkHead,
} from "../../apps/server/src/modules/execution/kept-work.ts";
import { withRunIdentity } from "../../apps/server/src/modules/workflow-adapter/run-identity.ts";

const HEAD = "d".repeat(40);

function timeoutFault(code: string) {
  return {
    type: "about:blank",
    title: "Harness timed out",
    status: 504,
    detail: "The harness hit its time limit.",
    code,
    requestId: crypto.randomUUID(),
    retryable: false,
  };
}

async function failedAttempt(fixture: WorkerFixture, code: string) {
  const worker = await registeredWorker(fixture, {
    name: `kept-${crypto.randomUUID().slice(0, 8)}`,
  });
  const job = await seedEligibleNonmodelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  const assignment = await claimAssignment(fixture, worker);
  await fixture.pgDatabase.query(
    `update bakery.jobs set action = 'harness.implement'
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, assignment.jobId],
  );
  const response = await workerRequest(
    fixture,
    worker.credential,
    `/v1/worker/attempts/${assignment.attemptId}/result`,
    resultBody(assignment, { status: "failed", fault: timeoutFault(code) }),
    { idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(response.status, 200, await response.text());
  const step = (await fixture.pgDatabase.query<
    { id: string; step_key: string }
  >(
    `select step.id, step.step_key
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
      where job.organization_id = $1 and job.id = $2`,
    [fixture.organizationId, assignment.jobId],
  )).rows[0];
  return {
    attemptId: assignment.attemptId,
    taskId: job.taskId,
    runId: job.runId,
    stepId: step.id,
    stepKey: step.step_key,
  };
}

async function keepArtifact(
  fixture: WorkerFixture,
  kept: Awaited<ReturnType<typeof failedAttempt>>,
  mediaType: string,
) {
  const artifactId = crypto.randomUUID();
  const content = new TextEncoder().encode("kept work");
  await fixture.pgDatabase.query(
    `insert into bakery.artifacts
       (id, organization_id, task_id, artifact_type, name, revision, version)
     values ($1, $2, $3, 'other', 'kept-work', 1, 1)`,
    [artifactId, fixture.organizationId, kept.taskId],
  );
  const versionId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.artifact_versions
       (id, organization_id, artifact_id, task_id, run_step_id, attempt_id,
        revision, author_id, subject_revision, metadata, content, sha256,
        size_bytes, media_type)
     values ($1, $2, $3, $4, $5, $6, 1, $7, $8, '{}'::jsonb, $9,
             repeat('a', 64), $10, $11)`,
    [
      versionId,
      fixture.organizationId,
      artifactId,
      kept.taskId,
      kept.stepId,
      kept.attemptId,
      fixture.principalId,
      HEAD,
      content,
      content.byteLength,
      mediaType,
    ],
  );
}

function stepOf(
  fixture: WorkerFixture,
  kept: Awaited<ReturnType<typeof failedAttempt>>,
) {
  return {
    organizationId: fixture.organizationId,
    runId: kept.runId,
    stepKey: kept.stepKey,
  };
}

test("a retry after the limit continues from the bundle the timed-out build kept", () =>
  withWorkerFixture(async (fixture) => {
    const kept = await failedAttempt(fixture, "CLAUDE_HARNESS_TIMEOUT");
    await keepArtifact(fixture, kept, KEPT_WORK_BUNDLE_MEDIA_TYPE);
    const head = await keptWorkHead(fixture.pgDatabase, stepOf(fixture, kept));
    assertEquals(head, HEAD);
    const input = withRunIdentity({}, {
      action: "harness.implement",
      startFresh: false,
      continueFrom: head ?? undefined,
      repository: true,
      runId: kept.runId,
    });
    assertEquals(input.continueFrom, HEAD);
    const produced = await fixture.pgDatabase.query<{ id: string }>(
      `select attempt.id
         from bakery.job_attempts attempt
        where attempt.organization_id = $1 and attempt.id = $2
          and ${attemptProducedCandidateSql("attempt")}`,
      [fixture.organizationId, kept.attemptId],
    );
    assertEquals(produced.rows.length, 1);
  }));

test("a timed-out build that kept no bundle gives a retry nothing to continue from", () =>
  withWorkerFixture(async (fixture) => {
    const kept = await failedAttempt(fixture, "CODEX_HARNESS_TIMEOUT");
    await keepArtifact(fixture, kept, "text/x-diff");
    assertEquals(
      await keptWorkHead(fixture.pgDatabase, stepOf(fixture, kept)),
      null,
    );
  }));

test("a build that failed for another reason keeps nothing for a retry", () =>
  withWorkerFixture(async (fixture) => {
    const kept = await failedAttempt(fixture, "CLAUDE_HARNESS_EXIT_NONZERO");
    await keepArtifact(fixture, kept, KEPT_WORK_BUNDLE_MEDIA_TYPE);
    assertEquals(
      await keptWorkHead(fixture.pgDatabase, stepOf(fixture, kept)),
      null,
    );
    const produced = await fixture.pgDatabase.query<{ id: string }>(
      `select attempt.id
         from bakery.job_attempts attempt
        where attempt.organization_id = $1 and attempt.id = $2
          and ${attemptProducedCandidateSql("attempt")}`,
      [fixture.organizationId, kept.attemptId],
    );
    assertEquals(produced.rows.length, 0);
  }));
