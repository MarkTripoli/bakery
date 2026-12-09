/**
 * #41 against Postgres and the real routes. AC1: a batch pins exact versions,
 * so the same pins give the same digest and a loose pin is refused. AC2: an
 * optional model scorer that never ran neither blocks the release gate nor
 * stands in for a required check, and a deterministic check cannot be made
 * optional. AC3: the corpus report keeps unknown and unrun apart from zero, a
 * duplicate completion is one attempt, and an interrupted result that recovers
 * is counted once.
 */

import { assertEquals } from "@std/assert";
import { withPgTransaction } from "@bakery/persistence/postgres";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { seedEligibleJob } from "../helpers/worker-execution.ts";
import { recordAttempt } from "../../apps/server/src/modules/evaluations/store.ts";
import { createEvaluationScoringWorkflow } from "../../apps/server/src/modules/evaluations/scoring-workflow.ts";
import { OutboxEventRecordSchema } from "../../apps/server/src/platform/outbox-types.ts";
import { toEngineEvent } from "../../apps/server/src/platform/outbox-events.ts";
import { ScopedOrganizationBlobStore } from "../../apps/server/src/modules/catalog/blob-store.ts";
import type { SkillFileStoreOperations } from "../../apps/server/src/modules/catalog/storage.ts";
import { commitArtifactVersion } from "../../apps/server/src/modules/knowledge/persistence.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import {
  billedScorerAgent,
  definition,
  MODEL_SCORER_CONFIG,
  modelScorerConfig,
  runBatch,
  scoreInBackground,
} from "../helpers/evaluation-corpus.ts";
import { enforceSpendLimits } from "../helpers/spend-limits.ts";

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];
type Json = Record<string, unknown>;

function call(
  fixture: Fixture,
  method: string,
  path: string,
  options: { body?: unknown; ifMatch?: number; organizationId?: string } = {},
): Promise<Response> {
  return Promise.resolve(fixture.app.fetch(
    new Request(fixture.config.publicBaseUrl + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.config.publicBaseUrl,
        "Bakery-Organization-Id": options.organizationId ??
          fixture.organizationId,
        Cookie: fixture.adminCookie,
        ...(method === "GET" ? {} : { "Idempotency-Key": crypto.randomUUID() }),
        ...(options.ifMatch === undefined
          ? {}
          : { "If-Match": '"' + options.ifMatch + '"' }),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    }),
  ));
}

async function ok(response: Response, status = 200): Promise<Json> {
  const text = await response.text();
  assertEquals(response.status, status, text);
  return JSON.parse(text) as Json;
}

/** A repository, an input artifact version, two cases, a dataset, two scorers. */
async function world(fixture: Fixture) {
  const db = fixture.pgDatabase;
  const job = await seedEligibleJob(
    db,
    fixture.organizationId,
    fixture.principalId,
  );
  const repositoryId = crypto.randomUUID();
  await db.query(
    `insert into bakery.repositories (id, organization_id, application_id,
       integration_connection_id, provider_repo_id, owner, name, default_branch)
     values ($1, $2, $3, $4, 'eval-44', 'acme', 'evals', 'main')`,
    [
      repositoryId,
      fixture.organizationId,
      job.applicationId,
      crypto.randomUUID(),
    ],
  );
  const artifactId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  await db.query(
    "insert into bakery.artifacts (id,organization_id,task_id,artifact_type,name) values ($1,$2,$3,'document','input')",
    [artifactId, fixture.organizationId, job.taskId],
  );
  await db.query(
    `insert into bakery.artifact_versions (id,organization_id,artifact_id,task_id,
       author_id,revision,content,sha256,size_bytes,media_type,retention_class)
     values ($1,$2,$3,$4,$5,1,$6,$7,2,'text/plain','evidence')`,
    [
      versionId,
      fixture.organizationId,
      artifactId,
      job.taskId,
      fixture.principalId,
      new TextEncoder().encode("hi"),
      "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4",
    ],
  );
  const cases = [];
  for (const name of ["first", "second"]) {
    cases.push(
      await ok(
        await call(fixture, "POST", "/v1/evaluation-cases", {
          body: {
            repositoryId,
            name,
            inputArtifactVersionId: versionId,
            expected: { ok: true },
          },
        }),
        201,
      ),
    );
  }
  const scorer = async (
    slug: string,
    revision = 1,
    evaluatorType = "deterministic",
  ) =>
    await ok(
      await call(fixture, "POST", "/v1/evaluation-definitions", {
        body: {
          slug,
          revision,
          evaluatorType,
          config: evaluatorType === "model"
            ? await modelScorerConfig(fixture)
            : { check: slug },
        },
      }),
      201,
    );
  const schema = await scorer("schema");
  const rubric = await scorer("rubric", 1, "model");
  const dataset = await ok(
    await call(fixture, "POST", "/v1/evaluation-datasets", {
      body: { name: "smoke", caseIds: cases.map((c) => c.id) },
    }),
    201,
  );
  return { cases, schema, rubric, dataset, scorer, versionId };
}

async function results(fixture: Fixture, batchId: unknown, state?: string) {
  const page = await ok(
    await call(
      fixture,
      "GET",
      "/v1/evaluation-batches/" + batchId + "/results" +
        (state ? "?state=" + state : ""),
    ),
  );
  return page.items as Json[];
}

function record(
  fixture: Fixture,
  resultId: unknown,
  state: string,
  score: number | null,
  deliveryKey = crypto.randomUUID(),
) {
  return withPgTransaction(
    fixture.pgDatabase,
    (tx) =>
      recordAttempt(tx, fixture.organizationId, String(resultId), {
        deliveryKey,
        state: state as "passed",
        reason: score === null ? "The checker failed: " + state : null,
        score,
        startedAt: new Date(),
        endedAt: new Date(),
      }),
  );
}

const PIN = {
  kind: "agentVersion",
  id: "6f1d2c3a-4b5e-4f60-8a71-92b3c4d5e6f7",
  version: 2,
};

function admitWith(
  fixture: Fixture,
  w: Awaited<ReturnType<typeof world>>,
  body: Json,
) {
  return call(fixture, "POST", "/v1/evaluation-batches", {
    body: { datasetId: w.dataset.id, candidate: PIN, ...body },
  });
}

