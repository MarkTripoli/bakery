import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { withPgTransaction } from "@bakery/persistence/postgres";
import { recordAttempt } from "../../apps/server/src/modules/evaluations/store.ts";
import { scoreEvaluationBatch } from "../../apps/server/src/modules/evaluations/scoring-workflow.ts";
import {
  fundedModelPolicy,
  seedProviderPricingSnapshot,
} from "../helpers/funded-model-job.ts";
import { registeredWorkerActionInputSchema } from "../../packages/contracts/src/contracts.ts";
import {
  billedScorerAgent,
  call,
  type Fixture,
  type Json,
  MODEL_SCORER_CONFIG,
  ok,
  results,
  SCORER_BILLING,
  world,
} from "../helpers/evaluation-corpus.ts";

const DISPATCH = { budgetPolicy: fundedModelPolicy };

async function fundedBatch(fixture: Fixture, budgetLimitUsd: string) {
  const w = await world(fixture);
  await seedProviderPricingSnapshot(fixture.pgDatabase, {
    billing: SCORER_BILLING,
  });
  const batch = await ok(
    await call(fixture, "POST", "/v1/evaluation-batches", {
      body: {
        datasetId: w.dataset.id,
        candidate: {
          kind: "agentVersion",
          id: crypto.randomUUID(),
          version: 2,
        },
        scorerIds: [w.schema.id, w.rubric.id],
        budgetLimitUsd,
      },
    }),
    201,
  );
  await ok(
    await call(fixture, "POST", "/v1/evaluation-batches/" + batch.id + "/run", {
      body: {},
    }),
  );
  const score = () =>
    scoreEvaluationBatch(
      fixture.pgDatabase,
      {
        organizationId: fixture.organizationId,
        batchId: String(batch.id),
      },
      undefined,
      DISPATCH,
    );
  return { w, batch, score };
}

type ScoreJob = {
  action: string;
  input: Json;
  agent_version_id: string;
  harness: string;
  reserved: boolean;
  intent_usd: string;
  run_limit_usd: string;
};

async function scoreJobs(fixture: Fixture, batchId: unknown) {
  const found = await fixture.pgDatabase.query<ScoreJob>(
    `select j.action, j.input, j.agent_version_id::text,
            j.agent_config->>'harness' as harness,
            j.installation_reservation_id is not null as reserved,
            i.reserved_usd::text as intent_usd,
            r.budget_limit_usd::text as run_limit_usd
       from bakery.evaluation_batches b
       join bakery.workflow_runs r
         on r.organization_id = b.organization_id and r.id = b.run_id
       join bakery.run_steps s
         on s.organization_id = r.organization_id and s.run_id = r.id
       join bakery.jobs j
         on j.organization_id = s.organization_id and j.run_step_id = s.id
       left join bakery.budget_action_intents i
         on i.organization_id = s.organization_id and i.run_step_id = s.id
      where b.organization_id = $1 and b.id = $2
      order by j.input->>'evaluationResultId'`,
    [fixture.organizationId, batchId],
  );
  return found.rows;
}

test("a funded run sends each candidate model result to one billed evaluation.score job and settles from its attempts", () =>
  withWorkerFixture(async (fixture) => {
    const { w, batch, score } = await fundedBatch(fixture, "1");
    await score();
    await score();
    const modelRows = (await results(fixture, batch.id)).filter((r) =>
      r.scorerId === w.rubric.id
    );
    assertEquals(modelRows.map((r) => r.state), ["missing", "missing"]);
    const jobs = await scoreJobs(fixture, batch.id);
    assertEquals(
      jobs.map((j) => [
        j.action,
        j.agent_version_id,
        j.harness,
        j.reserved,
        Number(j.intent_usd),
        Number(j.run_limit_usd),
        j.input.rubric,
      ]),
      [0, 1].map(() => [
        "evaluation.score",
        (w.rubric.config as Json).agentVersionId,
        MODEL_SCORER_CONFIG.harness,
        true,
        SCORER_BILLING.maxUsdReservation,
        1,
        MODEL_SCORER_CONFIG.rubric,
      ]),
    );
    assertEquals(
      jobs.map((j) => j.input.evaluationResultId).sort(),
      modelRows.map((r) => r.id).sort(),
    );
    const running = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    assertEquals(running.state, "running");
    for (const row of modelRows) {
      await withPgTransaction(
        fixture.pgDatabase,
        (tx) =>
          recordAttempt(tx, fixture.organizationId, String(row.id), {
            deliveryKey: crypto.randomUUID(),
            state: "passed",
            reason: null,
            score: 1,
            startedAt: new Date(),
            endedAt: new Date(),
          }),
      );
    }
    const settled = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    assertEquals(
      ["completed", "completed_with_errors"].includes(String(settled.state)),
      true,
      String(settled.state),
    );
    assertEquals((settled.report as Json).unrun, 0);
    const run = await fixture.pgDatabase.query<{ status: string }>(
      `select r.status from bakery.workflow_runs r
         join bakery.evaluation_batches b
           on b.organization_id = r.organization_id and b.run_id = r.id
        where b.organization_id = $1 and b.id = $2`,
      [fixture.organizationId, batch.id],
    );
    assertEquals(run.rows.map((r) => r.status), ["completed"]);
  }));

