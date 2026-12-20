import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { answer, claimAt } from "../helpers/claim-plan-step.ts";
import { publishWorkflow } from "../helpers/pinned-rules.ts";
import { onboardObserved } from "../helpers/review-repair/preset-integration-cases.ts";
import { MAX_NOTES_PER_STEP } from "../../packages/contracts/src/contracts.ts";
import {
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import { seedRun } from "../helpers/run-requests.ts";
import { seedPlanApproval } from "../helpers/external-effects.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import {
  planStepNotes,
  recordPlanSignOffNote,
  undeliveredStepNotes,
} from "../../apps/server/src/modules/execution/step-notes.ts";

const withFixture = <T>(work: Parameters<typeof withWorkerFixture<T>>[0]) =>
  withWorkerFixture(work, { env: presetBudgetEnv });

type Fixture = Parameters<Parameters<typeof withFixture>[0]>[0];

async function seededPlanRun(fixture: Fixture, label: string) {
  const agent = await seedFundedCodingAgent(fixture, fixture, label);
  const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
    agentVersionId: agent,
  });
  const task = await createPresetTask(fixture, fixture, repository);
  const run = await seedRun(fixture, task.id);
  await fixture.pgDatabase.query(
    `insert into bakery.run_steps (id, organization_id, run_id, step_key,
       position, iteration, status, input, finished_at)
     values ($1, $2, $3, 'plan', 0, 0, 'completed', '{}', now())`,
    [crypto.randomUUID(), fixture.organizationId, run.runId],
  );
  return { run, task };
}

const note = (
  fixture: Fixture,
  runId: string,
  stepKey: string,
  body: string,
  idempotencyKey?: string,
) =>
  apiCall(
    fixture,
    fixture,
    "POST",
    `/v1/runs/${runId}/steps/${stepKey}/notes`,
    { body: { body }, idempotencyKey },
  );

const planNotes = (fixture: Fixture, runId: string) =>
  withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      planStepNotes(transaction, {
        organizationId: fixture.organizationId,
        runId,
      }),
  );

const signOff = (fixture: Fixture, runId: string) =>
  withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      recordPlanSignOffNote(transaction, {
        organizationId: fixture.organizationId,
        runId,
      }),
  );

async function seedSignOff(
  fixture: Fixture,
  seeded: {
    run: { runId: string };
    task: { id: string; conversationId: string };
  },
  options: { stepKey: string; comment: string | null },
) {
  const approval = await seedPlanApproval(fixture.pgDatabase, {
    organizationId: fixture.organizationId,
    taskId: seeded.task.id,
    conversationId: seeded.task.conversationId,
    runId: seeded.run.runId,
  });
  await fixture.pgDatabase.query(
    `update bakery.questions
        set run_id = $2, step_key = $3, decision_comment = $4,
            decided_by = $5, decided_at = now()
      where id = $1`,
    [
      approval.approvalId,
      seeded.run.runId,
      options.stepKey,
      options.comment,
      fixture.principalId,
    ],
  );
  return approval.approvalId;
}

const REVISION = "a".repeat(40);

async function runAfterPlan(fixture: Fixture, action: "build" | "fix") {
  const agent = await seedFundedCodingAgent(fixture, fixture, action);
  const repository = await onboardObserved(
    fixture,
    Object.fromEntries(
      [
        "agent.freeform",
        "harness.implement",
        "harness.repair",
        "review.independent",
      ].map((name) => [name, agent]),
    ),
  );
  const task = await createPresetTask(fixture, fixture, repository);
  const last = action === "build"
    ? {
      id: "build",
      needs: ["plan"],
      uses: "harness.implement",
      with: {
        repositoryId: "$input.repositoryId",
        planArtifact: crypto.randomUUID(),
      },
    }
    : {
      id: "fix",
      needs: ["plan"],
      uses: "harness.repair",
      with: {
        repositoryId: "$input.repositoryId",
        revision: REVISION,
        findings: [],
        failedChecks: [],
      },
    };
  const published = await publishWorkflow(fixture, fixture, `notes-${action}`, {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: `notes-${action}`,
    agents: { "agent.freeform": agent },
    inputs: {
      repositoryId: { type: "uuid", required: true },
      brief: { type: "TaskBrief", required: true },
    },
    steps: [
      {
        id: "brief",
        uses: "task.brief",
        with: { brief: "$input.brief", repositoryId: "$input.repositoryId" },
      },
      {
        id: "plan",
        needs: ["brief"],
        uses: "agent.freeform",
        role: "writer",
        with: {
          prompt: "Write the plan.",
          maxTurns: 5,
          timeout: "10m",
          maxCostUsd: 1,
          allowedTools: ["read"],
        },
      },
      last,
    ],
  });
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        workflowVersionId: published.versionId,
        executionMode: "repository",
        repositoryProfileId: repository.profileId,
        budgetLimitUsd: "12.00",
        inputs: {
          repositoryId: repository.repositoryId,
          brief: {
            title: "Add upload retry",
            description: "Retry failed uploads twice.",
            taskType: "feature",
          },
        },
      },
    }),
    201,
  );
  const plan = await claimAt(fixture, run.id, "plan");
  await plan.complete(await answer(plan, "# Plan\n\nDo it."));
  return { run, task, engine: plan.engine, owner: plan.owner, key: action };
}

