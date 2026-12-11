import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  admitPresetRun,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  seedFundedCodingAgent,
  seedPresetRepository,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type RunBody = { id: string; workflowVersionId: string };
type Problem = { code: string; reason?: string };

const withFixture = <T>(work: (fixture: WorkerFixture) => Promise<T>) =>
  withWorkerFixture(work, { env: presetBudgetEnv });

test("a run pinned to a machine is claimed by that machine alone and refuses machines it cannot use", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "pinned");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    const pinned = await registeredWorker(fixture, {
      name: "pinned-machine",
      capabilities: workerFixtureCapabilities,
    });
    const other = await registeredWorker(fixture, {
      name: "other-machine",
      capabilities: workerFixtureCapabilities,
    });
    const revoked = await registeredWorker(fixture, {
      name: "revoked-machine",
      capabilities: workerFixtureCapabilities,
    });
    const archived = await registeredWorker(fixture, {
      name: "archived-machine",
      capabilities: workerFixtureCapabilities,
    });
    await fixture.pgDatabase.query(
      "update bakery.worker_hosts set status = 'revoked' where id = $1",
      [revoked.registration.workerHostId],
    );
    await fixture.pgDatabase.query(
      "update bakery.worker_hosts set archived_at = now() where id = $1",
      [archived.registration.workerHostId],
    );
    const task = await createPresetTask(fixture, fixture, repository);

    for (
      const [label, workerHostId] of [
        ["unknown", crypto.randomUUID()],
        ["revoked", revoked.registration.workerHostId],
        ["archived", archived.registration.workerHostId],
      ] as const
    ) {
      const refused = await startPresetRun(fixture, fixture, task, repository, {
        extra: { workerHostId },
      });
      assertEquals(refused.status, 409, label);
      const problem = await refused.json() as Problem;
      assertEquals(problem.reason, "machine_unavailable", label);
    }

    const run = await expectJson<RunBody>(
      await startPresetRun(fixture, fixture, task, repository, {
        extra: { workerHostId: pinned.registration.workerHostId },
      }),
      201,
    );
    const admitted = await admitPresetRun(fixture.pgDatabase, fixture, run);
    const stored = await fixture.pgDatabase.query<{ requirements: unknown }>(
      "select requirements from bakery.jobs where id = $1",
      [admitted.implementJobId],
    );
    assertEquals(
      (stored.rows[0].requirements as { workerHostId?: string }).workerHostId,
      pinned.registration.workerHostId,
    );

    const claim = (worker: typeof pinned) => {
      const claimKey = crypto.randomUUID();
      return workerRequest(
        fixture,
        worker.credential,
        "/v1/worker/claims",
        {
          claimKey,
          workerHostId: worker.registration.workerHostId,
          capabilities: workerFixtureCapabilities,
          supportedActions: ["harness.implement"],
        },
        { idempotencyKey: claimKey },
      );
    };
    assertEquals((await claim(other)).status, 204);
    const taken = await claim(pinned);
    assertEquals(taken.status, 200);
    assertEquals(
      ((await taken.json()) as { jobId: string }).jobId,
      admitted.implementJobId,
    );
  }));
