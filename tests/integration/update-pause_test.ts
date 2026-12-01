import { assert, assertEquals, assertRejects } from "@std/assert";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { applyRestoreFence } from "../../apps/server/src/modules/backups/restore-fence.ts";
import {
  type PgDatabase,
  withPgTransaction,
} from "../../apps/server/src/platform/database.ts";
import {
  assertNotQuiesced,
  updatePaused,
} from "../../apps/server/src/platform/maintenance.ts";
import {
  pauseForRollback,
  pauseForUpdate,
  readUnsureActions,
  readUpdateCounts,
  resumeAfterUpdate,
  type Transact,
  UPDATE_PAUSE_OPERATION,
  UPDATE_RESUME_OPERATION,
  UpdatePauseRefusal,
} from "../../apps/server/src/platform/update-pause.ts";
import {
  removeSeededEffects,
  seedEffect,
} from "../helpers/external-effects-seed.ts";
import {
  clearInstallationMaintenance,
  holdInstallation,
} from "../helpers/installation-maintenance.ts";
import {
  eventBody,
  withWorkerFixture,
} from "../helpers/worker-execution/scenarios.ts";
import {
  problemCode,
  registeredWorker,
  seedEligibleJob,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";
import { settleLapsedUpdatePause } from "../../apps/server/src/platform/update-checkpoint.ts";
import {
  casClaim,
  casReconcileLease,
  recordReconcileCheck,
} from "../../apps/server/src/modules/effects/repository.ts";
import { seedLegacyLeasedModelAttempt } from "../helpers/worker-execution/legacy-attempt.ts";

/**
 * #59 (server asks 1, 4 and 10) against real Postgres: the launcher pauses the
 * installation through the maintenance switch before it switches versions,
 * says what waited, refuses while a restore or a backup holds Bakery, and lets
 * go afterwards. Nothing here goes through Bakery's API: the launcher cannot
 * rely on it.
 */

const transact = (database: PgDatabase): Transact => (work) =>
  withPgTransaction(database, work);

async function reset(fixture: WorkerFixture) {
  await clearInstallationMaintenance(fixture.pgDatabase);
  await removeSeededEffects(fixture.pgDatabase);
  await fixture.pgDatabase.query(`delete from bakery.installation_restores`);
  await fixture.pgDatabase.query(`delete from bakery.update_checkpoints`);
  await fixture.pgDatabase.query(
    `delete from bakery.audit_events where operation like 'installation.update.%'`,
  );
}

const withFixture = <T>(work: (fixture: WorkerFixture) => Promise<T>) =>
  withWorkerFixture(async (fixture) => {
    await reset(fixture);
    try {
      return await work(fixture);
    } finally {
      await reset(fixture);
    }
  });

/** What a guarded entry point answers right now, as its code. */
async function guard(fixture: WorkerFixture): Promise<string> {
  try {
    await withPgTransaction(
      fixture.pgDatabase,
      (transaction) => assertNotQuiesced(transaction, "intake"),
    );
    return "open";
  } catch (error) {
    if (error instanceof StandardError) return String(error.code);
    throw error;
  }
}

const switchRow = (fixture: WorkerFixture) =>
  fixture.pgDatabase.query<{ state: string; reason: string }>(
    "select state, reason from bakery.installation_maintenance where id = true",
  ).then((result) => result.rows[0]);

const audited = async (fixture: WorkerFixture, operation: string) =>
  (await fixture.pgDatabase.query<{ details: Record<string, unknown> }>(
    "select details from bakery.audit_events where operation = $1",
    [operation],
  )).rows;

Deno.test("a pause closes the guarded doors until it is resumed, and says what waited", () =>
  withFixture(async (fixture) => {
    const effect = await seedEffect(
      fixture.pgDatabase,
      fixture.organizationId,
      "uncertain",
      "github.issue.create",
    );
    assert(effect.length > 0);
    assertEquals(await guard(fixture), "open");
    assertEquals(await updatePaused(fixture.pgDatabase), false);

    const paused = await pauseForUpdate(transact(fixture.pgDatabase));
    assertEquals(paused.state, "quiesced");
    assertEquals(await updatePaused(fixture.pgDatabase), true);
    assert(paused.carriedOver.outsideActionsUnsure >= 1);
    for (
      const count of [
        paused.carriedOver.tasks,
        paused.carriedOver.approvals,
        paused.carriedOver.questions,
      ]
    ) assert(Number.isInteger(count) && count >= 0);
    assertEquals(await switchRow(fixture), {
      state: "quiesced",
      reason: "update",
    });
    // New work waits, retryably, instead of being refused for good.
    assertEquals(await guard(fixture), "INSTALLATION_QUIESCED");

    const resumed = await resumeAfterUpdate(transact(fixture.pgDatabase));
    assertEquals(resumed.released, true);
    assertEquals(await updatePaused(fixture.pgDatabase), false);
    assertEquals(await guard(fixture), "open");
    assertEquals((await switchRow(fixture)).state, "off");

    // One audit row each way, with counts and no target of any effect.
    const [pause] = await audited(fixture, UPDATE_PAUSE_OPERATION);
    assertEquals(pause.details.reason, "update");
    assertEquals(
      JSON.stringify(await audited(fixture, UPDATE_RESUME_OPERATION)).includes(
        "secret-target",
      ),
      false,
    );
  }));

Deno.test("resuming twice, or with nothing paused, changes nothing and writes no second audit row", () =>
  withFixture(async (fixture) => {
    const idle = await resumeAfterUpdate(transact(fixture.pgDatabase));
    assertEquals(idle.released, false);
    await pauseForUpdate(transact(fixture.pgDatabase));
    assertEquals(
      (await resumeAfterUpdate(transact(fixture.pgDatabase))).released,
      true,
    );
    assertEquals(
      (await resumeAfterUpdate(transact(fixture.pgDatabase))).released,
      false,
    );
    assertEquals((await audited(fixture, UPDATE_RESUME_OPERATION)).length, 1);
  }));

Deno.test("a restore hold refuses the pause before the switch is touched", () =>
  withFixture(async (fixture) => {
    await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        applyRestoreFence(transaction, {
          backupName: "20261121T030000Z-update-test",
          cutoffAt: null,
        }),
    );
    const refusal = await assertRejects(
      () => pauseForUpdate(transact(fixture.pgDatabase)),
      UpdatePauseRefusal,
    );
    assertEquals(refusal.code, "INSTALLATION_RESTORING");
    assertEquals(await switchRow(fixture), undefined, "no switch was written");
  }));

