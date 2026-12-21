import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
} from "../helpers/assert.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { readPlanHost } from "../../apps/server/src/modules/delivery/plan-host.ts";
import { allowMoreRepeatRounds } from "../../apps/server/src/modules/delivery/repeat-limit-decision.ts";
import { readLimitStop } from "../../apps/server/src/modules/workflow-adapter/limit-stop.ts";
import { createRepairAllowance } from "../../apps/server/src/modules/delivery/repair-allowance-action.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { pinWorkflowRuntime } from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { seedFundedModelJob } from "../helpers/funded-model-job.ts";
import {
  audit,
  rows,
  seedPlanRun,
  setRow,
  state,
  taskRead,
} from "../helpers/plan-run.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { compiled, noop } from "../helpers/workflow-interpreter.ts";

// #30 E3b-2a. For a compiled-plan run the engine's findNext asks the run's own
// interpreter revision, appends the next step row on demand, and ends the run
// when the plan is finished or halted. The funded fixture gives a run with one
// open row; the plan is shaped so that row is the plan's first dispatch.

const chain = () =>
  compiled([
    noop("first"),
    noop("second", { needs: ["first"], with: { carried: "$step.first.n" } }),
  ]);

const repeating = () =>
  compiled([{
    id: "loop",
    repeat: {
      max: 3,
      seed: { currentCandidate: { n: 0 } },
      until: "$repeat.currentCandidate.n >= 2",
      steps: [noop("bump", { with: { n: "$repeat.currentCandidate.n" } })],
      outputs: { currentCandidate: { n: "$step.loop.bump.next" } },
    },
  }, noop("report", { with: { outcome: "$step.loop.outcome" } })]);

test("the first dispatch finds its row and returns its key, again and again", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    const key = await seeded.repository.findNext(
      seeded.job.runId,
      seeded.owner,
    );
    assertEquals(key, {
      runId: seeded.job.runId,
      stepKey: seeded.firstKey,
      iteration: 0,
      actionVersion: seeded.versionId,
    });
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      key,
    );
    assertEquals((await rows(fixture, seeded)).length, 1);
    assertEquals((await state(fixture, seeded)).run.status, "running");
  }));

test("when a step completes the next row is appended on demand with the resolved input", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 7 });
    const key = await seeded.repository.findNext(
      seeded.job.runId,
      seeded.owner,
    );
    assertEquals(key?.stepKey, "second");
    assertEquals(key?.iteration, 0);
    const after = await rows(fixture, seeded);
    assertEquals(after.map((row) => [row.stepKey, row.status]), [
      [seeded.firstKey, "completed"],
      ["second", "pending"],
    ]);
    assert(after[1].position > after[0].position);
    assertEquals((after[1].input as { carried: number }).carried, 7);
    // A replay finds the same row instead of appending another.
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      key,
    );
    assertEquals((await rows(fixture, seeded)).length, 2);
  }));

