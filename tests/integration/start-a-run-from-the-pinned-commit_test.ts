import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { admitRepositoryExecutionJob } from "../../packages/persistence/src/repository-admission.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import {
  admitPresetRun,
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  seedFundedCodingAgent,
  seedPresetRepository,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";

type RunBody = { id: string; workflowVersionId: string };

async function implementInput(
  fixture: Pick<WorkerFixture, "pgDatabase">,
  jobId: string,
) {
  return (await fixture.pgDatabase.query<{ input: Record<string, unknown> }>(
    `select input from bakery.jobs where id = $1`,
    [jobId],
  )).rows[0]!.input;
}

async function startedRun(startFresh: boolean) {
  let result: { input: Record<string, unknown>; snapshot: unknown } | undefined;
  await withWorkerFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "fresh");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    const task = await createPresetTask(fixture, fixture, repository);
    const run = await expectJson<RunBody>(
      await startPresetRun(fixture, fixture, task, repository, {
        extra: startFresh ? { startFresh: true } : {},
      }),
      201,
    );
    const admitted = await admitPresetRun(fixture.pgDatabase, fixture, run);
    const snapshot = (await fixture.pgDatabase.query<{ snapshot: unknown }>(
      `select snapshot from bakery.workflow_runs where id = $1`,
      [run.id],
    )).rows[0]!.snapshot;
    result = {
      input: await implementInput(fixture, admitted.implementJobId),
      snapshot,
    };
  }, { env: presetBudgetEnv });
  assert(result);
  return result;
}

test("a run that asks to start fresh tells its coding step so, and a plain run does not", async () => {
  const fresh = await startedRun(true);
  assertEquals(fresh.input.startFresh, true);
  assertEquals(
    (fresh.snapshot as { startFresh?: boolean }).startFresh,
    true,
  );
  const plain = await startedRun(false);
  assertEquals("startFresh" in plain.input, false);
  assertEquals("startFresh" in (plain.snapshot as object), false);
});

test("starting fresh is refused for a run that has no repository", () =>
  withWorkerFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "cloud");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    const task = await createPresetTask(fixture, fixture, repository);
    const response = await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/tasks/${task.id}/runs`,
      {
        body: {
          presetId: "content-factory",
          executionMode: "cloud_only",
          startFresh: true,
        },
      },
    );
    const text = await response.text();
    assertEquals(response.status, 422, text);
    assert(text.includes("start_fresh_needs_repository"), text);
  }, { env: presetBudgetEnv }));

test("a coding job that asks to start fresh for a run that did not is refused at admission", () =>
  withWorkerFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "forged");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    const task = await createPresetTask(fixture, fixture, repository);
    const run = await expectJson<RunBody>(
      await startPresetRun(fixture, fixture, task, repository),
      201,
    );
    const admitted = await admitPresetRun(fixture.pgDatabase, fixture, run);
    const admit = () =>
      withPgTransaction(
        fixture.pgDatabase,
        (transaction) =>
          admitRepositoryExecutionJob(
            transaction,
            fixture.organizationId,
            admitted.implementJobId,
          ),
      );
    await admit();
    await fixture.pgDatabase.query(
      `update bakery.jobs set input = input || '{"startFresh": true}'::jsonb where id = $1`,
      [admitted.implementJobId],
    );
    await assertRejects(admit, Error, "STATE_CONFLICT");
  }, { env: presetBudgetEnv }));
