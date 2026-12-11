import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";
import {
  claimAssignment,
  postWorkerResult,
  resultBody,
  withWorkerFixture,
} from "../helpers/worker-execution/scenarios.ts";
import {
  admitWithoutBudget,
  seedAdmissibleRun,
} from "../helpers/funded-model-job.ts";
import { spendLimitsEnforced } from "../../packages/persistence/src/spend-limits.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import {
  type ProviderRunFigures,
  usageReceipt,
} from "../../apps/worker/src/measured-usage.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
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

test("spend limits off: an agent with no billing and no price passes preflight and its job is claimed", () =>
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

test("spend limits on: an agent with no billing is refused at preflight and run start", () =>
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

test("spend limits turned on before the claim: the unfunded job is not leased", () =>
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

test("an admin reads the spend setting, turns it on and off, and a stale version is refused", () =>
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
    const staleFirst = await save(true, 3);
    assertEquals(staleFirst.status, 412, await staleFirst.clone().text());
    await staleFirst.body?.cancel();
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

async function failWithUsage(
  fixture: WorkerFixture,
  figures: ProviderRunFigures,
) {
  const worker = await registeredWorker(fixture, {
    capabilities: workerFixtureCapabilities,
  });
  const assignment = await claimAssignment(fixture, worker);
  const response = await postWorkerResult(
    fixture,
    worker,
    assignment,
    {
      ...resultBody(assignment, {
        status: "failed",
        fault: {
          type: "about:blank",
          title: "Worker execution failed",
          status: 500,
          detail: "usage test",
          code: "USAGE_TEST_FAILURE",
          requestId: crypto.randomUUID(),
          retryable: true,
        },
      }),
      usage: usageReceipt(
        assignment as unknown as JobAssignment,
        figures,
        `call-${assignment.attemptId}`,
        new Date(),
      ),
    },
    crypto.randomUUID(),
  );
  assertEquals(response.status, 200, await response.clone().text());
  await response.body?.cancel();
  const recorded = await fixture.pgDatabase.query(
    `select usage.budget_reservation_id, usage.model, usage.billing_type,
            usage.input_tokens::text as input_tokens,
            usage.cost_usd::numeric(12, 2)::text as cost_usd, job.status
       from bakery.usage_records as usage
       join bakery.job_attempts as attempt on attempt.id = usage.attempt_id
       join bakery.jobs as job on job.id = attempt.job_id
      where usage.organization_id = $1 and usage.attempt_id = $2`,
    [fixture.organizationId, assignment.attemptId],
  );
  return recorded.rows;
}

test("spend limits off: usage of an agent with no billing is recorded with no reservation", () =>
  withWorkerFixture(async (fixture) => {
    await admittedRun(fixture);
    assertEquals(
      await failWithUsage(fixture, {
        model: "gpt-test",
        inputTokens: 5,
        outputTokens: 7,
        costUsd: null,
      }),
      [{
        budget_reservation_id: null,
        model: "gpt-test",
        billing_type: "subscription",
        input_tokens: "5",
        cost_usd: null,
        status: "failed",
      }],
    );
  }));

test("spend limits off: usage of a billed agent is recorded with no reservation", () =>
  withWorkerFixture(async (fixture) => {
    const run = await seedAdmissibleRun(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    await fixture.pgDatabase.query(
      "delete from bakery.organization_spend_settings where organization_id = $1",
      [fixture.organizationId],
    );
    await admitWithoutBudget(fixture.pgDatabase, run, { maxAttempts: 3 });
    assertEquals(
      await failWithUsage(fixture, {
        inputTokens: 11,
        outputTokens: 1,
        costUsd: 0.25,
      }),
      [{
        budget_reservation_id: null,
        model: run.billing!.model,
        billing_type: "api",
        input_tokens: "11",
        cost_usd: "0.25",
        status: "queued",
      }],
    );
    const report = await expectJson<{ unverifiedCostUsd: string }>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        "/v1/usage?from=2000-01-01T00%3A00%3A00.000Z&to=2100-01-01T00%3A00%3A00.000Z",
      ),
      200,
    );
    assertEquals(report.unverifiedCostUsd, "0.25");
  }));

test("turning spend limits on waits for a transaction that already read them", () =>
  withWorkerFixture(async (fixture) => {
    const order: string[] = [];
    let saving: Promise<Response> | undefined;
    await withPgTransaction(fixture.pgDatabase, async (transaction) => {
      assertEquals(
        await spendLimitsEnforced(transaction, fixture.organizationId),
        false,
      );
      saving = apiCall(fixture, fixture, "PUT", "/v1/spend-settings", {
        body: { enforceLimits: true },
      }).then((response) => {
        order.push("saved");
        return response;
      });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      order.push("reader committing");
    });
    await expectJson(await saving!, 200);
    assertEquals(order, ["reader committing", "saved"]);
  }, { env: presetBudgetEnv }));