test("the plan reads $task from the run's frozen snapshot, not from the live task", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(
      fixture,
      await compiled([
        noop("first"),
        noop("second", { needs: ["first"], with: { title: "$task.title" } }),
      ]),
    );
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set snapshot = jsonb_set(snapshot, '{task}', '{"title":"frozen title"}'::jsonb)
        where id = $1`,
      [seeded.job.runId],
    );
    await fixture.pgDatabase.query(
      `update bakery.tasks set title = 'edited after the run started' where id = $1`,
      [seeded.job.taskId],
    );
    await setRow(fixture, seeded, seeded.firstKey, "completed", {});
    await seeded.repository.findNext(seeded.job.runId, seeded.owner);
    const second = (await rows(fixture, seeded)).find((row) =>
      row.stepKey === "second"
    );
    assertEquals(second?.input, { title: "frozen title" });
  }));

test("a finished plan ends the run and its task as completed and returns no key", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    await seeded.repository.findNext(seeded.job.runId, seeded.owner);
    await setRow(fixture, seeded, "second", "completed", {});
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      undefined,
    );
    const end = await state(fixture, seeded);
    assertEquals(end.run.status, "completed");
    assert(end.run.finishedAt !== null);
    assertEquals(end.run.owner, null);
    assertEquals(end.task.status, "completed");
  }));

test("a step that fails outside a repeat halts the plan: the run and its task fail", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "failed");
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      undefined,
    );
    const end = await state(fixture, seeded);
    assertEquals(end.run.status, "failed");
    assertEquals(end.task.status, "failed");
    assertEquals(await audit(fixture, seeded), ["step_halted"]);
  }));

test("a failed repeat iteration is an outcome, not the end of the run", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await repeating());
    await setRow(fixture, seeded, seeded.firstKey, "failed");
    const key = await seeded.repository.findNext(
      seeded.job.runId,
      seeded.owner,
    );
    assert(key !== undefined, "the plan goes on");
    assert(key.stepKey !== seeded.firstKey);
    assertEquals((await state(fixture, seeded)).run.status, "running");
    assertEquals((await rows(fixture, seeded)).length, 2);
  }));

test("a repeat that uses its allow below its max stops the run with limit_reached, and goes no further (#419)", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(
      fixture,
      await compiled([{
        id: "loop",
        repeat: {
          max: 3,
          allow: 1,
          seed: { currentCandidate: { n: 0 } },
          until: "$repeat.currentCandidate.n >= 99",
          steps: [noop("bump", { with: { n: "$repeat.currentCandidate.n" } })],
          outputs: { currentCandidate: { n: "$step.loop.bump.next" } },
        },
      }, noop("report", { with: { outcome: "$step.loop.outcome" } })]),
    );
    await setRow(fixture, seeded, seeded.firstKey, "completed", { next: 1 });
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      undefined,
    );
    const end = await state(fixture, seeded);
    assertEquals(end.run.status, "failed");
    assertEquals(await audit(fixture, seeded), ["limit_reached"]);
    assertEquals((await rows(fixture, seeded)).length, 1);
  }));

type WorkerFixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

async function limitStopWorld(fixture: WorkerFixture) {
  const seeded = await seedPlanRun(
    fixture,
    await compiled([{
      id: "loop",
      repeat: {
        max: 3,
        allow: 1,
        seed: { currentCandidate: { n: 0 } },
        until: "$repeat.currentCandidate.n >= 99",
        steps: [noop("bump", { with: { n: "$repeat.currentCandidate.n" } })],
        outputs: { currentCandidate: { n: "$step.loop.bump.next" } },
      },
    }, noop("report", { with: { outcome: "$step.loop.outcome" } })]),
  );
  const repository = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    planHost: readPlanHost,
  });
  const decide = (tries: number) =>
    withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        allowMoreRepeatRounds(transaction, {
          organizationId: fixture.organizationId,
          principalId: fixture.principalId,
          runId: seeded.job.runId,
          tries,
          requestId: crypto.randomUUID(),
          traceId: crypto.randomUUID(),
        }),
    );
  const viaAction = (tries: number) =>
    withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        createRepairAllowance(
          {
            transaction,
            authority: {
              organizationId: fixture.organizationId,
              subject: { principalId: fixture.principalId },
            },
            params: { id: seeded.job.runId },
            requestId: crypto.randomUUID(),
            traceId: crypto.randomUUID(),
          } as unknown as ActionContext,
          { tries },
        ),
    );
  const resume = async () => {
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs set status = 'running' where id = $1`,
      [seeded.job.runId],
    );
    const owner = await repository.acquireEngineOwner(
      seeded.job.runId,
      `resume-${crypto.randomUUID()}`,
      60_000,
    );
    assert(owner !== undefined);
    return owner;
  };
  const ledger = async () =>
    (await fixture.pgDatabase.query<{ detail: Record<string, unknown> }>(
      `select detail from bakery.decisions_ledger
        where run_id = $1 and kind = 'limit_change' order by decided_at, id`,
      [seeded.job.runId],
    )).rows.map((row) => row.detail);
  return { seeded, repository, decide, viaAction, resume, ledger };
}