async function admitLast(
  fixture: Fixture,
  after: Awaited<ReturnType<typeof runAfterPlan>>,
) {
  const next = await after.engine.findNext(after.run.id, after.owner);
  assertEquals(next?.stepKey, after.key);
  const admitted = await after.engine.admit(next!, after.owner);
  assert(admitted.jobId !== undefined, JSON.stringify(admitted));
  const job = (await fixture.pgDatabase.query<
    { input: { stepNotes?: string[] } }
  >(
    `select input from bakery.jobs where id = $1`,
    [admitted.jobId],
  )).rows[0];
  const delivered = (await fixture.pgDatabase.query<{ n: string }>(
    `select count(*)::text as n from bakery.run_step_note_deliveries
      where job_id = $1`,
    [admitted.jobId],
  )).rows[0].n;
  return { stepNotes: job.input.stepNotes, delivered: Number(delivered) };
}

for (const action of ["build", "fix"] as const) {
  test(`AC: a note posted to the finished plan step is in the admitted ${action} job's input`, () =>
    withFixture(async (fixture) => {
      const after = await runAfterPlan(fixture, action);
      const sent = await note(fixture, after.run.id, "plan", "Use the helper.");
      assertEquals(sent.status, 201);
      const admitted = await admitLast(fixture, after);
      assertEquals(admitted.stepNotes, ["Use the helper."]);
      assertEquals(admitted.delivered, 1);
    }));

  test(`AC: a plan approved with a changed comment puts the comment in the admitted ${action} job's input`, () =>
    withFixture(async (fixture) => {
      const after = await runAfterPlan(fixture, action);
      await note(fixture, after.run.id, "plan", "Use the helper.");
      await seedSignOff(fixture, {
        run: { runId: after.run.id },
        task: after.task,
      }, {
        stepKey: "plan_signoff.revise.1",
        comment: "  Keep the old API.  ",
      });
      const admitted = await admitLast(fixture, after);
      assertEquals(admitted.stepNotes, [
        "Use the helper.",
        "Plan sign-off decision: Keep the old API.",
      ]);
      assertEquals(admitted.delivered, 2);
    }));
}

for (const action of ["build", "fix"] as const) {
  test(`AC: a plan note, the sign-off note and the ${action} step's own note are admitted in creation order`, () =>
    withFixture(async (fixture) => {
      const after = await runAfterPlan(fixture, action);
      await note(fixture, after.run.id, "plan", "Use the helper.");
      await note(fixture, after.run.id, action, "Mind the tests.");
      await seedSignOff(fixture, {
        run: { runId: after.run.id },
        task: after.task,
      }, {
        stepKey: "plan_signoff.revise.1",
        comment: "Keep the old API.",
      });
      const admitted = await admitLast(fixture, after);
      assertEquals(admitted.stepNotes, [
        "Use the helper.",
        "Mind the tests.",
        "Plan sign-off decision: Keep the old API.",
      ]);
      assertEquals(admitted.delivered, 3);
    }));
}

test("AC: plan notes carried to a job are capped at the per-step limit", () =>
  withFixture(async (fixture) => {
    const after = await runAfterPlan(fixture, "build");
    for (let i = 0; i < MAX_NOTES_PER_STEP + 5; i++) {
      await fixture.pgDatabase.query(
        `insert into bakery.run_step_notes
           (organization_id, run_id, step_key, author_id, body, client_note_id)
         values ($1, $2, 'plan', $3, $4, $5)`,
        [
          fixture.organizationId,
          after.run.id,
          fixture.principalId,
          `Note ${i}`,
          crypto.randomUUID(),
        ],
      );
    }
    const admitted = await admitLast(fixture, after);
    assertEquals(admitted.stepNotes?.length, MAX_NOTES_PER_STEP);
    assertEquals(admitted.delivered, MAX_NOTES_PER_STEP);
  }));