Deno.test("a backup holding the switch refuses the pause, and a resume leaves that backup's hold alone", () =>
  withFixture(async (fixture) => {
    await holdInstallation(fixture.pgDatabase, { state: "draining" });
    const refusal = await assertRejects(
      () => pauseForUpdate(transact(fixture.pgDatabase)),
      UpdatePauseRefusal,
    );
    assertEquals(refusal.code, "MAINTENANCE_HELD");
    assertEquals(
      (await resumeAfterUpdate(transact(fixture.pgDatabase))).released,
      false,
    );
    assertEquals(await switchRow(fixture), {
      state: "draining",
      reason: "backup",
    });
  }));

Deno.test("work that does not go quiet in time gives the installation back and refuses with a timeout", () =>
  withFixture(async (fixture) => {
    // A zero wait: the settle window has not passed on the first look.
    const refusal = await assertRejects(
      () =>
        pauseForUpdate(transact(fixture.pgDatabase), {
          timeoutSeconds: 0,
          sleep: () => Promise.resolve(),
        }),
      UpdatePauseRefusal,
    );
    assertEquals(refusal.code, "DRAIN_TIMEOUT");
    assertEquals((await switchRow(fixture)).state, "off");
    assertEquals(await guard(fixture), "open");
  }));

Deno.test("a pause whose lease lapsed leaves nothing stuck, and a second pause takes it again", () =>
  withFixture(async (fixture) => {
    await pauseForUpdate(transact(fixture.pgDatabase));
    await fixture.pgDatabase.query(
      `update bakery.installation_maintenance
          set lease_expires_at = clock_timestamp() - interval '1 second'`,
    );
    assertEquals(
      await guard(fixture),
      "INSTALLATION_QUIESCED",
      "an unchecked lapse still holds",
    );
    await transact(fixture.pgDatabase)(settleLapsedUpdatePause);
    assertEquals(
      await guard(fixture),
      "open",
      "the checked lapse is the way out",
    );
    const again = await pauseForUpdate(transact(fixture.pgDatabase));
    assertEquals(again.state, "quiesced");
  }));