test("a limit decision resumes a run stopped at a repeat's allow, round by round, never past max (#419)", () =>
  withWorkerFixture(async (fixture) => {
    const { seeded, repository, decide, viaAction, resume, ledger } =
      await limitStopWorld(fixture);

    await assertRejects(() => decide(1), Error);

    await setRow(fixture, seeded, seeded.firstKey, "completed", { next: 1 });
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      undefined,
    );
    assertEquals((await state(fixture, seeded)).run.status, "failed");

    const first = await decide(1);
    assertEquals([first.repeatKey, first.addedTries], ["loop", 1]);
    assertEquals(await ledger(), [{
      repeatKey: "loop",
      previous: 1,
      next: 2,
      addedTries: 1,
      max: 3,
    }]);
    assertEquals((await state(fixture, seeded)).run.status, "queued");

    assertEquals((await decide(1)).decisionId, first.decisionId);
    const retried = await viaAction(1);
    assertEquals(retried, {
      runId: seeded.job.runId,
      kind: "repeat_limit",
      addedTries: 1,
      decisionId: first.decisionId,
      repeatKey: "loop",
    });
    assertEquals((await ledger()).length, 1);
    assertEquals((await state(fixture, seeded)).run.status, "queued");

    const afterFirst = await resume();
    const second = await repository.findNext(seeded.job.runId, afterFirst);
    assertEquals(second?.stepKey, "loop@2.bump");
    await setRow(fixture, seeded, "loop@2.bump", "completed", { next: 2 });
    assertEquals(
      await repository.findNext(seeded.job.runId, afterFirst),
      undefined,
    );
    assertEquals((await state(fixture, seeded)).run.status, "failed");
    assertEquals(await audit(fixture, seeded), [
      "limit_reached",
      "limit_reached",
    ]);

    const last = await decide(5);
    assertEquals(last.addedTries, 1);
    assertNotEquals(last.decisionId, first.decisionId);
    assertEquals((await viaAction(5)).decisionId, last.decisionId);
    assertEquals((await ledger()).length, 2);
    const afterLast = await resume();
    const third = await repository.findNext(seeded.job.runId, afterLast);
    assertEquals(third?.stepKey, "loop@3.bump");
    await setRow(fixture, seeded, "loop@3.bump", "completed", { next: 3 });
    const report = await repository.findNext(seeded.job.runId, afterLast);
    assertEquals(report?.stepKey, "report");
    assertEquals(
      (await rows(fixture, seeded)).map((row) => row.stepKey),
      [seeded.firstKey, "loop@2.bump", "loop@3.bump", "report"],
    );
    assertEquals((await ledger()).length, 2);
  }));

test("a step that really fails after an answered stop leaves no stop to serve or answer (#419)", () =>
  withWorkerFixture(async (fixture) => {
    const { seeded, repository, decide, viaAction, resume, ledger } =
      await limitStopWorld(fixture);
    const stopOf = () =>
      withPgTransaction(
        fixture.pgDatabase,
        (transaction) =>
          readLimitStop(
            transaction,
            fixture.organizationId,
            seeded.job.runId,
          ),
      );
    await setRow(fixture, seeded, seeded.firstKey, "completed", { next: 1 });
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      undefined,
    );
    assertEquals(await stopOf(), {
      repeatKey: "loop",
      iterations: 1,
      allowed: 1,
      max: 3,
    });
    await decide(1);
    assertEquals(await stopOf(), undefined);

    const owner = await resume();
    await repository.findNext(seeded.job.runId, owner);
    await setRow(fixture, seeded, "loop@2.bump", "completed", { next: 99 });
    const report = await repository.findNext(seeded.job.runId, owner);
    assertEquals(report?.stepKey, "report");
    await setRow(fixture, seeded, "report", "failed");
    assertEquals(
      await repository.findNext(seeded.job.runId, owner),
      undefined,
    );
    assertEquals((await state(fixture, seeded)).run.status, "failed");
    assertEquals((await audit(fixture, seeded)).sort(), [
      "limit_reached",
      "step_halted",
    ]);

    assertEquals(await stopOf(), undefined);
    const refused = await assertRejects(() => viaAction(1), StandardError);
    assertEquals(refused.code, "STATE_CONFLICT");
    await assertRejects(() => decide(1), StandardError);
    assertEquals((await ledger()).length, 1);
    assertEquals((await state(fixture, seeded)).run.status, "failed");
  }));