test("a model result the run budget cannot cover is an error with the refusal, and no job is queued", () =>
  withWorkerFixture(async (fixture) => {
    const { w, batch, score } = await fundedBatch(fixture, "0.05");
    await score();
    const modelRows = (await results(fixture, batch.id)).filter((r) =>
      r.scorerId === w.rubric.id
    );
    assertEquals(modelRows.map((r) => r.state), ["error", "error"]);
    for (const row of modelRows) {
      assertEquals(
        String(row.reason).startsWith(
          "The model scoring budget refused this result:",
        ),
        true,
        String(row.reason),
      );
    }
    assertEquals(await scoreJobs(fixture, batch.id), []);
  }));

test("without a usable budget policy a model result is still skipped, never sent unbilled", () =>
  withWorkerFixture(async (fixture) => {
    const { w, batch } = await fundedBatch(fixture, "1");
    await scoreEvaluationBatch(fixture.pgDatabase, {
      organizationId: fixture.organizationId,
      batchId: String(batch.id),
    });
    const modelRows = (await results(fixture, batch.id)).filter((r) =>
      r.scorerId === w.rubric.id
    );
    assertEquals(modelRows.map((r) => r.state), ["skipped", "skipped"]);
    assertEquals(await scoreJobs(fixture, batch.id), []);
  }));

test("a present but unusable budget policy also leaves a model result skipped, never sent unbilled", () =>
  withWorkerFixture(async (fixture) => {
    const { w, batch } = await fundedBatch(fixture, "1");
    await scoreEvaluationBatch(
      fixture.pgDatabase,
      {
        organizationId: fixture.organizationId,
        batchId: String(batch.id),
      },
      undefined,
      {
        budgetPolicy: { ...fundedModelPolicy, reservationTtlSeconds: 0 },
      },
    );
    const modelRows = (await results(fixture, batch.id)).filter((r) =>
      r.scorerId === w.rubric.id
    );
    assertEquals(modelRows.map((r) => r.state), ["skipped", "skipped"]);
    assertEquals(await scoreJobs(fixture, batch.id), []);
  }));

test("without spend limits a model scorer with no billing is queued unfunded and names its model", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const agentVersionId = await billedScorerAgent(fixture);
    await fixture.pgDatabase.query(
      `update bakery.agent_versions set config = config - 'billing'
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, agentVersionId],
    );
    await fixture.pgDatabase.query(
      "delete from bakery.organization_spend_settings where organization_id = $1",
      [fixture.organizationId],
    );
    const rubric = await ok(
      await call(fixture, "POST", "/v1/evaluation-definitions", {
        body: {
          slug: "unbilled",
          revision: 1,
          evaluatorType: "model",
          config: { ...MODEL_SCORER_CONFIG, agentVersionId },
        },
      }),
      201,
    );
    const batch = await ok(
      await call(fixture, "POST", "/v1/evaluation-batches", {
        body: {
          datasetId: w.dataset.id,
          candidate: {
            kind: "agentVersion",
            id: crypto.randomUUID(),
            version: 2,
          },
          scorerIds: [rubric.id],
        },
      }),
      201,
    );
    await ok(
      await call(
        fixture,
        "POST",
        "/v1/evaluation-batches/" + batch.id + "/run",
        { body: {} },
      ),
    );
    await scoreEvaluationBatch(fixture.pgDatabase, {
      organizationId: fixture.organizationId,
      batchId: String(batch.id),
    });
    const jobs = await scoreJobs(fixture, batch.id);
    assertEquals(
      jobs.map((j) => [j.reserved, j.intent_usd, j.input.model]),
      [0, 1].map(() => [false, null, MODEL_SCORER_CONFIG.model]),
    );
    const schema = registeredWorkerActionInputSchema("evaluation.score");
    for (const job of jobs) {
      const { repositoryProfile: _, ...input } = job.input;
      assertEquals(schema.safeParse(input).success, true);
    }
  }));