test("AC: a note on a finished plan step succeeds and later steps read it without consuming it", () =>
  withFixture(async (fixture) => {
    const { run } = await seededPlanRun(fixture, "plan-note");
    const sent = await note(fixture, run.runId, "plan", "Use the helper.");
    assertEquals(sent.status, 201);

    for (const _step of ["build", "fix"]) {
      assertEquals(
        (await planNotes(fixture, run.runId)).map((n) => n.body),
        ["Use the helper."],
      );
    }
  }));

test("AC: a note on a running step is still refused", () =>
  withFixture(async (fixture) => {
    const { run } = await seededPlanRun(fixture, "plan-note-running");
    const late = await note(fixture, run.runId, "build", "Too late.");
    assertEquals(late.status, 409);
    const other = await fixture.pgDatabase.query<{ n: string }>(
      `select count(*)::text as n from bakery.run_step_notes where run_id = $1`,
      [run.runId],
    );
    assertEquals(other.rows[0].n, "0");
  }));

test("AC: a finished step other than plan refuses a note", () =>
  withFixture(async (fixture) => {
    const { run } = await seededPlanRun(fixture, "plan-note-other");
    await fixture.pgDatabase.query(
      `update bakery.run_steps set status = 'completed', finished_at = now()
        where run_id = $1 and step_key = 'build'`,
      [run.runId],
    );
    const late = await note(fixture, run.runId, "build", "Too late.");
    assertEquals(late.status, 409);
  }));

test("AC: a plan approved with a changed comment puts the comment in the plan notes", () =>
  withFixture(async (fixture) => {
    const seeded = await seededPlanRun(fixture, "plan-signoff");
    const id = await seedSignOff(fixture, seeded, {
      stepKey: "plan_signoff.revise.1",
      comment: "  Keep the old API.  ",
    });
    await signOff(fixture, seeded.run.runId);
    const notes = await planNotes(fixture, seeded.run.runId);
    assertEquals(notes.map((n) => n.body), [
      "Plan sign-off decision: Keep the old API.",
    ]);

    await signOff(fixture, seeded.run.runId);
    assertEquals((await planNotes(fixture, seeded.run.runId)).length, 1);
    const stored = await fixture.pgDatabase.query<{ client_note_id: string }>(
      `select client_note_id from bakery.run_step_notes where run_id = $1`,
      [seeded.run.runId],
    );
    assertEquals(stored.rows[0].client_note_id, `plan-sign-off:${id}`);
  }));

test("AC: the plain approve step key is read, and an empty comment adds no note", () =>
  withFixture(async (fixture) => {
    const empty = await seededPlanRun(fixture, "plan-signoff-empty");
    await seedSignOff(fixture, empty, {
      stepKey: "plan_signoff.approve",
      comment: "   ",
    });
    await signOff(fixture, empty.run.runId);
    assertEquals((await planNotes(fixture, empty.run.runId)).length, 0);

    const plain = await seededPlanRun(fixture, "plan-signoff-plain");
    await seedSignOff(fixture, plain, {
      stepKey: "plan_signoff.approve",
      comment: "Ship it.",
    });
    await signOff(fixture, plain.run.runId);
    assertEquals(
      (await planNotes(fixture, plain.run.runId)).map((n) => n.body),
      [
        "Plan sign-off decision: Ship it.",
      ],
    );

    const unrelated = await seededPlanRun(fixture, "plan-signoff-other");
    await seedSignOff(fixture, unrelated, {
      stepKey: "plan_signoffXrevise.1",
      comment: "Not a sign-off.",
    });
    await signOff(fixture, unrelated.run.runId);
    assertEquals((await planNotes(fixture, unrelated.run.runId)).length, 0);
  }));

test("AC: a long sign-off comment is truncated to the note limit", () =>
  withFixture(async (fixture) => {
    const seeded = await seededPlanRun(fixture, "plan-signoff-long");
    await seedSignOff(fixture, seeded, {
      stepKey: "plan_signoff.approve",
      comment: "x".repeat(10_000),
    });
    await signOff(fixture, seeded.run.runId);
    const [only] = await planNotes(fixture, seeded.run.runId);
    assert(only !== undefined, "the sign-off note exists");
    assertEquals(only.body, `Plan sign-off decision: ${"x".repeat(3_900)}`);
    const unread = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        undeliveredStepNotes(transaction, {
          organizationId: fixture.organizationId,
          runId: seeded.run.runId,
          stepKey: "build",
        }),
    );
    assertEquals(unread.length, 0);
  }));
