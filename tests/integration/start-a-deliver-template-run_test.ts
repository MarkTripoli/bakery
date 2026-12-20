import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { WORKFLOW_PRESETS } from "../../packages/contracts/src/workflow-presets.ts";
import { presetRunInputs } from "../../apps/server/src/modules/work/workflow-presets.ts";
import { DELIVER_TEMPLATE_IDS } from "../../packages/contracts/src/deliver-templates.ts";
import { UNBUILT_PHASE_STOP_SENTENCE } from "../../packages/contracts/src/review-evidence.ts";
import {
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  seedFundedCodingAgent,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture as ExecutionFixture } from "../helpers/worker-execution.ts";
import {
  answer,
  claimAt,
  ONE_PHASE_PLAN,
  TWO_PHASE_PLAN,
} from "../helpers/claim-plan-step.ts";
import { onboardObserved } from "../helpers/review-repair/preset-integration-cases.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { readPlanHost } from "../../apps/server/src/modules/delivery/plan-host.ts";
import { presetBudgetPolicy } from "../helpers/fixed-coding-preset.ts";

type PresetsPage = {
  items: Array<{
    id: string;
    digest: string;
    definition: { name?: string; inputs?: Record<string, unknown> };
  }>;
};

const withFixture = <T>(work: Parameters<typeof withWorkerFixture<T>>[0]) =>
  withWorkerFixture(work, { env: presetBudgetEnv });

const MODEL_ACTIONS = [
  "harness.implement",
  "harness.repair",
  "review.independent",
  "agent.freeform",
] as const;

test("the preset read lists the Deliver templates after the coding presets, each with its whole definition (#429)", () =>
  withFixture(async (fixture) => {
    const page = await expectJson<PresetsPage>(
      await apiCall(fixture, fixture, "GET", "/v1/workflow-presets"),
      200,
    );
    assertEquals(page.items.map((item) => item.id), [
      "fixed-coding",
      "fixed-coding-reviewed",
      "deliver-oneshot",
      "deliver-lean",
      "deliver-full",
      "deliver-prd",
      "content-factory",
      "video-factory",
    ]);
    for (const item of page.items) {
      const preset = WORKFLOW_PRESETS.find((p) => p.id === item.id)!;
      assertEquals(item.digest, preset.digest);
      assertEquals(item.definition, JSON.parse(JSON.stringify(preset.spec)));
    }
    const deliver = page.items.filter((item) => item.id.startsWith("deliver-"));
    for (const item of deliver) {
      assertEquals(item.definition.name, item.id);
      assert(Object.hasOwn(item.definition.inputs ?? {}, "gates"), item.id);
    }
  }));

