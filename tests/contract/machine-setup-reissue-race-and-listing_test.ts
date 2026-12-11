import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  adminRequest,
  enrollWorker,
  registeredWorker,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { sweepExecutionRetention } from "../../apps/server/src/modules/execution/coordination.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

const post = (fixture: Fixture, path: string) =>
  adminRequest(fixture, path, {}, {
    method: "POST",
    idempotencyKey: crypto.randomUUID(),
  });

const get = (fixture: Fixture, path: string) =>
  adminRequest(fixture, path, undefined, { method: "GET" });

const endedAgo = (fixture: Fixture, enrollmentId: string, ago: string) =>
  fixture.pgDatabase.query(
    `update bakery.worker_enrollments
     set expires_at = clock_timestamp() - $3::interval
     where organization_id = $1 and id = $2`,
    [fixture.organizationId, enrollmentId, ago],
  );

async function revokedHost(fixture: Fixture, name: string): Promise<string> {
  const worker = await registeredWorker(fixture, { name });
  const hostId = worker.registration.workerHostId;
  const revoked = await post(fixture, `/v1/workers/${hostId}/revocations`);
  await revoked.body?.cancel();
  assert(revoked.ok, `revoke ${name}: ${revoked.status}`);
  return hostId;
}

async function startRepair(fixture: Fixture, hostId: string) {
  const response = await post(fixture, `/v1/workers/${hostId}/enrollments`);
  assert(response.ok, `repair: ${response.status}`);
  return contractSchemas.WorkerEnrollment.parse(await response.json());
}

test("a new command and a new repair pressed together never deadlock", () =>
  withWorkerFixture(async (fixture) => {
    for (let round = 1; round <= 20; round += 1) {
      const hostId = await revokedHost(fixture, `race-${round}`);
      const expired = await startRepair(fixture, hostId);
      await endedAgo(fixture, expired.enrollmentId, "1 second");
      const [replaced, repaired] = await Promise.all([
        post(
          fixture,
          `/v1/worker-enrollments/${expired.enrollmentId}/replacements`,
        ),
        post(fixture, `/v1/workers/${hostId}/enrollments`),
      ]);
      await replaced.body?.cancel();
      await repaired.body?.cancel();
      const statuses = [replaced.status, repaired.status];
      assertEquals(
        statuses.filter((status) => status >= 200 && status < 300).length,
        1,
        `round ${round}: ${statuses.join(", ")}`,
      );
      assertEquals(
        statuses.filter((status) => status === 409).length,
        1,
        `round ${round}: ${statuses.join(", ")}`,
      );
    }
  }));

test("Finishing setup lists a setup for 24 hours after it ended, and it stays reissuable", () =>
  withWorkerFixture(async (fixture) => {
    const recent = contractSchemas.WorkerEnrollment.parse(
      await (await enrollWorker(fixture, { name: "ended-23h" })).json(),
    );
    const old = contractSchemas.WorkerEnrollment.parse(
      await (await enrollWorker(fixture, { name: "ended-25h" })).json(),
    );
    await endedAgo(fixture, recent.enrollmentId, "23 hours");
    await endedAgo(fixture, old.enrollmentId, "25 hours");
    await withPgTransaction(
      fixture.runtimePgDatabase,
      (transaction) => sweepExecutionRetention(transaction),
    );
    const listed = await get(fixture, "/v1/worker-enrollments?limit=100");
    assertEquals(listed.status, 200);
    const ids = ((await listed.json()) as { items: { enrollmentId: string }[] })
      .items.map((item) => item.enrollmentId);
    assert(ids.includes(recent.enrollmentId), "the 23 h setup is listed");
    assert(!ids.includes(old.enrollmentId), "the 25 h setup is not listed");
    const read = await get(
      fixture,
      `/v1/worker-enrollments/${old.enrollmentId}`,
    );
    assertEquals(read.status, 200);
    assertEquals(((await read.json()) as { state: string }).state, "expired");
    const reissued = await post(
      fixture,
      `/v1/worker-enrollments/${old.enrollmentId}/replacements`,
    );
    await reissued.body?.cancel();
    assertEquals(reissued.status, 201);
  }));

test("every new command says which release it installs, asked after the write", () => {
  const committedAtLookup: number[] = [];
  let committed = () => Promise.resolve(0);
  return withWorkerFixture(async (fixture) => {
    committed = async () => {
      const { rows } = await fixture.pgDatabase.query<{ total: number }>(
        `select count(*)::int as total from bakery.worker_enrollments
         where organization_id = $1`,
        [fixture.organizationId],
      );
      return rows[0]!.total;
    };
    const enrolled = contractSchemas.WorkerEnrollment.parse(
      await (await enrollWorker(fixture, { name: "release-named" })).json(),
    );
    assertEquals(committedAtLookup, [1]);
    const reissued = await post(
      fixture,
      `/v1/worker-enrollments/${enrolled.enrollmentId}/replacements`,
    );
    assertEquals(reissued.status, 201);
    const repaired = await startRepair(
      fixture,
      await revokedHost(fixture, "release-repair"),
    );
    for (
      const command of [
        enrolled,
        contractSchemas.WorkerEnrollment.parse(await reissued.json()),
        repaired,
      ]
    ) {
      assertEquals(command.workerReleaseState, "published");
      assertEquals(command.workerRelease, "1.2.3");
    }
  }, {
    workerReleases: async () => {
      committedAtLookup.push(await committed());
      return { workerReleaseState: "published", workerRelease: "1.2.3" };
    },
  });
});
