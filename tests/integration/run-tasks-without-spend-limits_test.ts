import { assert, assertEquals } from "@std/assert";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import {
  admitPresetRun,
  apiCall,
  createCodingAgent,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  seedPresetRepository,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";
import { enforceSpendLimits } from "../helpers/spend-limits.ts";

type Availability = {
  status: string;
  reasons: string[];
  minimumBudgetLimitUsd: string | null;
};

async function unbilledRepository(fixture: WorkerFixture) {
  const agent = await createCodingAgent(
    fixture,
    fixture,
    `no-billing-${crypto.randomUUID().slice(0, 8)}`,
    { harness: "codex" },
  );
  const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
    agentVersionId: agent,
  });
  await fixture.pgDatabase.query(
    "delete from bakery.organization_spend_settings where organization_id = $1",
    [fixture.organizationId],
  );
  return repository;
}

async function codingAvailability(
  fixture: WorkerFixture,
  repositoryId: string,
): Promise<Availability> {
  const page = await expectJson<
    { items: { id: string; availability: Availability }[] }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/workflow-presets?repositoryId=${repositoryId}`,
    ),
    200,
  );
  return page.items.find((item) => item.id === "fixed-coding")!.availability;
}

async function admittedRun(fixture: WorkerFixture) {
  const repository = await unbilledRepository(fixture);
  assertEquals(
    await codingAvailability(fixture, repository.repositoryId),
    { status: "ready", reasons: [], minimumBudgetLimitUsd: "0" },
  );
  const task = await createPresetTask(fixture, fixture, repository);
  const run = await expectJson<{ id: string; workflowVersionId: string }>(
    await startPresetRun(fixture, fixture, task, repository),
    201,
  );
  return await admitPresetRun(fixture.pgDatabase, fixture, run);
}

async function claimImplement(fixture: WorkerFixture): Promise<Response> {
  const worker = await registeredWorker(fixture, {
    capabilities: workerFixtureCapabilities,
  });
  const claimKey = crypto.randomUUID();
  return await workerRequest(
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
}

Deno.test("spend limits off: an agent with no billing and no price passes preflight and its job is claimed", () =>
  withWorkerFixture(async (fixture) => {
    const admitted = await admittedRun(fixture);
    const response = await claimImplement(fixture);
    assertEquals(response.status, 200, await response.clone().text());
    const assignment = await response.json() as Record<string, unknown>;
    assertEquals(assignment.jobId, admitted.implementJobId);
    assertEquals(assignment.billing, null);
    assertEquals(assignment.installationReservationId, null);
    const reservations = await fixture.pgDatabase.query<{ count: string }>(
      `select count(*)::text as count from bakery.budget_reservations
        where organization_id = $1`,
      [fixture.organizationId],
    );
    assertEquals(reservations.rows[0]?.count, "0");
  }));

Deno.test("spend limits on: an agent with no billing is refused at preflight and run start", () =>
  withWorkerFixture(async (fixture) => {
    const repository = await unbilledRepository(fixture);
    await enforceSpendLimits(fixture.pgDatabase, fixture.organizationId);
    const availability = await codingAvailability(
      fixture,
      repository.repositoryId,
    );
    assertEquals(availability.reasons, ["coding_agent_unbilled"]);
    const task = await createPresetTask(fixture, fixture, repository);
    const refused = await startPresetRun(fixture, fixture, task, repository);
    assertEquals(refused.status, 409, await refused.clone().text());
    await refused.body?.cancel();
  }, { env: presetBudgetEnv }));

Deno.test("spend limits turned on before the claim: the unfunded job is not leased", () =>
  withWorkerFixture(async (fixture) => {
    const admitted = await admittedRun(fixture);
    await enforceSpendLimits(fixture.pgDatabase, fixture.organizationId);
    const response = await claimImplement(fixture);
    assertEquals(response.status, 204);
    const job = await fixture.pgDatabase.query<{ status: string }>(
      `select status from bakery.jobs
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, admitted.implementJobId],
    );
    assert(job.rows[0]?.status === "failed");
  }));

Deno.test("an admin reads the spend setting, turns it on and off, and a stale version is refused", () =>
  withWorkerFixture(async (fixture) => {
    const repository = await unbilledRepository(fixture);
    const read = async () =>
      await expectJson<{ enforceLimits: boolean; version: number }>(
        await apiCall(fixture, fixture, "GET", "/v1/spend-settings"),
        200,
      );
    const save = (enforceLimits: boolean, version?: number) =>
      apiCall(fixture, fixture, "PUT", "/v1/spend-settings", {
        body: { enforceLimits },
        headers: version === undefined ? {} : { "if-match": `"${version}"` },
      });
    assertEquals(await read(), { enforceLimits: false, version: 0 });
    assertEquals(
      await expectJson(await save(true), 200),
      { enforceLimits: true, version: 1 },
    );
    assertEquals(await read(), { enforceLimits: true, version: 1 });
    assertEquals(
      (await codingAvailability(fixture, repository.repositoryId)).reasons,
      ["coding_agent_unbilled"],
    );
    const task = await createPresetTask(fixture, fixture, repository);
    const refused = await startPresetRun(fixture, fixture, task, repository);
    assertEquals(refused.status, 409, await refused.clone().text());
    await refused.body?.cancel();
    for (const [version, status] of [[undefined, 428], [7, 412]] as const) {
      const conflicted = await save(false, version);
      assertEquals(conflicted.status, status, await conflicted.clone().text());
      await conflicted.body?.cancel();
    }
    assertEquals(await read(), { enforceLimits: true, version: 1 });
    assertEquals(
      await expectJson(await save(false, 1), 200),
      { enforceLimits: false, version: 2 },
    );
    assertEquals(await read(), { enforceLimits: false, version: 2 });
    assertEquals(
      (await codingAvailability(fixture, repository.repositoryId)).status,
      "ready",
    );
    const audited = await fixture.pgDatabase.query<{ count: string }>(
      `select count(*)::text as count from bakery.audit_events
        where organization_id = $1 and operation = 'spendSettings.put'`,
      [fixture.organizationId],
    );
    assertEquals(audited.rows[0]?.count, "2");
  }, { env: presetBudgetEnv }));