test("an event wait is not run yet: the run fails with a stable code in the audit log", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(
      fixture,
      await compiled([{
        id: "pause",
        wait: { event: "question.answered", timeout: "5m" },
      }]),
    );
    // The seeded row is renamed to the wait's key; the wait is still the dispatch.
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      undefined,
    );
    assertEquals((await state(fixture, seeded)).run.status, "failed");
    assertEquals(await audit(fixture, seeded), ["plan_wait_unsupported"]);
  }));

test("a human.approval wait is admitted and waits instead of failing the run", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(
      fixture,
      await compiled([
        noop("first"),
        {
          id: "signoff",
          needs: ["first"],
          uses: "human.approval",
          with: { prompt: "Ship it?" },
        },
      ]),
    );
    // The first step completes, so the plan reaches the approval wait.
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    const key = await seeded.repository.findNext(
      seeded.job.runId,
      seeded.owner,
    );
    assert(key !== undefined, "the plan reaches the approval wait");
    assertEquals(key.stepKey, "signoff");
    // Unlike an event wait with no producer, an approval wait does NOT fail the
    // run: it is a row without a job, waiting for a person.
    assertEquals((await state(fixture, seeded)).run.status, "running");
    assertEquals(await audit(fixture, seeded), []);
    const stored = await fixture.pgDatabase.query<{
      status: string;
      dispatch: { wait?: { approvalId?: string } } | null;
    }>(
      `select status, dispatch from bakery.run_steps
        where run_id = $1 and step_key = 'signoff'`,
      [seeded.job.runId],
    );
    assertEquals(stored.rows.length, 1, "the approval wait is one row");
    assertEquals(stored.rows[0].status, "waiting");
    const approvalId = stored.rows[0].dispatch?.wait?.approvalId;
    assert(approvalId, "the wait pins the approval the engine created");
  }));

test("an approval wait that is never answered expires instead of running forever", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(
      fixture,
      await compiled([
        noop("first"),
        {
          id: "signoff",
          needs: ["first"],
          uses: "human.approval",
          with: { prompt: "Ship it?" },
        },
      ]),
    );
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    const key = await seeded.repository.findNext(
      seeded.job.runId,
      seeded.owner,
    );
    assert(key !== undefined, "the plan reaches the approval wait");
    assertEquals(key.stepKey, "signoff");

    // The fixture's lease is short; renew it so that what fails, if anything
    // does, is the ceiling rather than the lease lapsing mid-assertion.
    const owner = { ...seeded.owner, leaseMs: 600_000 };
    assert(
      await seeded.repository.renewEngineOwner(owner),
      "the engine holds the run",
    );
    // Undecided is a normal state, not an error: the engine polls on it. The
    // old throw here made expiry unreachable, so this assertion is the [High].
    assertEquals(
      await seeded.repository.completeApprovalWait(key, owner),
      false,
      "an unanswered approval reports not-yet, so the caller can keep polling",
    );
    const fresh = await seeded.repository.readWait(key);
    assertEquals(fresh?.kind, "approval");
    assertEquals(fresh?.expired, false, "a fresh wait has not expired");

    // Age the wait past its window by moving its start back, which is how time
    // passing is expressed against a database-clock ceiling without faking the
    // clock: the row's own start is what the ceiling measures from.
    await fixture.pgDatabase.query(
      `update bakery.run_steps
          set started_at = clock_timestamp() - interval '8 days'
        where run_id = $1 and step_key = 'signoff'`,
      [seeded.job.runId],
    );
    const aged = await seeded.repository.readWait(key);
    assertEquals(aged?.expired, true, "past its window the wait has expired");

    // The ceiling FIRES on the production path: the step settles and the run
    // ends failed. It is never approved by silence (§19.3).
    assertEquals(
      await seeded.repository.expireApprovalWait(key, owner),
      true,
      "an expired wait settles",
    );
    const settled = await fixture.pgDatabase.query<{
      status: string;
      error: { code?: string } | null;
    }>(
      `select status, error from bakery.run_steps
        where run_id = $1 and step_key = 'signoff'`,
      [seeded.job.runId],
    );
    assertEquals(settled.rows[0].status, "failed");
    assertEquals(settled.rows[0].error?.code, "APPROVAL_EXPIRED");
    const run = await state(fixture, seeded);
    assertEquals(run.run.status, "failed", "the run does not stay running");
    assertEquals((await taskRead(fixture, seeded)).stopped, true);

    // Expiring is idempotent at the row level: a settled step is left alone, so
    // a second activation reading the same wait cannot rewrite the record.
    const again = await fixture.pgDatabase.query<{ status: string }>(
      `select status from bakery.run_steps
        where run_id = $1 and step_key = 'signoff'`,
      [seeded.job.runId],
    );
    assertEquals(
      again.rows[0].status,
      "failed",
      "the settled row is unchanged",
    );
  }));