Deno.test("the counts and the unsure list name kinds and counts only, never a target", () =>
  withFixture(async (fixture) => {
    await seedEffect(
      fixture.pgDatabase,
      fixture.organizationId,
      "uncertain",
      "github.issue.create",
    );
    await seedEffect(
      fixture.pgDatabase,
      fixture.organizationId,
      "uncertain",
      "github.issue.create",
    );
    await seedEffect(
      fixture.pgDatabase,
      fixture.organizationId,
      "confirmed",
      "github.issue.comment.create",
    );
    const counts = await readUpdateCounts(transact(fixture.pgDatabase));
    assert(counts.outsideActionsUnsure >= 2);
    const unsure = await readUnsureActions(transact(fixture.pgDatabase));
    const create = unsure.find((a) => a.operation === "github.issue.create");
    assert(create !== undefined && create.count >= 2);
    assertEquals(
      unsure.some((a) => a.operation === "github.issue.comment.create"),
      false,
      "a confirmed action is not unsure",
    );
    assertEquals(JSON.stringify(unsure).includes("secret-target"), false);
    assert(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(create.since),
      create.since,
    );
  }));

type Checkpoint = {
  status: string;
  blocked_code: string | null;
  snapshot: {
    runs: {
      id: string;
      status: string;
      steps: string[];
      pauseRequested: boolean;
      cancelRequested: boolean;
      reservedUsd: string;
      settledUsd: string;
      consumedApprovalIds: string[];
    }[];
    questionIds: string[];
    approvalIds: string[];
    uncertainEffectIds: string[];
    fencedAttemptIds: string[];
  };
};

const checkpoints = async (fixture: WorkerFixture) =>
  (await fixture.pgDatabase.query<Checkpoint>(
    `select status, blocked_code, snapshot from bakery.update_checkpoints
      order by created_at`,
  )).rows;

async function seedQuestion(
  fixture: WorkerFixture,
  job: { conversationId: string; taskId: string; runId: string },
) {
  const inserted = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.questions
       (organization_id, kind, conversation_id, task_id, run_id, generation, prompt)
     values ($1, 'question', $2, $3, $4, 1, 'Which branch?')
     returning id`,
    [fixture.organizationId, job.conversationId, job.taskId, job.runId],
  );
  return inserted.rows[0].id;
}

async function refusedResume(fixture: WorkerFixture): Promise<string> {
  const refusal = await assertRejects(
    () => resumeAfterUpdate(transact(fixture.pgDatabase)),
    UpdatePauseRefusal,
  );
  return refusal.code;
}

async function pausedWithJob(fixture: WorkerFixture) {
  const job = await seedEligibleJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  await pauseForUpdate(transact(fixture.pgDatabase));
  return job;
}

Deno.test("a rollback pause that cannot wait for a broken release to go quiet still fences its claims, keeps the pause and checkpoints", () =>
  withFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "rollback-fence-holder",
    });
    const job = await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const assignment = await seedLegacyLeasedModelAttempt(
      fixture,
      worker,
      job.jobId,
    );
    const paused = await pauseForRollback(transact(fixture.pgDatabase), {
      timeoutSeconds: 0,
      sleep: () => Promise.resolve(),
    });
    assertEquals(paused.state, "quiesced");
    assertEquals(paused.drained, false);
    assertEquals(paused.attemptsFenced, 1);
    assertEquals(await switchRow(fixture), {
      state: "quiesced",
      reason: "update",
    });
    assertEquals(await guard(fixture), "INSTALLATION_QUIESCED");
    const [checkpoint] = await checkpoints(fixture);
    assertEquals(checkpoint.snapshot.fencedAttemptIds, [assignment.attemptId]);
    const [audit] = await audited(fixture, UPDATE_PAUSE_OPERATION);
    assertEquals(audit.details.rollback, true);
    assertEquals(audit.details.drained, false);

    assertEquals(
      (await resumeAfterUpdate(transact(fixture.pgDatabase))).released,
      true,
    );
    assertEquals(await guard(fixture), "open");
    const eventId = crypto.randomUUID();
    const response = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/attempts/${assignment.attemptId}/events`,
      eventBody(assignment, eventId, "1"),
      { idempotencyKey: eventId },
    );
    assertEquals(await problemCode(response), "LEASE_FENCED");
  }));

