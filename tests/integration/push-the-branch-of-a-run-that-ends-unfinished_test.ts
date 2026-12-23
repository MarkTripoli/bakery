import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { Inngest } from "inngest";
import { pushUnfinishedRunBranch } from "../../apps/server/src/modules/delivery/push-unfinished-run-branch.ts";
import { createBakeryFixedWorkflow } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import type { EngineStepRequest } from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import { readRunEndReason } from "../../apps/server/src/modules/workflow-adapter/limit-stop.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import {
  audit,
  type Seeded,
  seedPlanRun,
  setRow,
  state,
} from "../helpers/plan-run.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { compiled, noop } from "../helpers/workflow-interpreter.ts";
import { seedAttempt } from "../helpers/workflow-step-run-seed.ts";

const baseSha = "a".repeat(40);
const lastSha = "c".repeat(40);

type Handler = (context: { event: unknown; step: unknown }) => Promise<unknown>;

async function publishBundles(
  fixture: WorkerFixture,
  seeded: Seeded,
  revisions: readonly { head: string; base: string }[],
): Promise<void> {
  const attemptId = await seedAttempt(
    fixture as unknown as Parameters<typeof seedAttempt>[0],
    fixture.organizationId,
    seeded.job.runId,
  );
  await fixture.pgDatabase.query(
    `update bakery.job_attempts set status = 'completed' where id = $1`,
    [attemptId],
  );
  await fixture.pgDatabase.query(
    `update bakery.run_steps set status = 'completed', iteration = -1
      where run_id = $1 and step_key = 'implement'`,
    [seeded.job.runId],
  );
  for (const { head, base } of revisions) {
    const artifactId = crypto.randomUUID();
    await fixture.pgDatabase.query(
      `insert into bakery.artifacts (id, organization_id, task_id,
         artifact_type, name)
       values ($1, $2, $3, 'other', $4)`,
      [
        artifactId,
        fixture.organizationId,
        seeded.job.taskId,
        `${artifactId}.bundle`,
      ],
    );
    await fixture.pgDatabase.query(
      `insert into bakery.artifact_versions (organization_id, artifact_id,
         task_id, revision, author_id, subject_revision, subject_base_revision,
         metadata, content, sha256, size_bytes, media_type, run_id,
         attempt_id, publication_status)
       values ($1, $2, $3, 1, $4, $5, $6, '{"immutable":true}', $7, $8, 1,
         'application/x-git-bundle', $9, $10, 'current')`,
      [
        fixture.organizationId,
        artifactId,
        seeded.job.taskId,
        fixture.principalId,
        head,
        base,
        new Uint8Array([0]),
        "0".repeat(64),
        seeded.job.runId,
        attemptId,
      ],
    );
  }
}

async function runToTheLimit(
  fixture: WorkerFixture,
  revisions: readonly { head: string; base: string }[],
) {
  const seeded = await seedPlanRun(
    fixture,
    await compiled([{
      id: "loop",
      repeat: {
        max: 3,
        allow: 1,
        seed: { currentCandidate: { n: 0 } },
        until: "$repeat.currentCandidate.n >= 99",
        steps: [noop("bump", { with: { n: "$repeat.currentCandidate.n" } })],
        outputs: { currentCandidate: { n: "$step.loop.bump.next" } },
      },
    }, noop("report", { with: { outcome: "$step.loop.outcome" } })]),
  );
  await publishBundles(fixture, seeded, revisions);
  await setRow(fixture, seeded, seeded.firstKey, "completed", { next: 1 });
  await seeded.repository.releaseEngineOwner(seeded.owner);
  const { pushes } = await driveWorkflow(fixture, seeded);
  const reason = await withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      readRunEndReason(transaction, fixture.organizationId, {
        id: seeded.job.runId,
        status: "failed",
      }),
  );
  assertEquals((await state(fixture, seeded)).run.status, "failed");
  assertEquals(await audit(fixture, seeded), ["limit_reached"]);
  return { seeded, pushes, reason };
}

async function driveWorkflow(fixture: WorkerFixture, seeded: Seeded) {
  const pushes: EngineStepRequest[] = [];
  const captured: { handler?: Handler } = {};
  createBakeryFixedWorkflow({
    client: {
      createFunction(_config: unknown, handler: Handler) {
        captured.handler = handler;
        return {};
      },
    } as unknown as Inngest,
    database: fixture.pgDatabase,
    maxAttempts: 3,
    waitMs: 10,
    jobCompletionTimeout: "1m",
    engineRetries: 3,
    engineSteps: {
      handles: () => false,
      run: () => Promise.reject(new Error("no engine step in this plan")),
      afterRunEnded: (runId) =>
        pushUnfinishedRunBranch({
          transact: (work) => withPgTransaction(fixture.pgDatabase, work),
          push: (request) => {
            pushes.push(request);
            return Promise.resolve({
              kind: "completed",
              output: { branch: `bakery/run-${request.runId}` },
            });
          },
        }, runId),
    },
  });
  assert(captured.handler !== undefined);
  const result = await captured.handler({
    event: {
      id: `run-${crypto.randomUUID()}`,
      data: { payload: { runId: seeded.job.runId } },
    },
    step: {
      run: async (_id: string, work: () => Promise<unknown>) =>
        JSON.parse(JSON.stringify((await work()) ?? null)),
      sleep: () => Promise.resolve(),
      waitForEvent: () => Promise.reject(new Error("nothing to wait for")),
      sendEvent: () => Promise.resolve(),
    },
  });
  return { pushes, result };
}

test("the workflow loop pushes the last changed commit of a run that fails on an expired approval (#2383)", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(
      fixture,
      await compiled([
        noop("first"),
        {
          id: "signoff",
          needs: ["first"],
          uses: "human.approval",
          with: { prompt: "Ship it?" },
        },
      ]),
    );
    await publishBundles(fixture, seeded, [{ head: lastSha, base: baseSha }]);
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    const owner = { ...seeded.owner, leaseMs: 600_000 };
    assert(await seeded.repository.renewEngineOwner(owner));
    await seeded.repository.findNext(seeded.job.runId, owner);
    await fixture.pgDatabase.query(
      `update bakery.run_steps
          set started_at = clock_timestamp() - interval '8 days'
        where run_id = $1 and step_key = 'signoff'`,
      [seeded.job.runId],
    );
    await seeded.repository.releaseEngineOwner(owner);

    const { pushes, result } = await driveWorkflow(fixture, seeded);

    assertEquals(result, { status: "stalled", reason: "approval_expired" });
    assertEquals((await state(fixture, seeded)).run.status, "failed");
    assertEquals(pushes.map((push) => push.input), [{ headSha: lastSha }]);
  }));

test("the workflow loop pushes the last changed commit of a run that ends limit_reached, and the run read names the branch (#2383)", () =>
  withWorkerFixture(async (fixture) => {
    const { seeded, pushes, reason } = await runToTheLimit(fixture, [
      { head: "b".repeat(40), base: baseSha },
      { head: lastSha, base: "b".repeat(40) },
      { head: lastSha, base: lastSha },
    ]);
    assertEquals(pushes.map((push) => push.input), [{ headSha: lastSha }]);
    assertEquals(reason, {
      code: "limit_reached",
      branch: `bakery/run-${seeded.job.runId}`,
    });
  }));

test("a run that ends limit_reached without changing a file pushes nothing (#2383)", () =>
  withWorkerFixture(async (fixture) => {
    const { pushes, reason } = await runToTheLimit(fixture, [
      { head: baseSha, base: baseSha },
    ]);
    assertEquals(pushes, []);
    assertEquals(reason, { code: "limit_reached" });
  }));