test("a plan that cannot be read fails the run with the interpreter's code, not a hang", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    // The run's pin now names another document: the revision is deployed but
    // the frozen document no longer matches it.
    const pin = await pinWorkflowRuntime(await compiled([noop("elsewhere")]));
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set snapshot = jsonb_set(snapshot, '{runtime,pin}', $2::jsonb)
        where id = $1`,
      [seeded.job.runId, JSON.stringify(pin)],
    );
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      undefined,
    );
    assertEquals((await state(fixture, seeded)).run.status, "failed");
    assertEquals((await state(fixture, seeded)).task.status, "failed");
    assertEquals(await audit(fixture, seeded), ["pin_mismatch"]);
  }));

test("a plan run needs the engine owner to be asked", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await assertRejects(
      () => seeded.repository.findNext(seeded.job.runId, undefined),
      Error,
      "WORKFLOW_ENGINE_OWNER_LOST",
    );
    await assertRejects(
      () =>
        seeded.repository.findNext(seeded.job.runId, {
          ...seeded.owner,
          token: "someone-else",
        }),
      Error,
      "WORKFLOW_ENGINE_OWNER_LOST",
    );
    assertEquals((await rows(fixture, seeded)).length, 1);
  }));

test("a run that is no longer open has no next step, and its old owner is refused", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs set status = 'canceled', finished_at = now() where id = $1`,
      [seeded.job.runId],
    );
    await assertRejects(
      () => seeded.repository.findNext(seeded.job.runId, seeded.owner),
      Error,
      "WORKFLOW_ENGINE_OWNER_LOST",
    );
    // Asked without a fence (a read for recovery), there is simply no next step.
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, undefined),
      undefined,
    );
    assertEquals((await rows(fixture, seeded)).length, 1);
  }));

test("the engine owner fence: an ended and released run answers none, a lost owner on a live run throws, an active owner is served", () =>
  withWorkerFixture(async (fixture) => {
    const live = await seedPlanRun(fixture, await chain());
    const active = await live.repository.findNext(live.job.runId, live.owner);
    assertEquals(active?.stepKey, live.firstKey);
    assertEquals(
      (await live.repository.findNextSet(live.job.runId, live.owner)).length,
      1,
    );
    const stale = { ...live.owner, token: "someone-else" };
    await assertRejects(
      () => live.repository.findNext(live.job.runId, stale),
      Error,
      "WORKFLOW_ENGINE_OWNER_LOST",
    );
    await assertRejects(
      () => live.repository.findNextSet(live.job.runId, stale),
      Error,
      "WORKFLOW_ENGINE_OWNER_LOST",
    );

    const ended = await seedPlanRun(fixture, await chain());
    await setRow(fixture, ended, ended.firstKey, "completed", { n: 1 });
    await ended.repository.findNext(ended.job.runId, ended.owner);
    await setRow(fixture, ended, "second", "completed", {});
    assertEquals(
      await ended.repository.findNext(ended.job.runId, ended.owner),
      undefined,
    );
    const end = await state(fixture, ended);
    assertEquals(end.run.status, "completed");
    assertEquals(end.run.owner, null);
    assertEquals(
      await ended.repository.findNext(ended.job.runId, ended.owner),
      undefined,
    );
    assertEquals(
      await ended.repository.findNextSet(ended.job.runId, ended.owner),
      [],
    );
  }));

test("an engine failure between plan steps ends the run, by owner object and by token", () =>
  withWorkerFixture(async (fixture) => {
    for (const byToken of [false, true]) {
      const seeded = await seedPlanRun(fixture, await chain());
      await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
      await setRow(fixture, seeded, "second", "completed", {});
      await seeded.repository.markEngineFailure(
        seeded.job.runId,
        "ATTEMPT_BUDGET_EXHAUSTED:no attempts left",
        byToken ? seeded.owner.token : seeded.owner,
      );
      assertEquals((await state(fixture, seeded)).run.status, "failed");
      assertEquals((await state(fixture, seeded)).task.status, "failed");
      assertEquals(await audit(fixture, seeded), ["ATTEMPT_BUDGET_EXHAUSTED"]);
    }
  }));