Deno.test("AC1: a loose pin is refused, and the same pins give the same digest", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const scorerIds = [w.schema.id];
    for (
      const [candidate, reason] of [
        [{ kind: "agent", id: PIN.id, version: 1 }, "pin_kind_unknown"],
        [{ kind: "agentVersion", id: PIN.id }, "pin_version_required"],
        [{ kind: "agentVersion", id: "x", version: 1 }, "pin_id_invalid"],
        [{ ...PIN, latest: true }, "pin_unknown_field"],
      ] as const
    ) {
      const refused = await admitWith(fixture, w, { candidate, scorerIds });
      const text = await refused.text();
      assertEquals(refused.status, 422, text);
      assertEquals(text.includes(reason), true, text);
    }
    const first = await ok(await admitWith(fixture, w, { scorerIds }), 201);
    const again = await ok(await admitWith(fixture, w, { scorerIds }), 201);
    assertEquals(typeof first.pinDigest, "string");
    assertEquals(first.pinDigest, again.pinDigest, "same pins, same digest");
    const other = await ok(
      await admitWith(fixture, w, {
        scorerIds,
        candidate: { ...PIN, version: 3 },
      }),
      201,
    );
    assertEquals(other.pinDigest === first.pinDigest, false);
    const more = await ok(
      await admitWith(fixture, w, { scorerIds, repetitions: 2 }),
      201,
    );
    assertEquals(more.pinDigest === first.pinDigest, false);
    // The budget is not part of what is measured.
    const budgeted = await ok(
      await admitWith(fixture, w, { scorerIds, budgetLimitUsd: "5" }),
      201,
    );
    assertEquals(budgeted.pinDigest, first.pinDigest);
  }));

Deno.test("AC2: an optional model scorer that never ran neither blocks the gate nor replaces a required check", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    // A deterministic check is never optional; the scorer must be pinned.
    for (const optionalScorerIds of [[w.schema.id], [crypto.randomUUID()]]) {
      const refused = await admitWith(fixture, w, {
        scorerIds: [w.schema.id, w.rubric.id],
        budgetLimitUsd: "1",
        optionalScorerIds,
      });
      assertEquals(refused.status, 422, await refused.text());
    }
    const batch = await ok(
      await admitWith(fixture, w, {
        scorerIds: [w.schema.id, w.rubric.id],
        budgetLimitUsd: "1",
        optionalScorerIds: [w.rubric.id],
      }),
      201,
    );
    assertEquals(
      (batch.scorers as Json[]).map((s) => [s.evaluatorType, s.required]),
      [["deterministic", true], ["model", false]],
    );
    // Only the deterministic results are required: 2 cases x 1 scorer.
    assertEquals(batch.requiredCount, 2);
    assertEquals((batch.report as Json).total, 2);
    assertEquals((batch.optionalReport as Json).total, 2);
    assertEquals((batch.optionalReport as Json).unrun, 2);
    const rows = await results(fixture, batch.id);
    assertEquals(rows.length, 4);
    // The list returns the optional (sampled) results too, told apart by required.
    assertEquals(
      rows.map((r) => [r.scorerId === w.rubric.id, r.required]).sort(),
      [[false, true], [false, true], [true, false], [true, false]],
    );
    // The list can be asked for only the required or only the sampled results.
    const only = async (required: boolean) =>
      ((await ok(
        await call(
          fixture,
          "GET",
          "/v1/evaluation-batches/" + batch.id + "/results?required=" +
            required,
        ),
      )).items as Json[]).map((r) => r.scorerId === w.rubric.id);
    assertEquals(
      await only(true),
      [false, false],
      "only the deterministic check",
    );
    assertEquals(
      await only(false),
      [true, true],
      "only the sampled model scorer",
    );
    // The model scorer is unavailable: its results stay unscored with a reason.
    for (const row of rows) {
      if (row.scorerId === w.rubric.id) {
        await record(fixture, row.id, "unscored", null);
      } else await record(fixture, row.id, "passed", 1);
    }
    const read = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    assertEquals([read.state, (read.gate as Json).decision], [
      "completed",
      "met",
    ]);
    assertEquals((read.report as Json).passed, 2);
    const optional = read.optionalReport as Json;
    assertEquals([optional.attempted, optional.passed, optional.unknown], [
      2,
      0,
      2,
    ]);
    assertEquals(
      optional.passedOfAttempted,
      0,
      "measured nothing passed: a real zero, not unknown",
    );
    // A required model scorer that is unavailable keeps the gate from judging.
    const strict = await ok(
      await admitWith(fixture, w, {
        scorerIds: [w.schema.id, w.rubric.id],
        budgetLimitUsd: "1",
      }),
      201,
    );
    for (const row of await results(fixture, strict.id)) {
      if (row.scorerId === w.rubric.id) {
        await record(fixture, row.id, "unscored", null);
      } else await record(fixture, row.id, "passed", 1);
    }
    const judged = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + strict.id),
    );
    assertEquals((judged.gate as Json).decision, "cannot_be_judged");
  }));

Deno.test("AC3: unknown and unrun stay apart from zero, a duplicate completion is one attempt, and a recovery is counted once", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const batch = await ok(
      await admitWith(fixture, w, { scorerIds: [w.schema.id], repetitions: 2 }),
      201,
    );
    const rows = await results(fixture, batch.id);
    assertEquals(rows.length, 4);
    // Nothing attempted: no share, not zero.
    let report = batch.report as Json;
    assertEquals([report.total, report.attempted, report.unrun], [4, 0, 4]);
    assertEquals(report.passedOfAttempted, null);
    assertEquals(report.recoveredOfInterrupted, null);

    // One duplicate delivery adds nothing.
    const key = crypto.randomUUID();
    assertEquals(
      await record(fixture, rows[0].id, "passed", 1, key),
      "recorded",
    );
    assertEquals(
      await record(fixture, rows[0].id, "passed", 1, key),
      "duplicate",
    );
    // One result is interrupted and then recovers.
    assertEquals(
      await record(fixture, rows[1].id, "interrupted", null),
      "recorded",
    );
    let read = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    report = read.report as Json;
    assertEquals(
      [report.attempted, report.passed, report.unknown, report.unrun],
      [2, 1, 1, 2],
    );
    assertEquals([report.interrupted, report.recovered], [1, 0]);
    // An interrupted attempt leaves its result an error with the reason.
    const interrupted = (await results(fixture, batch.id, "error"))[0];
    assertEquals(interrupted.id, rows[1].id);
    assertEquals(await record(fixture, rows[1].id, "failed", 0), "recorded");
    // A third result fails outright.
    assertEquals(await record(fixture, rows[2].id, "failed", 0), "recorded");
    read = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    report = read.report as Json;
    assertEquals(
      [
        report.attempted,
        report.passed,
        report.failed,
        report.unknown,
        report.unrun,
      ],
      [3, 1, 2, 0, 1],
    );
    assertEquals([report.interrupted, report.recovered], [1, 1]);
    assertEquals(report.recoveredOfInterrupted, 1);
    assertEquals(report.passedOfAttempted, 1 / 3);
    assertEquals(report.failedOfAttempted, 2 / 3);
    const attempts = await ok(
      await call(
        fixture,
        "GET",
        "/v1/evaluation-results/" + rows[1].id + "/attempts",
      ),
    );
    assertEquals((attempts.items as Json[]).map((a) => a.state), [
      "interrupted",
      "failed",
    ]);
  }));

