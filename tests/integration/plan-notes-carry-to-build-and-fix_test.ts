import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import {
  apiCall,
  createPresetTask,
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
  seeded: Awaited<ReturnType<typeof seededPlanRun>>,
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
    assertEquals((await planNotes(fixture, plain.run.runId)).map((n) => n.body), [
      "Plan sign-off decision: Ship it.",
    ]);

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