test("a failed push step keeps its whole multi-line reason on the step", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    const message = [
      "git push https://[redacted]@github.com/acme/app.git abc:refs/heads/x exited 1: remote: first line",
      "remote: second line: denied",
    ].join("\n");
    await seeded.repository.markEngineFailure(
      seeded.job.runId,
      `RUN_BRANCH_PUSH_FAILED:${message}`,
      seeded.owner,
    );
    const settled = await fixture.pgDatabase.query<{
      status: string;
      error: { code: string; message: string };
    }>(
      `select status, error from bakery.run_steps
        where run_id = $1 and step_key = $2`,
      [seeded.job.runId, seeded.firstKey],
    );
    assertEquals(settled.rows[0].status, "failed");
    assertEquals(settled.rows[0].error, {
      code: "RUN_BRANCH_PUSH_FAILED",
      message,
    });
    assertEquals((await state(fixture, seeded)).run.status, "failed");
  }));

test("a run admitted without a plan gets nothing to run", () =>
  withWorkerFixture(async (fixture) => {
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const repository = createBakeryPostgresWorkflowRepository({
      database: fixture.pgDatabase,
      maxAttempts: 3,
    });
    const owner = await repository.acquireEngineOwner(
      job.runId,
      `e3b2a-${crypto.randomUUID()}`,
      60_000,
    );
    assert(owner !== undefined);
    assertEquals(await repository.findNext(job.runId, owner), undefined);
    assertEquals(await repository.findNextSet(job.runId, owner), []);
  }));

// --- coverage QA found missing at 28e62793 (#282 review), each pinned by a mutant

test("six engines asking at once for the same completed step get one key and one appended row", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    const results = await Promise.all(
      Array.from(
        { length: 6 },
        () => seeded.repository.findNext(seeded.job.runId, seeded.owner),
      ),
    );
    const keys = results.map((key) => `${key?.stepKey}#${key?.iteration}`);
    assertEquals(new Set(keys).size, 1, JSON.stringify(keys));
    const stored = await rows(fixture, seeded);
    assertEquals(stored.length, 2);
    // Positions follow one another: the appended row is the next position.
    assertEquals(stored.map((row) => row.position), [1, 2]);
  }));

test("findNext waiting behind a committing cancel appends nothing and ends nothing", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let canceled = false;
    const holder = withPgTransaction(fixture.pgDatabase, async (tx) => {
      await tx.query(
        `update bakery.workflow_runs set status = 'canceled', finished_at = now() where id = $1`,
        [seeded.job.runId],
      );
      canceled = true;
      await gate;
    });
    while (!canceled) await new Promise((resolve) => setTimeout(resolve, 10));
    // The cancel is uncommitted and holds the run row: the engine's question
    // waits for it instead of reading a run that is about to be canceled.
    const asked = seeded.repository.findNext(seeded.job.runId, seeded.owner)
      .then((key) => ({ key }), (error) => ({ error: String(error) }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await holder;
    await asked;
    assertEquals((await rows(fixture, seeded)).length, 1);
    assertEquals((await state(fixture, seeded)).run.status, "canceled");
    assertEquals(await audit(fixture, seeded), []);
  }));