Deno.test("AC3: a model attempt that ends with no ledger receipt is an unknown cost, never free, and a duplicate completion is one record", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const batch = await ok(
      await admitWith(fixture, w, {
        scorerIds: [w.schema.id, w.rubric.id],
        budgetLimitUsd: "0.10",
      }),
      201,
    );
    assertEquals(batch.budget, {
      limitUsd: "0.100000",
      settledUsd: "0.000000",
      estimatedUsd: "0.000000",
      unknownCount: 0,
      status: "within",
      blocksNewAttempts: false,
      oldestUnknownAt: null,
    });
    const rows = await results(fixture, batch.id);
    const model = rows.filter((r) => r.scorerId === w.rubric.id);
    const check = rows.find((r) => r.scorerId === w.schema.id)!;
    // The deterministic check costs nothing: it is not in the budget at all.
    await record(fixture, check.id, "passed", 1);
    let read = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    assertEquals((read.budget as Json).unknownCount, 0);
    assertEquals((read.budget as Json).status, "within");
    // The provider failed before any receipt: the attempt costs an unknown
    // amount. The same delivery twice is still one attempt, so one unknown.
    const key = crypto.randomUUID();
    assertEquals(
      await record(fixture, model[0].id, "error", null, key),
      "recorded",
    );
    assertEquals(
      await record(fixture, model[0].id, "error", null, key),
      "duplicate",
    );
    read = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    const unsettled = read.budget as Json;
    assertEquals(typeof unsettled.oldestUnknownAt, "string");
    assertEquals({ ...unsettled, oldestUnknownAt: null }, {
      limitUsd: "0.100000",
      settledUsd: "0.000000",
      estimatedUsd: "0.000000",
      unknownCount: 1,
      status: "unsettled",
      blocksNewAttempts: true,
      oldestUnknownAt: null,
    });
    const attempts = await ok(
      await call(
        fixture,
        "GET",
        "/v1/evaluation-results/" + model[0].id + "/attempts",
      ),
    );
    assertEquals((attempts.items as Json[]).map((a) => a.usage), [
      { measurement: "unknown", costUsd: null },
    ]);
    const checkAttempts = await ok(
      await call(
        fixture,
        "GET",
        "/v1/evaluation-results/" + check.id + "/attempts",
      ),
    );
    assertEquals((checkAttempts.items as Json[]).map((a) => a.usage), [null]);
  }));

/** One provider call's ledger row for a delivery key: the key is the worker attempt id the ledger carries. */
function usageRow(
  fixture: Fixture,
  deliveryKey: string,
  measurement: "reported" | "estimated" | "unknown",
  costUsd: string | null,
) {
  const call = crypto.randomUUID();
  return fixture.pgDatabase.query(
    `insert into bakery.usage_records (organization_id, run_id, run_step_id,
       attempt_id, worker_host_id, worker_session_id, worker_session_generation,
       fence, result_event_id, usage_fact_id, canonical_digest, provider,
       billing_account_id, model, billing_type, cost_usd, measurement,
       provider_call_id, pricing_metadata_snapshot, dedupe_key, occurred_at,
       budget_reservation_id)
     values ($1, $2, $2, $3, $2, $2, 1, 1, $2, $4, 'digest', 'p', 'acct', 'm',
             'api', $5, $6, $4, 'snapshot', $4, now(), $2)`,
    [
      fixture.organizationId,
      crypto.randomUUID(),
      deliveryKey,
      call,
      costUsd,
      measurement,
    ],
  );
}

Deno.test("the budget counts attempts, not provider calls, and agrees with the attempts list", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const batch = await ok(
      await admitWith(fixture, w, {
        scorerIds: [w.rubric.id],
        budgetLimitUsd: "5.00",
      }),
      201,
    );
    const model = await results(fixture, batch.id);
    // One attempt made two calls and both are unknown; another made a
    // reported call and an unknown one. Each attempt is one unknown cost.
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await record(fixture, model[0].id, "error", null, first);
    await record(fixture, model[1].id, "error", null, second);
    await usageRow(fixture, first, "unknown", null);
    await usageRow(fixture, first, "unknown", null);
    await usageRow(fixture, second, "reported", "0.010000");
    await usageRow(fixture, second, "unknown", null);
    const read = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    const budget = read.budget as Json;
    assertEquals(budget.unknownCount, 2, "two attempts, four ledger rows");
    assertEquals(budget.status, "unsettled");
    let unknownAttempts = 0;
    for (const result of model) {
      const attempts = await ok(
        await call(
          fixture,
          "GET",
          "/v1/evaluation-results/" + result.id + "/attempts",
        ),
      );
      for (const attempt of attempts.items as Json[]) {
        assertEquals((attempt.usage as Json).measurement, "unknown");
        unknownAttempts++;
      }
    }
    assertEquals(
      budget.unknownCount,
      unknownAttempts,
      "the batch budget and the attempts list say the same thing",
    );
  }));

Deno.test("two pins that differ only in the case of the id are one pin with one digest", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const scorerIds = [w.schema.id];
    const lower = await ok(await admitWith(fixture, w, { scorerIds }), 201);
    const upper = await ok(
      await admitWith(fixture, w, {
        scorerIds,
        candidate: { ...PIN, id: PIN.id.toUpperCase() },
      }),
      201,
    );
    assertEquals(upper.pinDigest, lower.pinDigest);
    assertEquals(
      (upper.candidate as Json).id,
      PIN.id,
      "stored in one spelling",
    );
    const listed = await ok(
      await call(
        fixture,
        "GET",
        "/v1/evaluation-batches?pinDigest=" + lower.pinDigest,
      ),
    );
    assertEquals(
      (listed.items as Json[]).map((b) => b.id).sort(),
      [lower.id, upper.id].sort(),
    );
  }));