Deno.test("a rollback pause with no claimed work drains and says so in the result and the audit row", () =>
  withFixture(async (fixture) => {
    const paused = await pauseForRollback(transact(fixture.pgDatabase));
    assertEquals(paused.state, "quiesced");
    assertEquals(paused.drained, true);
    assertEquals(paused.attemptsFenced, 0);
    const [audit] = await audited(fixture, UPDATE_PAUSE_OPERATION);
    assertEquals(audit.details.rollback, true);
    assertEquals(audit.details.drained, true);
  }));

Deno.test("a rollback pause that fails after taking the switch gives the installation back", () =>
  withFixture(async (fixture) => {
    await assertRejects(
      () =>
        pauseForRollback(transact(fixture.pgDatabase), {
          sleep: () => Promise.reject(new Error("pause lost")),
        }),
      Error,
      "pause lost",
    );
    assertEquals((await switchRow(fixture)).state, "off");
    assertEquals(await guard(fixture), "open");
  }));

Deno.test("a rollback pause holds an outside action the broken release had in flight", () =>
  withFixture(async (fixture) => {
    await seedEffect(
      fixture.pgDatabase,
      fixture.organizationId,
      "submitted",
      "github.issue.create",
    );
    const paused = await pauseForRollback(transact(fixture.pgDatabase), {
      timeoutSeconds: 0,
      sleep: () => Promise.resolve(),
    });
    assertEquals(paused.effectsHeld, 1);
    const refusal = await assertRejects(
      () => resumeAfterUpdate(transact(fixture.pgDatabase)),
      UpdatePauseRefusal,
    );
    assertEquals(refusal.code, "UPDATE_EFFECT_UNCERTAIN");
    assertEquals(await guard(fixture), "INSTALLATION_QUIESCED");
  }));

Deno.test("a rollback pause is refused like an update's under a restore hold or a backup", () =>
  withFixture(async (fixture) => {
    await holdInstallation(fixture.pgDatabase, { state: "draining" });
    const refusal = await assertRejects(
      () =>
        pauseForRollback(transact(fixture.pgDatabase), {
          timeoutSeconds: 0,
          sleep: () => Promise.resolve(),
        }),
      UpdatePauseRefusal,
    );
    assertEquals(refusal.code, "MAINTENANCE_HELD");
    assertEquals(await switchRow(fixture), {
      state: "draining",
      reason: "backup",
    });
  }));

