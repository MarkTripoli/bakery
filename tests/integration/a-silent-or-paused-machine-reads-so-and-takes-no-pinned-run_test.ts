import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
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
} from "../helpers/worker-execution.ts";
import { readMaintenance } from "../helpers/worker-maintenance.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type ListedMachine = { id: string; status: string; connectivity: string };
type Problem = {
  code: string;
  reason?: string;
  issues?: { path?: string[]; message: string; code: string }[];
};

const withFixture = <T>(work: (fixture: WorkerFixture) => Promise<T>) =>
  withWorkerFixture(work, { env: presetBudgetEnv });

async function listedStatus(
  fixture: WorkerFixture,
  workerHostId: string,
): Promise<string | undefined> {
  const page = await expectJson<{ items: ListedMachine[] }>(
    await readMaintenance(fixture, "/v1/workers?limit=100"),
    200,
  );
  return page.items.find((item) => item.id === workerHostId)?.status;
}

async function pageStatus(
  fixture: WorkerFixture,
  workerHostId: string,
): Promise<string> {
  const machine = await expectJson<ListedMachine>(
    await readMaintenance(fixture, `/v1/workers/${workerHostId}`),
    200,
  );
  return machine.status;
}

test("a machine with no heartbeat for the offline window reads offline, a paused one reads paused, and neither takes a pinned run", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "silent");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    const online = await registeredWorker(fixture, {
      name: "online-machine",
      capabilities: workerFixtureCapabilities,
    });
    const silent = await registeredWorker(fixture, {
      name: "silent-machine",
      capabilities: workerFixtureCapabilities,
    });
    const paused = await registeredWorker(fixture, {
      name: "paused-machine",
      capabilities: workerFixtureCapabilities,
    });
    const onlineId = online.registration.workerHostId;
    const silentId = silent.registration.workerHostId;
    const pausedId = paused.registration.workerHostId;

    assertEquals(await listedStatus(fixture, silentId), "online");

    await fixture.pgDatabase.query(
      `update bakery.worker_hosts
          set last_heartbeat_at = clock_timestamp() - interval '2 days'
        where id = $1`,
      [silentId],
    );
    await fixture.pgDatabase.query(
      "update bakery.worker_hosts set desired_mode = 'paused' where id = $1",
      [pausedId],
    );

    assertEquals(await listedStatus(fixture, onlineId), "online");
    assertEquals(await listedStatus(fixture, silentId), "offline");
    assertEquals(await listedStatus(fixture, pausedId), "paused");
    assertEquals(await pageStatus(fixture, silentId), "offline");
    assertEquals(await pageStatus(fixture, pausedId), "paused");

    const task = await createPresetTask(fixture, fixture, repository);
    for (
      const [workerHostId, reason, wording] of [
        [silentId, "machine_offline", "silent-machine is offline"],
        [pausedId, "machine_paused", "paused-machine is paused"],
      ] as const
    ) {
      const refused = await startPresetRun(fixture, fixture, task, repository, {
        extra: { workerHostId },
      });
      assertEquals(refused.status, 409, reason);
      const problem = await refused.json() as Problem;
      assertEquals(problem.reason, reason);
      const issue = problem.issues?.[0];
      assertEquals(issue?.path, ["workerHostId"], reason);
      assertEquals(issue?.code, reason);
      assertEquals(issue?.message.startsWith(wording), true, issue?.message);
    }

    const runs = await fixture.pgDatabase.query<{ count: number }>(
      `select count(*)::int as count from bakery.workflow_runs
        where task_id = $1`,
      [task.id],
    );
    assertEquals(runs.rows[0].count, 0, "a refused start leaves no run");

    await expectJson<{ id: string }>(
      await startPresetRun(fixture, fixture, task, repository, {
        extra: { workerHostId: onlineId },
      }),
      201,
    );
  }));