/** Each case x scorer with its verdict, in a fixed order: result ids are random, so listing order is not. */
const outcome = (rows: Json[]) =>
  rows.map((r) => [r.caseName, r.scorerId, r.state, r.reason, r.score])
    .sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);

Deno.test("AC1: a fixed corpus on the same pins gives the same outcomes and keeps the recorded output as its evidence", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const pass = await definition(fixture, "has-hi", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    const fail = await definition(fixture, "has-zz", "deterministic", {
      kind: "contains",
      config: { substring: "zz" },
    });
    const notACheck = await definition(
      fixture,
      "not-a-check",
      "deterministic",
      {
        check: "x",
      },
    );
    const scorerIds = [pass.id, fail.id, notACheck.id];
    const first = await ok(await admitWith(fixture, w, { scorerIds }), 201);
    const second = await ok(await admitWith(fixture, w, { scorerIds }), 201);
    assertEquals(first.pinDigest, second.pinDigest);

    const ran = await runBatch(fixture, first.id);
    // 2 cases x 3 scorers, each settled: pass, fail, and a config that is no check.
    const rows = await results(fixture, first.id);
    assertEquals(rows.length, 6);
    const by = (id: unknown) => rows.filter((r) => r.scorerId === id);
    assertEquals(by(pass.id).map((r) => [r.state, r.score]), [["passed", 1], [
      "passed",
      1,
    ]]);
    assertEquals(by(fail.id).map((r) => [r.state, r.score]), [["failed", 0], [
      "failed",
      0,
    ]]);
    assertEquals(by(notACheck.id).map((r) => [r.state, r.score]), [[
      "error",
      null,
    ], ["error", null]]);
    assertEquals(
      String(by(notACheck.id)[0].reason).startsWith(
        "The scorer config is not a check",
      ),
      true,
    );
    // The recorded output is the evidence of every result and every result has one attempt.
    assertEquals(
      rows.map((r) => r.outputArtifactVersionId),
      rows.map(() => w.versionId),
    );
    assertEquals(rows.map((r) => r.attemptCount), rows.map(() => 1));
    const report = ran.report as Json;
    assertEquals(
      [
        report.total,
        report.attempted,
        report.passed,
        report.failed,
        report.unknown,
        report.unrun,
      ],
      [6, 6, 2, 2, 2, 0],
    );
    assertEquals(ran.state, "completed_with_errors");
    assertEquals(
      (ran.gate as Json).decision,
      "cannot_be_judged",
      "an error is not a pass",
    );

    // The same corpus again, on another batch with the same pins: the same outcomes.
    await runBatch(fixture, second.id);
    assertEquals(outcome(await results(fixture, second.id)), outcome(rows));

    // A repeat settles nothing again: still one attempt each.
    await runBatch(fixture, first.id);
    assertEquals(
      (await results(fixture, first.id)).map((r) => r.attemptCount),
      rows.map(() => 1),
    );
  }));

Deno.test("AC2: a local run never replaces a check with an opinion: model and baseline results are skipped with a reason and stay unrun", () =>
  withWorkerFixture(async (fixture) => {
    await enforceSpendLimits(fixture.pgDatabase, fixture.organizationId);
    const w = await world(fixture);
    const check = await definition(fixture, "has-hi-2", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    // A required model scorer that cannot run keeps the gate from judging.
    const strict = await ok(
      await admitWith(fixture, w, {
        scorerIds: [check.id, w.rubric.id],
        budgetLimitUsd: "1",
      }),
      201,
    );
    let ran = await runBatch(fixture, strict.id);
    const rows = await results(fixture, strict.id);
    const model = rows.filter((r) => r.scorerId === w.rubric.id);
    assertEquals(model.map((r) => [r.state, r.attemptCount]), [["skipped", 0], [
      "skipped",
      0,
    ]]);
    assertEquals(
      String(model[0].reason).startsWith(
        "A local corpus run scores recorded outputs",
      ),
      true,
    );
    assertEquals(
      rows.filter((r) => r.scorerId === check.id).map((r) => r.state),
      ["passed", "passed"],
    );
    assertEquals((ran.gate as Json).decision, "cannot_be_judged");
    assertEquals(
      (ran.report as Json).unrun,
      2,
      "skipped is unrun, not unknown",
    );
    assertEquals((ran.report as Json).unknown, 0);

    // The same model scorer, optional: the required check decides, the opinion is reported apart.
    const loose = await ok(
      await admitWith(fixture, w, {
        scorerIds: [check.id, w.rubric.id],
        budgetLimitUsd: "1",
        optionalScorerIds: [w.rubric.id],
      }),
      201,
    );
    ran = await runBatch(fixture, loose.id);
    assertEquals([ran.state, (ran.gate as Json).decision], [
      "completed",
      "met",
    ]);
    const optional = ran.optionalReport as Json;
    assertEquals([optional.total, optional.attempted, optional.unrun], [
      2,
      0,
      2,
    ]);

    // A baseline has no recorded output to score: skipped, and the candidate is still judged.
    const compared = await ok(
      await admitWith(fixture, w, {
        scorerIds: [check.id],
        baseline: { ...PIN, version: 1 },
      }),
      201,
    );
    ran = await runBatch(fixture, compared.id);
    const baseline = (await results(fixture, compared.id)).filter((r) =>
      r.role === "baseline"
    );
    assertEquals(baseline.map((r) => [r.state, r.attemptCount]), [[
      "skipped",
      0,
    ], ["skipped", 0]]);
    assertEquals([ran.state, (ran.gate as Json).decision], [
      "completed",
      "met",
    ]);
  }));

Deno.test("AC3: a canceled batch is not run, and two runs at once settle each result once", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const check = await definition(fixture, "has-hi-3", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    const batch = await ok(
      await admitWith(fixture, w, { scorerIds: [check.id] }),
      201,
    );
    await ok(
      await call(
        fixture,
        "POST",
        "/v1/evaluation-batches/" + batch.id + "/run",
        {
          body: {},
        },
      ),
    );
    const both = await Promise.all([
      scoreInBackground(fixture, batch.id),
      scoreInBackground(fixture, batch.id),
    ]);
    assertEquals(
      both.map((b) => b.settled).sort(),
      [0, 2],
      "one execution settles both results, the other finds none left",
    );
    const rows = await results(fixture, batch.id);
    assertEquals(rows.map((r) => [r.state, r.attemptCount]), [["passed", 1], [
      "passed",
      1,
    ]]);
    const attempts = await ok(
      await call(
        fixture,
        "GET",
        "/v1/evaluation-results/" + rows[0].id + "/attempts",
      ),
    );
    assertEquals(
      (attempts.items as Json[]).length,
      1,
      "one attempt record, not two",
    );

    const stopped = await ok(
      await admitWith(fixture, w, { scorerIds: [check.id] }),
      201,
    );
    await ok(
      await call(
        fixture,
        "POST",
        "/v1/evaluation-batches/" + stopped.id + "/cancel",
        {
          body: {},
          ifMatch: Number(stopped.version),
        },
      ),
      200,
    );
    const refused = await call(
      fixture,
      "POST",
      "/v1/evaluation-batches/" + stopped.id + "/run",
      { body: {} },
    );
    assertEquals(refused.status, 409, await refused.text());
    const unknown = await call(
      fixture,
      "POST",
      "/v1/evaluation-batches/" + crypto.randomUUID() + "/run",
      { body: {} },
    );
    assertEquals(unknown.status, 404, await unknown.text());
  }));