test("a Deliver run takes gates from the request; the plan sign-off is a Deliver template default, not a requirement on any workflow; other runs refuse gates (#429)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "gates");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    const gatesOf = async (runId: string) =>
      (await fixture.pgDatabase.query<{ gates: unknown }>(
        `select snapshot -> 'inputs' -> 'gates' as gates
           from bakery.workflow_runs
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, runId],
      )).rows[0].gates;
    const start = async (extra: Record<string, unknown>, title: string) => {
      const task = await createPresetTask(fixture, fixture, repository, {
        title,
      });
      return await startPresetRun(fixture, fixture, task, repository, {
        extra,
      });
    };

    const byDefault = await expectJson<{ id: string }>(
      await start({ presetId: "deliver-oneshot" }, "default gates"),
      201,
    );
    assertEquals(await gatesOf(byDefault.id), "plan");
    const ungated = await expectJson<{ id: string }>(
      await start({ presetId: "deliver-oneshot", gates: "none" }, "no gates"),
      201,
    );
    assertEquals(await gatesOf(ungated.id), "none");
    const gated = await expectJson<{ id: string }>(
      await start({ presetId: "deliver-lean", gates: "plan" }, "plan gates"),
      201,
    );
    assertEquals(await gatesOf(gated.id), "plan");

    const fixedCoding = await start(
      { presetId: "fixed-coding", gates: "plan" },
      "fixed coding gates",
    );
    assertEquals(fixedCoding.status, 422);
    assert((await fixedCoding.text()).includes("gates_not_accepted"));
    const malformed = await start(
      { presetId: "deliver-oneshot", gates: "maybe" },
      "bad gates",
    );
    assert(malformed.status >= 400 && malformed.status < 500);
    await malformed.body?.cancel();
  }));

async function endedRunGates(
  fixture: Pick<ExecutionFixture, "pgDatabase">,
  taskId: string,
  response: Response,
): Promise<unknown> {
  const started = await expectJson<{ id: string }>(response, 201);
  await fixture.pgDatabase.query(
    "update bakery.workflow_runs set status = 'canceled' where id = $1",
    [started.id],
  );
  await fixture.pgDatabase.query(
    "update bakery.tasks set status = 'canceled' where id = $1",
    [taskId],
  );
  return (await fixture.pgDatabase.query<{ gates: unknown }>(
    `select snapshot -> 'inputs' -> 'gates' as gates
       from bakery.workflow_runs where id = $1`,
    [started.id],
  )).rows[0].gates;
}

test("a new run on a task keeps the plan sign-off choice of its latest Deliver run (#429)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "restart");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    for (const chosen of ["none", "plan"] as const) {
      const task = await createPresetTask(fixture, fixture, repository, {
        title: `restarted ${chosen}`,
      });
      const run = async (extra: Record<string, unknown>) =>
        await endedRunGates(
          fixture,
          task.id,
          await startPresetRun(fixture, fixture, task, repository, { extra }),
        );
      const other = chosen === "none" ? "plan" : "none";
      assertEquals(
        await run({ presetId: "deliver-oneshot", gates: chosen }),
        chosen,
      );
      assertEquals(await run({ presetId: "deliver-oneshot" }), chosen);
      await run({ presetId: "fixed-coding" });
      assertEquals(await run({ presetId: "deliver-lean" }), chosen);
      assertEquals(
        await run({ presetId: "deliver-oneshot", gates: other }),
        other,
      );
      assertEquals(await run({ presetId: "deliver-oneshot" }), other);
    }
  }));

test("a task that stored its plan sign-off choice starts a run that follows it, until a later run chooses otherwise (#429)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "stored");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    for (const chosen of ["none", "plan"] as const) {
      const task = await createPresetTask(fixture, fixture, repository, {
        title: `stored ${chosen}`,
        approvalPolicy: { plan: "automatic", gates: chosen },
      });
      const run = async (extra: Record<string, unknown>) =>
        await endedRunGates(
          fixture,
          task.id,
          await startPresetRun(
            fixture,
            fixture,
            task,
            repository,
            { extra },
          ),
        );
      const other = chosen === "none" ? "plan" : "none";
      assertEquals(await run({ presetId: "deliver-oneshot" }), chosen);
      assertEquals(
        await run({ presetId: "deliver-oneshot", gates: other }),
        other,
      );
      assertEquals(await run({ presetId: "deliver-oneshot" }), other);
    }
  }));

test("a Deliver run's plan sign-off lands in the task's approvals, and the next step reads the decision (#429)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "signoff");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    const database = fixture.pgDatabase;
    const engine = createBakeryPostgresWorkflowRepository({
      database: fixture.runtimePgDatabase,
      maxAttempts: 1,
      budgetPolicy: presetBudgetPolicy,
      planHost: readPlanHost,
    });

    const failureOf = async (runId: string) =>
      (await database.query<{ code: string }>(
        `select details->>'code' as code from bakery.audit_events
          where resource_id = $1 and operation = 'workflow.plan_failed'`,
        [runId],
      )).rows.map((row) => row.code).join(",") || "no failure recorded";
    const decisionsPinnedFor = async (runId: string, stepKey: string) =>
      (await database.query<{ file: string }>(
        `select convert_from(version.content, 'UTF8') as file
           from bakery.run_steps step
           join bakery.jobs job on job.run_step_id = step.id
           cross join jsonb_array_elements(job.context_inputs) pin
           join bakery.artifacts artifact
             on artifact.organization_id = step.organization_id
            and artifact.name = 'decisions-' || step.run_id || '.json'
           join bakery.artifact_versions version
             on version.artifact_id = artifact.id
            and version.sha256 = pin ->> 'digest'
          where step.run_id = $1 and step.step_key = $2
            and pin ->> 'slot' = 'decisions'`,
        [runId, stepKey],
      )).rows.map((row) =>
        (JSON.parse(row.file) as {
          decisions: { kind: string; step?: string }[];
        }).decisions.map(({ kind, step }) => [kind, step])
      );
    const signoffOf = async (runId: string) =>
      (await expectJson<{ planSignoff?: string }>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}`),
        200,
      )).planSignoff;
    const startedAtThePlan = async (
      extra: Record<string, unknown>,
      document = ONE_PHASE_PLAN,
    ) => {
      const task = await createPresetTask(fixture, fixture, repository, {
        title: `signoff ${crypto.randomUUID().slice(0, 8)}`,
      });
      const run = await expectJson<{ id: string }>(
        await startPresetRun(fixture, fixture, task, repository, { extra }),
        201,
      );
      const plan = await claimAt(fixture, run.id, "plan");
      const published = await answer(plan, document);
      assert(published.status === "completed", JSON.stringify(published));
      await plan.complete(published);
      return { task, run, owner: plan.owner };
    };

    const tooBig = await startedAtThePlan(
      { presetId: "deliver-oneshot" },
      TWO_PHASE_PLAN,
    );
    try {
      const stop = await engine.findNext(tooBig.run.id, tooBig.owner);
      assertEquals(stop?.stepKey, "plan_size.offer_outlined_change");
      assertEquals(
        await engine.completeApprovalWait(stop!, tooBig.owner),
        false,
      );
      const offer = (await database.query<{
        status: string;
        dispatch: { kind: string };
      }>(
        `select status, dispatch from bakery.run_steps
          where run_id = $1 and step_key = 'plan_size.offer_outlined_change'`,
        [tooBig.run.id],
      )).rows[0];
      assertEquals(offer.status, "waiting");
      assertEquals(offer.dispatch.kind, "wait");
      const read = await expectJson<
        {
          status: string;
          workflowStop: { reason: string } | null;
          workflowName?: string;
        }
      >(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${tooBig.run.id}`),
        200,
      );
      assert(read.status !== "canceled", "the run is offered, not cancelled");
      assertEquals(read.workflowStop, null);
      const definition = (await database.query<{ name: string }>(
        `select name from bakery.workflow_definitions
          where organization_id = $1 and slug = $2`,
        [
          fixture.organizationId,
          WORKFLOW_PRESETS.find((preset) => preset.id === "deliver-oneshot")
            ?.slug,
        ],
      )).rows[0];
      assert(definition, "the Deliver template is materialized");
      assertEquals(read.workflowName, definition.name);

      const planned = (await database.query<{ status: string; n: string }>(
        `select status, count(*)::text as n from bakery.run_steps
          where run_id = $1 and step_key = 'plan' group by status`,
        [tooBig.run.id],
      )).rows;
      assertEquals(planned, [{ status: "completed", n: "1" }]);

      const decide = async (
        decision: "approve" | "reject",
      ) => {
        const approvalId = (await database.query<
          { dispatch: { wait?: { approvalId?: string } } }
        >(
          `select dispatch from bakery.run_steps
            where run_id = $1 and step_key = 'plan_size.offer_outlined_change'`,
          [tooBig.run.id],
        )).rows[0].dispatch.wait?.approvalId;
        assert(approvalId, "the offer pins the approval it waits on");
        const listed = await expectJson<
          {
            items: {
              id: string;
              version: number;
              status: string;
              prompt?: string;
            }[];
          }
        >(
          await apiCall(
            fixture,
            fixture,
            "GET",
            `/v1/approvals?taskId=${tooBig.task.id}&limit=100`,
          ),
          200,
        );
        const card = listed.items.find((item) => item.id === approvalId);
        assert(card, "the offer is in the task's approvals");
        assertEquals(card.status, "open");
        assert(
          JSON.stringify(card).includes("Deliver: outlined change"),
          "the card offers Deliver: outlined change",
        );
        const decided = await apiCall(
          fixture,
          fixture,
          "POST",
          `/v1/approvals/${approvalId}/decision`,
          { body: { decision, expectedVersion: card.version } },
        );
        assertEquals(decided.status, 200, await decided.clone().text());
      };

      await decide("approve");
      assertEquals(
        await engine.completeApprovalWait(stop!, tooBig.owner),
        true,
      );
      const next = await engine.findNext(tooBig.run.id, tooBig.owner);
      assertEquals(
        next?.stepKey,
        "plan_signoff.approve",
        await failureOf(tooBig.run.id),
      );
      const replanned = await database.query<{ n: string }>(
        `select count(*)::text as n from bakery.run_steps
          where run_id = $1 and step_key = 'plan'`,
        [tooBig.run.id],
      );
      assertEquals(replanned.rows[0].n, "1");
    } finally {
      await engine.releaseEngineOwner(tooBig.owner);
    }

    const declined = await startedAtThePlan(
      { presetId: "deliver-oneshot" },
      TWO_PHASE_PLAN,
    );
    try {
      const stop = await engine.findNext(declined.run.id, declined.owner);
      assertEquals(stop?.stepKey, "plan_size.offer_outlined_change");
      const before = await expectJson<{ status: string }>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${declined.run.id}`),
        200,
      );
      assert(before.status !== "canceled", "not cancelled before declining");
      const approvalId = (await database.query<
        { dispatch: { wait?: { approvalId?: string } } }
      >(
        `select dispatch from bakery.run_steps
          where run_id = $1 and step_key = 'plan_size.offer_outlined_change'`,
        [declined.run.id],
      )).rows[0].dispatch.wait?.approvalId;
      assert(approvalId);
      const listed = await expectJson<
        { items: { id: string; version: number }[] }
      >(
        await apiCall(
          fixture,
          fixture,
          "GET",
          `/v1/approvals?taskId=${declined.task.id}&limit=100`,
        ),
        200,
      );
      const card = listed.items.find((item) => item.id === approvalId);
      assert(card);
      const decided = await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/approvals/${approvalId}/decision`,
        { body: { decision: "reject", expectedVersion: card.version } },
      );
      assertEquals(decided.status, 200, await decided.clone().text());
      const after = await database.query<{ status: string; outcome: string }>(
        `select status, outcome from bakery.workflow_runs where id = $1`,
        [declined.run.id],
      );
      assertEquals(
        [after.rows[0].status, after.rows[0].outcome],
        ["canceled", "rejected"],
      );
    } finally {
      await engine.releaseEngineOwner(declined.owner);
    }

    const gated = await startedAtThePlan({ presetId: "deliver-oneshot" });
    try {
      const signoff = await engine.findNext(gated.run.id, gated.owner);
      assertEquals(signoff?.stepKey, "plan_signoff.approve");
      const step = (await database.query<{
        status: string;
        dispatch: { kind: string; wait?: { approvalId?: string } };
      }>(
        `select status, dispatch from bakery.run_steps
          where run_id = $1 and step_key = 'plan_signoff.approve'`,
        [gated.run.id],
      )).rows[0];
      assertEquals(step.status, "waiting");
      assertEquals(step.dispatch.kind, "wait");
      const approvalId = step.dispatch.wait?.approvalId;
      assert(approvalId, "the wait pins the approval it waits on");

      const listed = await expectJson<
        { items: { id: string; version: number; status: string }[] }
      >(
        await apiCall(
          fixture,
          fixture,
          "GET",
          `/v1/approvals?taskId=${gated.task.id}&limit=100`,
        ),
        200,
      );
      const approval = listed.items.find((item) => item.id === approvalId);
      assert(approval, "the sign-off is in the task's approvals");
      assertEquals(approval.status, "open");
      assertEquals(await signoffOf(gated.run.id), "needed");

      assertEquals(
        await engine.completeApprovalWait(signoff!, gated.owner),
        false,
      );
      const decided = await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/approvals/${approvalId}/decision`,
        { body: { decision: "approve", expectedVersion: approval.version } },
      );
      assertEquals(decided.status, 200, await decided.clone().text());
      assertEquals(
        await engine.completeApprovalWait(signoff!, gated.owner),
        true,
      );
      const output =
        (await database.query<{ status: string; output: { decision: string } }>(
          `select status, output from bakery.run_steps
          where run_id = $1 and step_key = 'plan_signoff.approve'`,
          [gated.run.id],
        )).rows[0];
      assertEquals(output.status, "completed");
      assertEquals(output.output.decision, "approve");
      assertEquals(await signoffOf(gated.run.id), "approved");
      const next = await engine.findNext(gated.run.id, gated.owner);
      assertEquals(
        next?.stepKey,
        "phases@1.build_the_phase",
        await failureOf(gated.run.id),
      );
      await engine.admit(next!, gated.owner);
      assertEquals(await decisionsPinnedFor(gated.run.id, "plan"), [[]]);
      assertEquals(
        await decisionsPinnedFor(gated.run.id, "phases@1.build_the_phase"),
        [[["approval", "plan_signoff.approve"]]],
      );
      await database.query(
        `update bakery.jobs set status = 'completed'
          where run_step_id in
            (select id from bakery.run_steps where run_id = $1)`,
        [gated.run.id],
      );
    } finally {
      await engine.releaseEngineOwner(gated.owner);
    }

    const ungated = await startedAtThePlan({
      presetId: "deliver-oneshot",
      gates: "none",
    });
    try {
      const next = await engine.findNext(ungated.run.id, ungated.owner);
      assertEquals(
        next?.stepKey,
        "phases@1.build_the_phase",
        await failureOf(ungated.run.id),
      );
      const asked = await database.query<{ n: string }>(
        `select count(*)::text as n from bakery.questions
          where organization_id = $1 and run_id = $2 and kind = 'approval'`,
        [fixture.organizationId, ungated.run.id],
      );
      assertEquals(asked.rows[0].n, "0");
      assertEquals(await signoffOf(ungated.run.id), undefined);
      await engine.admit(next!, ungated.owner);
      await database.query(
        `update bakery.jobs set status = 'failed'
          where run_step_id in
            (select id from bakery.run_steps where run_id = $1)`,
        [ungated.run.id],
      );
      await database.query(
        `update bakery.run_steps set status = 'failed'
          where run_id = $1 and step_key = 'phases@1.build_the_phase'`,
        [ungated.run.id],
      );
      const stop = await engine.findNext(ungated.run.id, ungated.owner);
      assertEquals(
        stop?.stepKey,
        "build_result.stop_on_a_failed_phase",
        await failureOf(ungated.run.id),
      );
      await engine.admit(stop!, ungated.owner);
      const read = await expectJson<
        { status: string; workflowStop: { reason: string } | null }
      >(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${ungated.run.id}`),
        200,
      );
      assertEquals(read.status, "canceled");
      assertEquals(read.workflowStop?.reason, UNBUILT_PHASE_STOP_SENTENCE);
    } finally {
      await engine.releaseEngineOwner(ungated.owner);
    }
  }));

test("a check that cannot run ends the run failed with check_not_run, and a retry from that step reopens it (#2147)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "checknotrun");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    const database = fixture.pgDatabase;
    const engine = createBakeryPostgresWorkflowRepository({
      database: fixture.runtimePgDatabase,
      maxAttempts: 1,
      budgetPolicy: presetBudgetPolicy,
      planHost: readPlanHost,
    });
    const task = await createPresetTask(fixture, fixture, repository, {
      title: `check not run ${crypto.randomUUID().slice(0, 8)}`,
    });
    const run = await expectJson<{ id: string }>(
      await startPresetRun(fixture, fixture, task, repository, {
        extra: { presetId: "deliver-oneshot", gates: "none" },
      }),
      201,
    );
    const plan = await claimAt(fixture, run.id, "plan");
    const published = await answer(plan, ONE_PHASE_PLAN);
    assert(published.status === "completed", JSON.stringify(published));
    await plan.complete(published);
    try {
      const next = await engine.findNext(run.id, plan.owner);
      assertEquals(next?.stepKey, "phases@1.build_the_phase");
      await engine.admit(next!, plan.owner);
      await database.query(
        `update bakery.jobs set status = 'failed', action = 'quality.check'
          where run_step_id in
            (select id from bakery.run_steps where run_id = $1)`,
        [run.id],
      );
      await database.query(
        `update bakery.run_steps set status = 'failed'
          where run_id = $1 and step_key = 'phases@1.build_the_phase'`,
        [run.id],
      );
      const stop = await engine.findNext(run.id, plan.owner);
      assertEquals(stop?.stepKey, "build_result.stop_on_a_failed_phase");
      await engine.admit(stop!, plan.owner);

      const ended = await database.query<{ status: string }>(
        `select status from bakery.workflow_runs where id = $1`,
        [run.id],
      );
      assertEquals(ended.rows[0].status, "failed");
      const audits = await database.query<
        { code: string; stepKey: string; stepOutcome: string }
      >(
        `select details ->> 'code' as code, details ->> 'stepKey' as "stepKey",
                details ->> 'stepOutcome' as "stepOutcome"
           from bakery.audit_events
          where organization_id = $1 and operation = 'workflow.plan_failed'
            and resource_id = $2`,
        [fixture.organizationId, run.id],
      );
      assertEquals(audits.rows, [{
        code: "check_not_run",
        stepKey: "phases@1.build_the_phase",
        stepOutcome: "failed",
      }]);
      const failed = await database.query<{ id: string; status: string }>(
        `select id, status from bakery.run_steps
          where run_id = $1 and step_key = 'phases@1.build_the_phase'`,
        [run.id],
      );
      assertEquals(failed.rows[0].status, "failed");
      const canceled = await database.query<{ id: string }>(
        `select id from bakery.run_steps
          where run_id = $1 and status = 'canceled'`,
        [run.id],
      );
      assertEquals(canceled.rows.length, 0);

      await expectJson(
        await apiCall(
          fixture,
          fixture,
          "POST",
          `/v1/runs/${run.id}/retries`,
          { body: { fromStepId: failed.rows[0].id } },
        ),
        201,
      );
      const reopened = await database.query<{ status: string }>(
        `select status from bakery.run_steps where id = $1`,
        [failed.rows[0].id],
      );
      assert(reopened.rows[0].status !== "failed");
      const reopenedRun = await database.query<{ status: string }>(
        `select status from bakery.workflow_runs where id = $1`,
        [run.id],
      );
      assert(reopenedRun.rows[0].status !== "failed");
    } finally {
      await engine.releaseEngineOwner(plan.owner);
    }
  }));

test("a real check job that fails retryably until its attempts run out ends the run failed, and a retry reopens it (#2147)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "checkexhaust");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    const database = fixture.pgDatabase;
    const task = await createPresetTask(fixture, fixture, repository, {
      title: `check exhausts ${crypto.randomUUID().slice(0, 8)}`,
    });
    const run = await expectJson<{ id: string }>(
      await startPresetRun(fixture, fixture, task, repository, {
        extra: { presetId: "deliver-oneshot", gates: "none" },
      }),
      201,
    );
    const plan = await claimAt(fixture, run.id, "plan");
    const published = await answer(plan, ONE_PHASE_PLAN);
    assert(published.status === "completed", JSON.stringify(published));
    await plan.complete(published);
    const { engine, owner } = plan;
    try {
      const build = await engine.findNext(run.id, owner);
      assertEquals(build?.stepKey, "phases@1.build_the_phase");
      await engine.admit(build!, owner);
      const head = "a".repeat(40);
      await database.query(
        `update bakery.run_steps
            set status = 'completed', output = $3::jsonb, finished_at = now()
          where organization_id = $1 and run_id = $2 and step_key = $4`,
        [
          fixture.organizationId,
          run.id,
          JSON.stringify({
            sessionId: crypto.randomUUID(),
            baseSha: "b".repeat(40),
            headSha: head,
            artifacts: [],
          }),
          "phases@1.build_the_phase",
        ],
      );
      const check = await engine.findNext(run.id, owner);
      assertEquals(check?.stepKey, "phases@1.check_the_phase");
      const admitted = await engine.admit(check!, owner);
      assert(admitted.jobId !== undefined, JSON.stringify(admitted));

      const jobState = async () =>
        (await database.query<{ status: string; attempts: string }>(
          `select job.status,
                  (select count(*)::text from bakery.job_attempts attempt
                    where attempt.job_id = job.id) as attempts
             from bakery.jobs job where job.id = $1`,
          [admitted.jobId],
        )).rows[0];
      const statuses: string[] = [];
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await database.query(
          `update bakery.jobs set available_at = clock_timestamp()
            where id = $1`,
          [admitted.jobId],
        );
        const claimed = await plan.claim("quality.check");
        assertEquals(claimed.assignment.jobId, admitted.jobId);
        const response = await claimed.complete({
          status: "failed",
          fault: {
            type: "about:blank",
            title: "Check runner unavailable",
            status: 503,
            detail: "The check could not run.",
            code: "CHECK_RUNNER_UNAVAILABLE",
            requestId: crypto.randomUUID(),
            retryable: true,
          },
        });
        assert(response !== undefined);
        statuses.push((await jobState()).status);
      }
      assertEquals(statuses, ["queued", "queued", "failed"]);
      assertEquals((await jobState()).attempts, "3");

      const next = await engine.findNext(run.id, owner);
      if (next !== undefined && next !== null) {
        await engine.admit(next, owner);
      }
      const ended = await database.query<{ status: string }>(
        `select status from bakery.workflow_runs where id = $1`,
        [run.id],
      );
      assertEquals(ended.rows[0].status, "failed");
      const failed = await database.query<{ id: string; status: string }>(
        `select id, status from bakery.run_steps
          where run_id = $1 and step_key = 'phases@1.check_the_phase'`,
        [run.id],
      );
      assertEquals(failed.rows[0].status, "failed");

      await expectJson(
        await apiCall(
          fixture,
          fixture,
          "POST",
          `/v1/runs/${run.id}/retries`,
          { body: { fromStepId: failed.rows[0].id } },
        ),
        201,
      );
      const reopened = await database.query<{ status: string }>(
        `select status from bakery.run_steps where id = $1`,
        [failed.rows[0].id],
      );
      assert(reopened.rows[0].status !== "failed");
      const reopenedRun = await database.query<{ status: string }>(
        `select status from bakery.workflow_runs where id = $1`,
        [run.id],
      );
      assert(reopenedRun.rows[0].status !== "failed");
    } finally {
      await engine.releaseEngineOwner(owner);
    }
  }));

test("a line added to the brief after a run started reaches the next build step's decisions (#2015)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "briefedit");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    const database = fixture.pgDatabase;
    const engine = createBakeryPostgresWorkflowRepository({
      database: fixture.runtimePgDatabase,
      maxAttempts: 1,
      budgetPolicy: presetBudgetPolicy,
      planHost: readPlanHost,
    });
    const task = await createPresetTask(fixture, fixture, repository, {
      title: `brief edit ${crypto.randomUUID().slice(0, 8)}`,
    });
    const run = await expectJson<{ id: string }>(
      await startPresetRun(fixture, fixture, task, repository, {
        extra: { presetId: "deliver-oneshot", gates: "none" },
      }),
      201,
    );
    const plan = await claimAt(fixture, run.id, "plan");
    const published = await answer(plan, ONE_PHASE_PLAN);
    assert(published.status === "completed", JSON.stringify(published));
    await plan.complete(published);
    const added = "- [ ] Log each retry with its attempt number.";
    await database.query(
      `update bakery.tasks
          set description = description || E'\\n' || $2, updated_at = now()
        where id = $1`,
      [task.id, added],
    );
    try {
      const next = await engine.findNext(run.id, plan.owner);
      assertEquals(next?.stepKey, "phases@1.build_the_phase");
      await engine.admit(next!, plan.owner);
      const pinned = (await database.query<{ file: string }>(
        `select convert_from(version.content, 'UTF8') as file
           from bakery.run_steps step
           join bakery.jobs job on job.run_step_id = step.id
           cross join jsonb_array_elements(job.context_inputs) pin
           join bakery.artifacts artifact
             on artifact.organization_id = step.organization_id
            and artifact.name = 'decisions-' || step.run_id || '.json'
           join bakery.artifact_versions version
             on version.artifact_id = artifact.id
            and version.sha256 = pin ->> 'digest'
          where step.run_id = $1 and step.step_key = 'phases@1.build_the_phase'
            and pin ->> 'slot' = 'decisions'`,
        [run.id],
      )).rows.map((row) =>
        (JSON.parse(row.file) as {
          decisions: { kind: string; addedLines?: string[] }[];
        }).decisions.filter((decision) => decision.kind === "brief_edit")
          .map((decision) => decision.addedLines)
      );
      assertEquals(pinned, [[[added]]]);
      await database.query(
        `update bakery.jobs set status = 'completed'
          where run_step_id in
            (select id from bakery.run_steps where run_id = $1)`,
        [run.id],
      );
    } finally {
      await engine.releaseEngineOwner(plan.owner);
    }
  }));

test("a task starts with no workflow chosen, and no server path assigns one: built-ins are optional (#429)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "optional");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    const task = await createPresetTask(fixture, fixture, repository, {
      title: "no workflow chosen",
    });
    const runs = await expectJson<{ items: unknown[] }>(
      await apiCall(fixture, fixture, "GET", `/v1/tasks/${task.id}/runs`),
      200,
    );
    assertEquals(runs.items, []);
    const presets = await expectJson<PresetsPage>(
      await apiCall(fixture, fixture, "GET", "/v1/workflow-presets"),
      200,
    );
    assert(presets.items.length > 0);
    assertEquals(
      (await expectJson<{ items: unknown[] }>(
        await apiCall(fixture, fixture, "GET", `/v1/tasks/${task.id}/runs`),
        200,
      )).items,
      [],
    );
  }));

test("an organization that ran the first revision of a Deliver template can start the current one (#429)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "revision");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    const earlier = await fixture.pgDatabase.query<{ id: string }>(
      `with definition as (
         insert into bakery.workflow_definitions
           (organization_id, slug, name, description, enabled,
            origin_kind, origin_catalog_key, origin_catalog_version)
         values ($1, 'preset:deliver-lean', 'deliver-lean', 'Earlier release.',
                 true, 'catalog', 'deliver-lean', 1)
         returning id
       )
       insert into bakery.workflow_versions
         (organization_id, workflow_id, revision, source_yaml, normalized_spec,
          digest, status, created_by)
       select $1, id, 1, '{}', '{}'::jsonb, $3, 'published', $2
         from definition
       returning id`,
      [fixture.organizationId, fixture.principalId, "0".repeat(64)],
    );
    assertEquals(earlier.rows.length, 1);
    const task = await createPresetTask(fixture, fixture, repository, {
      title: "Start after an upgrade",
    });
    await expectJson<{ id: string }>(
      await startPresetRun(fixture, fixture, task, repository, {
        extra: { presetId: "deliver-lean" },
      }),
      201,
    );
  }));

test("a Deliver template pasted as JSON and a copy of one published from the catalog both keep the preset's digest, and the pasted one starts a run (#429)", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "pasted");
    const repository = await onboardObserved(
      fixture,
      Object.fromEntries(MODEL_ACTIONS.map((action) => [action, agent])),
    );
    const database = fixture.pgDatabase;
    type Version = { digest: string; semantic_digest: string | null };
    const versionOf = async (versionId: string) =>
      (await database.query<Version>(
        `select digest, semantic_digest
           from bakery.workflow_versions where id = $1`,
        [versionId],
      )).rows[0];
    const publishDraft = async (workflowId: string, draftId: string) => {
      const published = await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/workflows/${workflowId}/versions/${draftId}/publish`,
        { body: {}, headers: { "If-Match": '"1"' } },
      );
      assertEquals(published.status, 200, await published.clone().text());
      return draftId;
    };
    const publishDefinition = async (slug: string, definition: unknown) => {
      const workflow = await expectJson<{ id: string }>(
        await apiCall(fixture, fixture, "POST", "/v1/workflows", {
          body: { slug, name: slug, description: "" },
        }),
        201,
      );
      const draft = await expectJson<{ id: string }>(
        await apiCall(
          fixture,
          fixture,
          "POST",
          `/v1/workflows/${workflow.id}/versions`,
          { body: { definition } },
        ),
        201,
      );
      return await publishDraft(workflow.id, draft.id);
    };

    const startTask = await createPresetTask(fixture, fixture, repository, {
      title: "Start from the catalog",
    });
    const catalogRun = await expectJson<
      { id: string; workflowVersionId: string }
    >(
      await startPresetRun(fixture, fixture, startTask, repository, {
        extra: { presetId: "deliver-lean" },
      }),
      201,
    );
    const lean = WORKFLOW_PRESETS.find((candidate) =>
      candidate.id === "deliver-lean"
    )!;
    const runInputs = presetRunInputs(
      lean,
      {
        title: "Start from the pasted JSON",
        description: "Retry failed uploads twice.",
        task_type: "feature",
        repository_id: repository.repositoryId,
      },
      null,
      "none",
    );

    const pinned = new Map<string, string | null>();
    let leanVersionId = "";
    for (const id of DELIVER_TEMPLATE_IDS) {
      const preset = WORKFLOW_PRESETS.find((candidate) => candidate.id === id)!;
      const versionId = await publishDefinition(
        `pasted-${id}`,
        JSON.parse(preset.sourceYaml),
      );
      const stored = await versionOf(versionId);
      assertEquals(stored.digest, preset.digest, id);
      assert(stored.semantic_digest, id);
      pinned.set(id, stored.semantic_digest);
      if (id === "deliver-lean") leanVersionId = versionId;
    }

    const pastedTask = await createPresetTask(fixture, fixture, repository, {
      title: "Start from the pasted JSON",
    });
    await expectJson<{ id: string }>(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/tasks/${pastedTask.id}/runs`,
        {
          body: {
            workflowVersionId: leanVersionId,
            budgetLimitUsd: lean.defaultBudgetLimitUsd,
            executionMode: "repository",
            repositoryProfileId: repository.profileId,
            inputs: runInputs,
          },
        },
      ),
      201,
    );

    const catalogWorkflowId = (await database.query<{ workflow_id: string }>(
      "select workflow_id from bakery.workflow_versions where id = $1",
      [catalogRun.workflowVersionId],
    )).rows[0].workflow_id;
    const copy = await expectJson<{ id: string }>(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/workflows/${catalogWorkflowId}/copy`,
        {
          body: {
            slug: "copy-of-deliver-lean",
            name: "Copy of Deliver: lean",
            description: "",
            sourceVersionId: catalogRun.workflowVersionId,
          },
        },
      ),
      201,
    );
    const copyDraftId = (await database.query<{ id: string }>(
      "select id from bakery.workflow_drafts where workflow_id = $1",
      [copy.id],
    )).rows[0].id;
    const copied = await versionOf(await publishDraft(copy.id, copyDraftId));
    assertEquals(copied.digest, lean.digest);
    assertEquals(copied.semantic_digest, pinned.get("deliver-lean"));
  }));