Deno.test("a pause fences a claim the old release still holds, so its holder is refused with LEASE_FENCED", () =>
  withFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "update-fence-holder",
    });
    const job = await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const assignment = await seedLegacyLeasedModelAttempt(
      fixture,
      worker,
      job.jobId,
    );
    await fixture.pgDatabase.query(
      `update bakery.job_attempts
          set lease_expires_at = clock_timestamp() - interval '1 second'
        where id = $1`,
      [assignment.attemptId],
    );
    const paused = await pauseForUpdate(transact(fixture.pgDatabase));
    assertEquals(paused.attemptsFenced, 1);
    const [checkpoint] = await checkpoints(fixture);
    assertEquals(checkpoint.snapshot.fencedAttemptIds, [assignment.attemptId]);
    const fenced = await fixture.pgDatabase.query<{
      attempt: string;
      moved: boolean;
    }>(
      `select attempt.status as attempt,
              job.current_fence > attempt.fence as moved
         from bakery.job_attempts attempt
         join bakery.jobs job on job.id = attempt.job_id
        where attempt.id = $1`,
      [assignment.attemptId],
    );
    assertEquals(fenced.rows[0], { attempt: "quarantined", moved: true });

    assertEquals(
      (await resumeAfterUpdate(transact(fixture.pgDatabase))).released,
      true,
    );
    const eventId = crypto.randomUUID();
    const response = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/attempts/${assignment.attemptId}/events`,
      eventBody(assignment, eventId, "1"),
      { idempotencyKey: eventId },
    );
    assertEquals(await problemCode(response), "LEASE_FENCED");
  }));

Deno.test("the checkpoint records each run's stage, flags, questions, approvals and consumed authority", () =>
  withFixture(async (fixture) => {
    const job = await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const question = await seedQuestion(fixture, job);
    await pauseForUpdate(transact(fixture.pgDatabase));
    const [checkpoint] = await checkpoints(fixture);
    assertEquals(checkpoint.status, "open");
    assertEquals(checkpoint.blocked_code, null);
    const run = checkpoint.snapshot.runs.find((r) => r.id === job.runId);
    assert(run !== undefined, "the open run is in the checkpoint");
    assert(run.status.length > 0);
    assert(run.steps.length >= 1, "its steps' stages are recorded");
    assertEquals(run.pauseRequested, false);
    assertEquals(run.cancelRequested, false);
    assertEquals(typeof run.reservedUsd, "string");
    assertEquals(typeof run.settledUsd, "string");
    assert(Array.isArray(run.consumedApprovalIds));
    assert(checkpoint.snapshot.questionIds.includes(question));
    assert(Array.isArray(checkpoint.snapshot.approvalIds));
  }));

Deno.test("a resume with nothing moved releases the pause and marks the checkpoint resumed", () =>
  withFixture(async (fixture) => {
    await pausedWithJob(fixture);
    const resumed = await resumeAfterUpdate(transact(fixture.pgDatabase));
    assertEquals(resumed.released, true);
    assertEquals((await checkpoints(fixture))[0].status, "resumed");
    assertEquals(await guard(fixture), "open");
  }));

Deno.test("a run whose stage moved during the pause blocks the resume and keeps the pause", () =>
  withFixture(async (fixture) => {
    const job = await pausedWithJob(fixture);
    await fixture.pgDatabase.query(
      `update bakery.run_steps set status = 'succeeded' where id = $1`,
      [job.runStepId],
    );
    assertEquals(await refusedResume(fixture), "UPDATE_STATE_MOVED");
    const [checkpoint] = await checkpoints(fixture);
    assertEquals([checkpoint.status, checkpoint.blocked_code], [
      "blocked",
      "UPDATE_STATE_MOVED",
    ]);
    assertEquals(await updatePaused(fixture.pgDatabase), true);
    assertEquals(await guard(fixture), "INSTALLATION_QUIESCED");
    assertEquals(
      await refusedResume(fixture),
      "UPDATE_STATE_MOVED",
      "a second resume is refused too",
    );
  }));

Deno.test("a new question, an answered question or a changed cancel flag blocks the resume", () =>
  withFixture(async (fixture) => {
    const job = await pausedWithJob(fixture);
    await seedQuestion(fixture, job);
    assertEquals(await refusedResume(fixture), "UPDATE_STATE_MOVED");
    await clearInstallationMaintenance(fixture.pgDatabase);

    await pauseForUpdate(transact(fixture.pgDatabase));
    await fixture.pgDatabase.query(
      `update bakery.questions set status = 'answered'
        where organization_id = $1 and task_id = $2`,
      [fixture.organizationId, job.taskId],
    );
    assertEquals(await refusedResume(fixture), "UPDATE_STATE_MOVED");
    await clearInstallationMaintenance(fixture.pgDatabase);

    await pauseForUpdate(transact(fixture.pgDatabase));
    await fixture.pgDatabase.query(
      `update bakery.jobs set cancel_requested_at = clock_timestamp()
        where id = $1`,
      [job.jobId],
    );
    assertEquals(await refusedResume(fixture), "UPDATE_STATE_MOVED");
    assertEquals(await updatePaused(fixture.pgDatabase), true);
  }));

Deno.test("a run's budget or a consumed approval that changed during the pause blocks the resume and keeps the pause", () =>
  withFixture(async (fixture) => {
    const job = await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const account = (await fixture.pgDatabase.query<{ id: string }>(
      `insert into bakery.budget_accounts (
         organization_id, scope, run_id, period_start, period_end, limit_usd,
         reserved_usd, settled_usd
       ) values ($1, 'run', $2, now() - interval '1 day',
         now() + interval '1 day', 10, 1, 0)
       returning id`,
      [fixture.organizationId, job.runId],
    )).rows[0].id;
    const approval = await seedQuestion(fixture, job);
    await fixture.pgDatabase.query(
      `update bakery.questions set status = 'answered' where id = $1`,
      [approval],
    );

    await pauseForUpdate(transact(fixture.pgDatabase));
    await fixture.pgDatabase.query(
      `update bakery.budget_accounts set reserved_usd = 2 where id = $1`,
      [account],
    );
    assertEquals(await refusedResume(fixture), "UPDATE_STATE_MOVED");
    assertEquals(await updatePaused(fixture.pgDatabase), true);
    await clearInstallationMaintenance(fixture.pgDatabase);

    await pauseForUpdate(transact(fixture.pgDatabase));
    await fixture.pgDatabase.query(
      `update bakery.budget_accounts set settled_usd = 1 where id = $1`,
      [account],
    );
    assertEquals(await refusedResume(fixture), "UPDATE_STATE_MOVED");
    await clearInstallationMaintenance(fixture.pgDatabase);

    await pauseForUpdate(transact(fixture.pgDatabase));
    await fixture.pgDatabase.query(
      `update bakery.questions set consumed_by_run_id = $2 where id = $1`,
      [approval, job.runId],
    );
    assertEquals(await refusedResume(fixture), "UPDATE_STATE_MOVED");
    const blocked = (await checkpoints(fixture)).at(-1)!;
    assertEquals([blocked.status, blocked.blocked_code], [
      "blocked",
      "UPDATE_STATE_MOVED",
    ]);
    assertEquals(await updatePaused(fixture.pgDatabase), true);
  }));

Deno.test("an outside action that became uncertain during the pause blocks the resume with the uncertain code", () =>
  withFixture(async (fixture) => {
    await pausedWithJob(fixture);
    await seedEffect(
      fixture.pgDatabase,
      fixture.organizationId,
      "uncertain",
      "github.issue.create",
    );
    assertEquals(await refusedResume(fixture), "UPDATE_EFFECT_UNCERTAIN");
    const [checkpoint] = await checkpoints(fixture);
    assertEquals(checkpoint.blocked_code, "UPDATE_EFFECT_UNCERTAIN");
    assertEquals(await updatePaused(fixture.pgDatabase), true);
  }));

const lapse = (fixture: WorkerFixture) =>
  fixture.pgDatabase.query(
    `update bakery.installation_maintenance
        set lease_expires_at = clock_timestamp() - interval '1 second'`,
  );

async function claimAfterLapse(fixture: WorkerFixture, name: string) {
  const worker = await registeredWorker(fixture, { name });
  const claimKey = crypto.randomUUID();
  return await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/claims",
    {
      claimKey,
      workerHostId: worker.registration.workerHostId,
      capabilities: workerFixtureCapabilities,
    },
    { idempotencyKey: claimKey },
  );
}

Deno.test("a lapsed pause whose run moved refuses claims with the typed code and blocks the checkpoint", () =>
  withFixture(async (fixture) => {
    const job = await pausedWithJob(fixture);
    await fixture.pgDatabase.query(
      `update bakery.run_steps set status = 'succeeded' where id = $1`,
      [job.runStepId],
    );
    await lapse(fixture);
    const response = await claimAfterLapse(fixture, "update-lapse-moved");
    assertEquals(response.status, 503);
    assertEquals(await problemCode(response), "UPDATE_STATE_MOVED");
    const [checkpoint] = await checkpoints(fixture);
    assertEquals([checkpoint.status, checkpoint.blocked_code], [
      "blocked",
      "UPDATE_STATE_MOVED",
    ]);
    const attempts = await fixture.pgDatabase.query(
      `select 1 from bakery.job_attempts where job_id = $1`,
      [job.jobId],
    );
    assertEquals(attempts.rows.length, 0, "no claim was granted");
    assertEquals(await guard(fixture), "INSTALLATION_QUIESCED");
    assertEquals(await refusedResume(fixture), "UPDATE_STATE_MOVED");

    const accepted = await resumeAfterUpdate(transact(fixture.pgDatabase), {
      acceptMoved: true,
    });
    assertEquals(accepted.released, true, "a person can still let work go");
    assertEquals(await guard(fixture), "open");
  }));

Deno.test("a lapsed pause with nothing moved resumes cleanly on the next claim", () =>
  withFixture(async (fixture) => {
    await pausedWithJob(fixture);
    await lapse(fixture);
    const response = await claimAfterLapse(fixture, "update-lapse-clean");
    assert(response.status !== 503, `${response.status}`);
    await response.body?.cancel();
    assertEquals((await checkpoints(fixture))[0].status, "resumed");
    assertEquals((await switchRow(fixture)).state, "off");
    assertEquals(await guard(fixture), "open");
  }));

const HELD_KIND = "github.issue.create";

async function inFlightOnFencedAttempt(fixture: WorkerFixture, name: string) {
  const worker = await registeredWorker(fixture, { name });
  const job = await seedEligibleJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  const assignment = await seedLegacyLeasedModelAttempt(
    fixture,
    worker,
    job.jobId,
  );
  await fixture.pgDatabase.query(
    `update bakery.job_attempts
        set lease_expires_at = clock_timestamp() - interval '1 second'
      where id = $1`,
    [assignment.attemptId],
  );
  const effect = await seedEffect(
    fixture.pgDatabase,
    fixture.organizationId,
    "submitted",
    HELD_KIND,
  );
  await fixture.pgDatabase.query(
    `update bakery.external_effects
        set run_step_id = $2, dispatch_generation = 1,
            lease_expires_at = clock_timestamp() + interval '5 minutes'
      where id = $1`,
    [effect, job.runStepId],
  );
  return { job, assignment, effect };
}

const effectRow = async (fixture: WorkerFixture, id: string) =>
  (await fixture.pgDatabase.query<{
    status: string;
    generation: number;
    evidence: Record<string, unknown> | null;
  }>(
    `select status, dispatch_generation as generation,
            reconciliation_evidence as evidence
       from bakery.external_effects where id = $1`,
    [id],
  )).rows[0];

async function claimable(fixture: WorkerFixture, id: string) {
  const generation = (await effectRow(fixture, id)).generation;
  return await withPgTransaction(fixture.pgDatabase, async (transaction) => {
    const claims = await Promise.all(
      [generation - 1, generation].map((expected) =>
        casClaim(transaction, fixture.organizationId, id, expected, 30)
      ),
    );
    return claims.some((claim) => claim !== null);
  });
}

async function reconcileConfirmed(fixture: WorkerFixture, id: string) {
  await withPgTransaction(fixture.pgDatabase, async (transaction) => {
    const leased = await casReconcileLease(
      transaction,
      fixture.organizationId,
      id,
      30,
    );
    assert(leased !== null, "the held action can be checked");
    const checked = await recordReconcileCheck(
      transaction,
      fixture.organizationId,
      id,
      leased.version,
      {
        confirmed: { remoteId: null, safeResult: null },
        evidence: { source: "test" },
      },
    );
    assertEquals(checked?.status, "confirmed");
  });
}

Deno.test("an outside action in flight on a fenced attempt is held the way a restore holds it, listed, and cannot be sent again", () =>
  withFixture(async (fixture) => {
    const { effect } = await inFlightOnFencedAttempt(
      fixture,
      "update-held-effect",
    );
    const prepared = await seedEffect(
      fixture.pgDatabase,
      fixture.organizationId,
      "prepared",
      HELD_KIND,
    );
    const paused = await pauseForUpdate(transact(fixture.pgDatabase));
    assertEquals(paused.attemptsFenced, 1);
    assertEquals(paused.effectsHeld, 1);
    assert(paused.carriedOver.outsideActionsUnsure >= 1);

    const held = await effectRow(fixture, effect);
    assertEquals(held.status, "uncertain");
    assertEquals(
      held.generation,
      2,
      "a late outcome of the old send is fenced",
    );
    assertEquals(held.evidence, {
      source: "update",
      reason: "outcome_unknown_after_update",
      previousStatus: "submitted",
      checkpointId: paused.checkpointId,
    });
    assertEquals(
      (await effectRow(fixture, prepared)).status,
      "prepared",
      "an action that was never sent is not held",
    );
    const [checkpoint] = await checkpoints(fixture);
    assertEquals(
      (checkpoint.snapshot as { heldEffectIds?: string[] }).heldEffectIds,
      [effect],
    );
    const unsure = await readUnsureActions(transact(fixture.pgDatabase));
    assert(unsure.some((kind) => kind.operation === HELD_KIND));
    assertEquals(await claimable(fixture, effect), false);
    const [pause] = await audited(fixture, UPDATE_PAUSE_OPERATION);
    assertEquals(pause.details.effectsHeld, 1);
  }));

Deno.test("a held outside action refuses every resume until it is reconciled, then the resume proceeds", () =>
  withFixture(async (fixture) => {
    const { effect } = await inFlightOnFencedAttempt(
      fixture,
      "update-held-reconcile",
    );
    await pauseForUpdate(transact(fixture.pgDatabase));
    assertEquals(await refusedResume(fixture), "UPDATE_EFFECT_UNCERTAIN");
    assertEquals(await refusedResume(fixture), "UPDATE_EFFECT_UNCERTAIN");
    const [blocked] = await checkpoints(fixture);
    assertEquals([blocked.status, blocked.blocked_code], [
      "blocked",
      "UPDATE_EFFECT_UNCERTAIN",
    ]);
    assertEquals(await guard(fixture), "INSTALLATION_QUIESCED");
    assertEquals(await claimable(fixture, effect), false);

    await reconcileConfirmed(fixture, effect);
    const resumed = await resumeAfterUpdate(transact(fixture.pgDatabase));
    assertEquals(resumed.released, true);
    assertEquals((await checkpoints(fixture))[0].status, "resumed");
    assertEquals(await guard(fixture), "open");
  }));

Deno.test("a lapsed pause with a held outside action refuses claims and keeps the action held", () =>
  withFixture(async (fixture) => {
    const { effect } = await inFlightOnFencedAttempt(
      fixture,
      "update-held-lapse",
    );
    await pauseForUpdate(transact(fixture.pgDatabase));
    await lapse(fixture);
    const response = await claimAfterLapse(fixture, "update-held-lapse-claim");
    assertEquals(response.status, 503);
    assertEquals(await problemCode(response), "UPDATE_EFFECT_UNCERTAIN");
    assertEquals((await effectRow(fixture, effect)).status, "uncertain");
    assertEquals(await claimable(fixture, effect), false);
  }));

Deno.test("going back with a held outside action keeps it held: the resume refuses, and a person letting work go neither sends nor forgets it", () =>
  withFixture(async (fixture) => {
    const { effect } = await inFlightOnFencedAttempt(
      fixture,
      "update-held-undo",
    );
    await pauseForUpdate(transact(fixture.pgDatabase));
    assertEquals(await refusedResume(fixture), "UPDATE_EFFECT_UNCERTAIN");
    const accepted = await resumeAfterUpdate(transact(fixture.pgDatabase), {
      acceptMoved: true,
    });
    assertEquals(accepted.released, true);
    assertEquals((await effectRow(fixture, effect)).status, "uncertain");
    assertEquals(await claimable(fixture, effect), false);
    const unsure = await readUnsureActions(transact(fixture.pgDatabase));
    assert(unsure.some((kind) => kind.operation === HELD_KIND));
  }));