Deno.test("AC1: runs are listed by the digest of what they measured, and the report adds up to the required results", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const check = await definition(fixture, "has-hi-4", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    const scorerIds = [check.id];
    const a = await ok(await admitWith(fixture, w, { scorerIds }), 201);
    const b = await ok(await admitWith(fixture, w, { scorerIds }), 201);
    const other = await ok(
      await admitWith(fixture, w, {
        scorerIds,
        candidate: { ...PIN, version: 9 },
      }),
      201,
    );
    const listed = async (digest: unknown) =>
      (await ok(
        await call(
          fixture,
          "GET",
          "/v1/evaluation-batches?pinDigest=" + digest,
        ),
      )).items as Json[];
    assertEquals(
      (await listed(a.pinDigest)).map((x) => x.id).sort(),
      [a.id, b.id].sort(),
      "the two runs of the same pins, and no other",
    );
    assertEquals((await listed(other.pinDigest)).map((x) => x.id), [other.id]);
    assertEquals((await listed("f".repeat(64))).length, 0);
    const refused = await call(
      fixture,
      "GET",
      "/v1/evaluation-batches?pinDigest=nope",
    );
    assertEquals(refused.status, 422, await refused.text());
    // The digest is stored: the same value comes back on a plain read.
    assertEquals(
      (await ok(await call(fixture, "GET", "/v1/evaluation-batches/" + a.id)))
        .pinDigest,
      a.pinDigest,
    );

    // The report adds up to the required results and maps onto the six counts.
    await runBatch(fixture, a.id);
    await record(fixture, (await results(fixture, b.id))[0].id, "error", null);
    for (const id of [a.id, b.id]) {
      const read = await ok(
        await call(fixture, "GET", "/v1/evaluation-batches/" + id),
      );
      const report = read.report as Json;
      const counts = read.counts as Json;
      assertEquals(
        Number(report.passed) + Number(report.failed) + Number(report.unknown) +
          Number(report.unrun),
        read.requiredCount,
      );
      assertEquals(report.total, read.requiredCount);
      assertEquals(report.passed, counts.passed);
      assertEquals(report.failed, counts.failed);
      assertEquals(
        report.unknown,
        Number(counts.error) + Number(counts.unscored),
      );
      assertEquals(
        report.unrun,
        Number(counts.missing) + Number(counts.canceled) +
          Number(counts.skipped),
      );
    }
  }));

/** An in-memory object store keyed the way the real one is, so a blob-backed version can be read back. */
function memoryObjectStore(): SkillFileStoreOperations {
  const objects = new Map<string, Uint8Array>();
  return {
    putIfAbsent(key, content) {
      if (!objects.has(key)) objects.set(key, content);
      return Promise.resolve();
    },
    read(key) {
      const found = objects.get(key);
      return found
        ? Promise.resolve(found)
        : Promise.reject(new Error("missing object"));
    },
    recover() {
      return Promise.resolve();
    },
    readRange(key, _expectedSize, offset, length) {
      const found = objects.get(key);
      if (!found) return Promise.reject(new Error("SKILL_FILE_NOT_FOUND"));
      return Promise.resolve(found.slice(offset, offset + length));
    },
    stat(key) {
      const found = objects.get(key);
      return Promise.resolve(found ? { sizeBytes: found.byteLength } : null);
    },
  };
}

/** A new artifact whose second version names a blob, as an upload is stored since #520. */
async function blobBackedVersion(
  fixture: Fixture,
  store: ScopedOrganizationBlobStore,
  content: Uint8Array,
): Promise<string> {
  const db = fixture.pgDatabase;
  const job = await seedEligibleJob(
    db,
    fixture.organizationId,
    fixture.principalId,
  );
  const artifactId = crypto.randomUUID();
  const seedId = crypto.randomUUID();
  const seed = new TextEncoder().encode("seed");
  await db.query(
    "insert into bakery.artifacts (id,organization_id,task_id,artifact_type,name) values ($1,$2,$3,'document','blob output')",
    [artifactId, fixture.organizationId, job.taskId],
  );
  await db.query(
    `insert into bakery.artifact_versions (id,organization_id,artifact_id,task_id,
       author_id,revision,content,sha256,size_bytes,media_type,retention_class)
     values ($1,$2,$3,$4,$5,1,$6,$7,$8,'text/plain','evidence')`,
    [
      seedId,
      fixture.organizationId,
      artifactId,
      job.taskId,
      fixture.principalId,
      seed,
      await sha256Bytes(seed),
      seed.byteLength,
    ],
  );
  await db.query(
    "update bakery.artifacts set current_version_id = $1, revision = 2 where organization_id = $2 and id = $3",
    [seedId, fixture.organizationId, artifactId],
  );
  const parent = (await db.query<{ revision: number; version: number }>(
    "select revision, version from bakery.artifacts where organization_id = $1 and id = $2",
    [fixture.organizationId, artifactId],
  )).rows[0];
  const published = await withPgTransaction(
    db,
    async (transaction) =>
      await commitArtifactVersion(transaction, {
        blobStore: store,
        scope: {
          organizationId: fixture.organizationId,
          taskId: job.taskId,
          applicationId: crypto.randomUUID(),
          repositoryId: null,
          conversationId: null,
        },
        parent: {
          id: artifactId,
          revision: parent.revision,
          version: parent.version,
          currentVersionId: seedId,
        },
        version: {
          parentVersionId: '"' + seedId + '"',
          runStepId: null,
          authorId: fixture.principalId,
          subjectHeadSha: null,
          subjectBaseSha: null,
          stepKey: null,
          metadata: {},
          content,
          sha256: await sha256Bytes(content),
          mediaType: "text/plain",
        },
        promotion: { kind: "human" },
      }),
  );
  return String(published.id);
}