for (
  const [label, sql] of [
    ["the task is missing from the snapshot", `snapshot = snapshot - 'task'`],
    [
      "the task is an array",
      `snapshot = jsonb_set(snapshot, '{task}', '[]'::jsonb)`,
    ],
    [
      "the runtime is a string",
      `snapshot = jsonb_set(snapshot, '{runtime}', '"x"'::jsonb)`,
    ],
    [
      "the runtime is null",
      `snapshot = jsonb_set(snapshot, '{runtime}', 'null'::jsonb)`,
    ],
    [
      "the runtime is an empty object",
      `snapshot = jsonb_set(snapshot, '{runtime}', '{}'::jsonb)`,
    ],
    [
      "the pin is null",
      `snapshot = jsonb_set(snapshot, '{runtime,pin}', 'null'::jsonb)`,
    ],
    [
      "the document is null",
      `snapshot = jsonb_set(snapshot, '{runtime,document}', 'null'::jsonb)`,
    ],
    [
      "the document is an array",
      `snapshot = jsonb_set(snapshot, '{runtime,document}', '[]'::jsonb)`,
    ],
    [
      "the document has no steps",
      `snapshot = jsonb_set(snapshot, '{runtime,document}', '{}'::jsonb)`,
    ],
    [
      "the inputs are a string",
      `snapshot = jsonb_set(snapshot, '{inputs}', '"x"'::jsonb)`,
    ],
    ["the inputs are missing", `snapshot = snapshot - 'inputs'`],
  ] as const
) {
  test(`a malformed snapshot (${label}) fails the run by name: findNext does not throw, hang or append`, () =>
    withWorkerFixture(async (fixture) => {
      const seeded = await seedPlanRun(fixture, await chain());
      await fixture.pgDatabase.query(
        `update bakery.workflow_runs set ${sql} where id = $1`,
        [seeded.job.runId],
      );
      const before = (await rows(fixture, seeded)).length;
      // Throwing here would send the Inngest function into its retries.
      const key = await seeded.repository.findNext(
        seeded.job.runId,
        seeded.owner,
      );
      assertEquals(key, undefined);
      const end = await state(fixture, seeded);
      assertEquals(end.run.status, "failed");
      assertEquals(end.task.status, "failed");
      assertEquals((await audit(fixture, seeded)).length, 1);
      assertEquals((await rows(fixture, seeded)).length, before);
    }));
}

test("a canceled step halts the plan as canceled: the run and its task end canceled, with no failure logged", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "canceled", null);
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      undefined,
    );
    const end = await state(fixture, seeded);
    assertEquals(end.run.status, "canceled");
    assertEquals(end.task.status, "canceled");
    assertEquals(await audit(fixture, seeded), []);
  }));

test("a plan that finishes leaves no workflow.plan_failed audit row", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    const second = await seeded.repository.findNext(
      seeded.job.runId,
      seeded.owner,
    );
    assert(second !== undefined);
    await setRow(fixture, seeded, second.stepKey, "completed", { n: 2 });
    assertEquals(
      await seeded.repository.findNext(seeded.job.runId, seeded.owner),
      undefined,
    );
    assertEquals((await state(fixture, seeded)).run.status, "completed");
    assertEquals(
      await audit(fixture, seeded),
      [],
      "a successful run must not log a failure",
    );
  }));

test("an engine failure reported after the plan run already completed changes nothing", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    const second = await seeded.repository.findNext(
      seeded.job.runId,
      seeded.owner,
    );
    assert(second !== undefined);
    await setRow(fixture, seeded, second.stepKey, "completed", { n: 2 });
    await seeded.repository.findNext(seeded.job.runId, seeded.owner);
    assertEquals((await state(fixture, seeded)).run.status, "completed");
    await seeded.repository.markEngineFailure(
      seeded.job.runId,
      "ATTEMPT_BUDGET_EXHAUSTED:late failure",
      seeded.owner.token,
    );
    await seeded.repository.markEngineFailure(
      seeded.job.runId,
      "ATTEMPT_BUDGET_EXHAUSTED:late failure",
      seeded.owner,
    );
    const end = await state(fixture, seeded);
    assertEquals(end.run.status, "completed");
    assertEquals(end.task.status, "completed");
    assertEquals(await audit(fixture, seeded), []);
  }));

test("an engine failure from a superseded owner token cannot end an open plan run", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    await setRow(fixture, seeded, "second", "completed", {});
    // No open row is left, the plan branch's case; the token is not the
    // run's current owner, as after a handoff to a successor engine.
    await seeded.repository.markEngineFailure(
      seeded.job.runId,
      "ATTEMPT_BUDGET_EXHAUSTED:stale engine",
      "not-the-current-owner-token",
    );
    const end = await state(fixture, seeded);
    assertEquals(end.run.status, "running");
    assertEquals(end.task.status, "active");
    assertEquals(await audit(fixture, seeded), []);
  }));