Deno.test("a local run reads an inline, a blob-backed and a purged recorded output, and keeps a too-large one apart", () => {
  const objects = memoryObjectStore();
  return withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const blobs = new ScopedOrganizationBlobStore(objects);
    const enc = new TextEncoder();
    const inline = w.versionId;
    const blob = await blobBackedVersion(
      fixture,
      blobs,
      enc.encode("hi from a blob"),
    );
    const purged = await blobBackedVersion(
      fixture,
      blobs,
      enc.encode("hi, then removed"),
    );
    const huge = await blobBackedVersion(
      fixture,
      blobs,
      new Uint8Array(1024 * 1024 + 1).fill(104),
    );
    await fixture.pgDatabase.query(
      `update bakery.artifact_versions
          set content = null, blob_id = null, purged_at = now()
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, purged],
    );
    const repositoryId = (await fixture.pgDatabase.query<{ id: string }>(
      "select id from bakery.repositories where organization_id = $1 limit 1",
      [fixture.organizationId],
    )).rows[0].id;
    const caseIds: string[] = [];
    const names = {
      [inline]: "inline",
      [blob]: "blob",
      [purged]: "purged",
      [huge]: "huge",
    };
    for (const [versionId, name] of Object.entries(names)) {
      const made = await ok(
        await call(fixture, "POST", "/v1/evaluation-cases", {
          body: {
            repositoryId,
            name: "out-" + name,
            inputArtifactVersionId: versionId,
            expected: { ok: true },
          },
        }),
        201,
      );
      caseIds.push(String(made.id));
    }
    const dataset = await ok(
      await call(fixture, "POST", "/v1/evaluation-datasets", {
        body: { name: "outputs", caseIds },
      }),
      201,
    );
    const check = await definition(fixture, "has-hi-outputs", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    const batch = await ok(
      await admitWith(fixture, w, {
        datasetId: dataset.id,
        scorerIds: [check.id],
      }),
      201,
    );
    await runBatch(fixture, batch.id, blobs);
    const rows = await results(fixture, batch.id);
    const by = (name: string) =>
      rows.find((r) => r.caseName === "out-" + name)!;
    assertEquals(by("inline").state, "passed");
    assertEquals(
      by("blob").state,
      "passed",
      "a blob-backed output is read through the store",
    );
    assertEquals(by("purged").state, "error");
    assertEquals(
      String(by("purged").reason).startsWith(
        "The recorded output was removed by retention",
      ),
      true,
      "a purged version says so, not that it is too large",
    );
    assertEquals(by("huge").state, "error");
    assertEquals(String(by("huge").reason).includes("over the 1048576"), true);
  }, { skillFileStore: objects });
});

Deno.test("running a batch only admits its offline run; the background step scores it and completes the run", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const check = await definition(fixture, "has-hi-bg", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    const batch = await ok(
      await admitWith(fixture, w, { scorerIds: [check.id] }),
      201,
    );
    const admitted = await ok(
      await call(
        fixture,
        "POST",
        "/v1/evaluation-batches/" + batch.id + "/run",
        {
          body: {},
        },
      ),
    );
    assertEquals(typeof admitted.runId, "string");
    assertEquals(admitted.state, "queued");
    assertEquals(
      (await results(fixture, batch.id)).map((r) => [r.state, r.attemptCount]),
      [["missing", 0], ["missing", 0]],
      "the request scored nothing",
    );
    const runStatus = async () =>
      (await fixture.pgDatabase.query<{ status: string; step: string }>(
        `select r.status, s.status as step from bakery.workflow_runs r
           join bakery.run_steps s
             on s.organization_id = r.organization_id and s.run_id = r.id
          where r.organization_id = $1 and r.id = $2`,
        [fixture.organizationId, admitted.runId],
      )).rows;
    assertEquals(await runStatus(), [{ status: "running", step: "running" }]);
    const requested = await fixture.pgDatabase.query<{ payload: Json }>(
      `select payload from bakery.domain_events
        where organization_id = $1 and event_type = 'evaluation.batch.run_requested'
          and aggregate_id = $2`,
      [fixture.organizationId, batch.id],
    );
    assertEquals(requested.rows.map((r) => r.payload), [{ batchId: batch.id }]);

    const scored = await scoreInBackground(fixture, batch.id);
    assertEquals(scored.settled, 2);
    assertEquals(
      (await results(fixture, batch.id)).map((r) => [r.state, r.attemptCount]),
      [["passed", 1], ["passed", 1]],
    );
    assertEquals(await runStatus(), [{
      status: "completed",
      step: "completed",
    }]);
    const read = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    assertEquals(read.state, "completed");
  }));

Deno.test("a batch canceled after its run was admitted has nothing more settled by the background step", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const check = await definition(fixture, "has-hi-cancel", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    const batch = await ok(
      await admitWith(fixture, w, { scorerIds: [check.id] }),
      201,
    );
    const admitted = await ok(
      await call(
        fixture,
        "POST",
        "/v1/evaluation-batches/" + batch.id + "/run",
        {
          body: {},
        },
      ),
    );
    await ok(
      await call(
        fixture,
        "POST",
        "/v1/evaluation-batches/" + batch.id + "/cancel",
        { body: {}, ifMatch: Number(admitted.version) },
      ),
    );
    const scored = await scoreInBackground(fixture, batch.id);
    assertEquals(scored.settled, 0);
    assertEquals(
      (await results(fixture, batch.id)).map((r) => [r.state, r.attemptCount]),
      [["canceled", 0], ["canceled", 0]],
    );
    const attempts = await fixture.pgDatabase.query<{ n: number }>(
      `select count(*)::int as n from bakery.evaluation_attempts a
         join bakery.evaluation_results r
           on r.organization_id = a.organization_id and r.id = a.result_id
        where r.organization_id = $1 and r.batch_id = $2`,
      [fixture.organizationId, batch.id],
    );
    assertEquals(attempts.rows[0]?.n, 0);
  }));

Deno.test("a repeat run queues the scoring step again while the run is unsettled, and nothing once it is settled", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const check = await definition(fixture, "has-hi-again", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    const batch = await ok(
      await admitWith(fixture, w, { scorerIds: [check.id] }),
      201,
    );
    const runPath = "/v1/evaluation-batches/" + batch.id + "/run";
    const pendingRequests = async () =>
      (await fixture.pgDatabase.query<{ delivery_key: string }>(
        `select o.delivery_key from bakery.outbox o
           join bakery.domain_events e
             on e.organization_id = o.organization_id and e.id = o.event_id
          where o.organization_id = $1 and e.aggregate_id = $2
            and e.event_type = 'evaluation.batch.run_requested'
            and o.status = 'pending'`,
        [fixture.organizationId, batch.id],
      )).rows.map((r) => r.delivery_key);
    const admitted = await ok(
      await call(fixture, "POST", runPath, { body: {} }),
    );
    assertEquals(await pendingRequests(), [
      "evaluation-batch-run:" + admitted.runId,
    ]);
    await fixture.pgDatabase.query(
      `update bakery.outbox o set status = 'failed'
         from bakery.domain_events e
        where e.organization_id = o.organization_id and e.id = o.event_id
          and o.organization_id = $1 and e.aggregate_id = $2`,
      [fixture.organizationId, batch.id],
    );
    assertEquals(await pendingRequests(), []);

    const again = await ok(await call(fixture, "POST", runPath, { body: {} }));
    assertEquals(again.runId, admitted.runId, "no second run is admitted");
    const requeued = await pendingRequests();
    assertEquals(requeued.length, 1);
    assertEquals(
      requeued[0]?.startsWith("evaluation-batch-run:" + admitted.runId + ":"),
      true,
    );

    const scored = await scoreInBackground(fixture, batch.id);
    assertEquals(scored.settled, 2);
    const read = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    assertEquals(read.state, "completed");

    const settledRun = await ok(
      await call(fixture, "POST", runPath, { body: {} }),
    );
    assertEquals(settledRun.runId, admitted.runId);
    assertEquals(await pendingRequests(), requeued);
  }));

type ScoringHandler = (input: {
  event: { data: unknown };
  step: { run: (name: string, fn: () => Promise<unknown>) => Promise<unknown> };
}) => Promise<Json>;

function scoringHandlerFor(fixture: Fixture, stepNames: string[]) {
  let captured: ScoringHandler | null = null;
  const client = {
    createFunction(_config: unknown, handler: ScoringHandler) {
      captured = handler;
      return {};
    },
  };
  createEvaluationScoringWorkflow({
    client: client as never,
    database: fixture.pgDatabase,
  });
  const handler = captured as ScoringHandler | null;
  if (handler === null) throw new Error("scoring handler was not registered");
  return (data: unknown) =>
    handler({
      event: { data },
      step: {
        run: (name, fn) => {
          stepNames.push(name);
          return fn();
        },
      },
    });
}

async function runRequestedEvents(fixture: Fixture, batchId: unknown) {
  const rows = await fixture.pgDatabase.query(
    `select o.id, o.delivery_key as "deliveryKey", o.destination,
            e.id as "eventId", e.organization_id as "organizationId",
            e.organization_sequence::text as sequence,
            e.event_type as "eventType", e.schema_version as "schemaVersion",
            e.application_id as "applicationId",
            e.repository_id as "repositoryId", e.task_id as "taskId",
            e.conversation_id as "conversationId",
            e.aggregate_id as "aggregateId",
            e.aggregate_version as "aggregateVersion", e.payload,
            e.trace_id as "traceId", e.created_at as "createdAt"
       from bakery.outbox o
       join bakery.domain_events e on e.id = o.event_id
      where e.aggregate_id = $1
        and e.event_type = 'evaluation.batch.run_requested'
      order by e.created_at`,
    [String(batchId)],
  );
  return rows.rows.map((row) =>
    toEngineEvent(OutboxEventRecordSchema.parse(row))
  );
}

async function runStatus(fixture: Fixture, runId: unknown) {
  const run = await fixture.pgDatabase.query<{ status: string }>(
    "select status from bakery.workflow_runs where id = $1",
    [String(runId)],
  );
  return run.rows[0].status;
}

Deno.test("the outbox event for a batch run drives the scoring function until the batch and its run complete", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const check = await definition(fixture, "event-has-hi", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    const batch = await ok(
      await admitWith(fixture, w, { scorerIds: [check.id] }),
      201,
    );
    const admitted = await ok(
      await call(
        fixture,
        "POST",
        "/v1/evaluation-batches/" + batch.id + "/run",
        {
          body: {},
        },
      ),
    );
    const events = await runRequestedEvents(fixture, batch.id);
    assertEquals(events.length, 1);
    assertEquals(events[0].name, "bakery/evaluation.batch.run_requested.v1");
    const score = scoringHandlerFor(fixture, []);
    assertEquals((await score({ nonsense: true })).kind, "ignored");
    const outcome = await score(events[0].data);
    assertEquals(outcome.kind, "scored");
    assertEquals(outcome.settled, 2);
    assertEquals(await runStatus(fixture, admitted.runId), "completed");
    const read = await ok(
      await call(fixture, "GET", "/v1/evaluation-batches/" + batch.id),
    );
    assertEquals(read.state, "completed");
    assertEquals((await score(events[0].data)).settled, 0);
  }));

Deno.test("a batch with more missing results than one chunk holds is scored in two steps and completes", () =>
  withWorkerFixture(async (fixture) => {
    const w = await world(fixture);
    const check = await definition(fixture, "chunk-has-hi", "deterministic", {
      kind: "contains",
      config: { substring: "hi" },
    });
    const batch = await ok(
      await admitWith(fixture, w, { scorerIds: [check.id] }),
      201,
    );
    const admitted = await ok(
      await call(
        fixture,
        "POST",
        "/v1/evaluation-batches/" + batch.id + "/run",
        {
          body: {},
        },
      ),
    );
    await fixture.pgDatabase.query(
      `insert into bakery.evaluation_results
         (organization_id, batch_id, role, case_id, case_revision, ordinal,
          scorer_id, scorer_revision, repetition, required, state)
       select r.organization_id, r.batch_id, r.role, r.case_id,
              r.case_revision, r.ordinal, r.scorer_id, r.scorer_revision, g,
              r.required, 'missing'
         from (select * from bakery.evaluation_results
                where batch_id = $1 order by ordinal, id limit 1) r,
              generate_series(2, 2101) g`,
      [String(batch.id)],
    );
    const total = await fixture.pgDatabase.query<{ n: number }>(
      "select count(*)::int as n from bakery.evaluation_results where batch_id = $1",
      [String(batch.id)],
    );
    const [event] = await runRequestedEvents(fixture, batch.id);
    const stepNames: string[] = [];
    const outcome = await scoringHandlerFor(fixture, stepNames)(event.data);
    assertEquals(stepNames.length, 2);
    assertEquals(outcome.settled, total.rows[0].n);
    assertEquals(await runStatus(fixture, admitted.runId), "completed");
  }));

Deno.test("a model scorer pins its harness, model, rubric and pass score, and any other config is refused", () =>
  withWorkerFixture(async (fixture) => {
    const pinned = await modelScorerConfig(fixture);
    const create = (slug: string, config: unknown) =>
      call(fixture, "POST", "/v1/evaluation-definitions", {
        body: { slug, revision: 1, evaluatorType: "model", config },
      });
    const refuse = async (slug: string, config: unknown, reason: string) => {
      const refused = await create(slug, config);
      const text = await refused.text();
      assertEquals(refused.status, 422, slug + " " + text);
      assertEquals(text.includes(reason), true, text);
    };
    for (
      const [slug, config] of [
        ["no-config", {}],
        ["a-check", { check: "rubric" }],
        ["no-agent", MODEL_SCORER_CONFIG],
        ["no-model", { ...pinned, model: " " }],
        ["unknown-harness", { ...pinned, harness: "server" }],
        ["over-one", { ...pinned, passThreshold: 1.5 }],
        ["a-key", { ...pinned, apiKey: "sk-test" }],
      ] as const
    ) await refuse(slug, config, "model_scorer_config_invalid");
    const created = await ok(
      await create("pinned", { ...pinned, model: ` ${pinned.model} ` }),
      201,
    );
    assertEquals(created.config, pinned);
    assertEquals(
      (await definition(fixture, "a-check-scorer", "deterministic", {
        check: "free",
      })).evaluatorType,
      "deterministic",
    );
  }));

Deno.test("a model scorer is refused unless its agent version bills the same harness and model", () =>
  withWorkerFixture(async (fixture) => {
    const pinned = await modelScorerConfig(fixture);
    const refuse = async (slug: string, config: unknown, reason: string) => {
      const refused = await call(
        fixture,
        "POST",
        "/v1/evaluation-definitions",
        { body: { slug, revision: 1, evaluatorType: "model", config } },
      );
      const text = await refused.text();
      assertEquals(refused.status, 422, slug + " " + text);
      assertEquals(text.includes(reason), true, text);
    };
    await refuse(
      "unknown-agent",
      { ...pinned, agentVersionId: crypto.randomUUID() },
      "model_scorer_agent_not_found",
    );
    await refuse(
      "other-harness",
      { ...pinned, harness: "codex" },
      "model_scorer_agent_harness_mismatch",
    );
    await refuse(
      "other-model",
      { ...pinned, model: "claude-haiku-5-5" },
      "model_scorer_agent_model_mismatch",
    );
    const otherOrganizationId = crypto.randomUUID();
    await fixture.pgDatabase.query(
      "insert into bakery.organizations (id,name,slug,created_at,updated_at) values ($1,'Other',$2,now(),now())",
      [otherOrganizationId, `other-${otherOrganizationId}`],
    );
    await refuse(
      "other-organization",
      {
        ...pinned,
        agentVersionId: await billedScorerAgent({
          ...fixture,
          organizationId: otherOrganizationId,
        }),
      },
      "model_scorer_agent_not_found",
    );
    for (
      const table of ["agent_versions", "agent_definitions"]
    ) {
      await fixture.pgDatabase.query(
        `delete from bakery.${table} where organization_id = $1`,
        [otherOrganizationId],
      );
    }
    await fixture.pgDatabase.query(
      "delete from bakery.organizations where id = $1",
      [otherOrganizationId],
    );
    const disabled = await billedScorerAgent(fixture);
    await fixture.pgDatabase.query(
      `update bakery.agent_definitions set enabled = false
        where id = (select agent_id from bakery.agent_versions where id = $1)`,
      [disabled],
    );
    await refuse(
      "disabled-agent",
      { ...pinned, agentVersionId: disabled },
      "model_scorer_agent_disabled",
    );
    const malformed = await billedScorerAgent(fixture);
    await fixture.pgDatabase.query(
      `update bakery.agent_versions
        set config = config || '{"billing": {"model": 7}}'::jsonb
        where id = $1`,
      [malformed],
    );
    await refuse(
      "malformed-agent",
      { ...pinned, agentVersionId: malformed },
      "model_scorer_agent_invalid",
    );
    const codexAgent = await billedScorerAgent(fixture, "codex", "gpt-6.2-sol");
    await ok(
      await call(fixture, "POST", "/v1/evaluation-definitions", {
        body: {
          slug: "codex-scorer",
          revision: 1,
          evaluatorType: "model",
          config: {
            ...pinned,
            harness: "codex",
            model: "gpt-6.2-sol",
            agentVersionId: codexAgent,
          },
        },
      }),
      201,
    );
  }));

Deno.test("a batch with a model scorer needs a budget above zero", () =>
  withWorkerFixture(async (fixture) => {
    await enforceSpendLimits(fixture.pgDatabase, fixture.organizationId);
    const w = await world(fixture);
    const scorerIds = [w.schema.id, w.rubric.id];
    for (const budgetLimitUsd of [undefined, "0"]) {
      const refused = await admitWith(fixture, w, {
        scorerIds,
        ...(budgetLimitUsd === undefined ? {} : { budgetLimitUsd }),
      });
      const text = await refused.text();
      assertEquals(refused.status, 422, text);
      assertEquals(text.includes("model_scorer_budget_required"), true, text);
    }
    await ok(
      await admitWith(fixture, w, { scorerIds, budgetLimitUsd: "1" }),
      201,
    );
    await ok(await admitWith(fixture, w, { scorerIds: [w.schema.id] }), 201);
  }));
