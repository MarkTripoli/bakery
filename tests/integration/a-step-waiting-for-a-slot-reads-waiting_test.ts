import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  EXECUTE_LABEL,
  type TicketFixture,
  withTicketFixture,
} from "../helpers/ticket-admission/fixtures.ts";
import {
  read,
  ticketCall,
} from "../helpers/ticket-admission/operations-http.ts";
import {
  admitFirstStep,
  admittedRunId,
  seedAttempt,
} from "../helpers/ticket-admission/seed-attempt.ts";

type StepView = { id: string; status: string; waitingReason?: string };
type Host = { id: string; waitingRunNames: string[] };

async function stepState(fx: TicketFixture, runId: string, stepId: string) {
  const { items } = await read<{ items: StepView[] }>(
    await ticketCall(fx, "GET", `/v1/runs/${runId}/steps?limit=100`),
    200,
  );
  const step = items.find((item) => item.id === stepId);
  return { status: step?.status, waitingReason: step?.waitingReason };
}

async function machineWaitsFor(fx: TicketFixture, hostId: string) {
  return (await read<Host>(
    await ticketCall(fx, "GET", `/v1/workers/${hostId}`),
    200,
  )).waitingRunNames;
}

test("a step reads waiting for a machine until a worker claims it, and the busy machine names only its own run (#2284)", () =>
  withTicketFixture(async (fx) => {
    const sourceId = await fx.insertSource({ policy: fx.policy() });
    fx.reader.setIssue({ number: 2284, labels: [EXECUTE_LABEL] });
    fx.reader.setIssue({ number: 2285, labels: [EXECUTE_LABEL] });
    const busyRunId = admittedRunId(
      await fx.admit(sourceId, { number: 2284, intent: "start" }),
    );
    const queuedRunId = admittedRunId(
      await fx.admit(sourceId, { number: 2285, intent: "start" }),
    );
    await fx.owner.query(
      `update bakery.tasks task
          set title = 'Holds the only slot'
         from bakery.workflow_runs run
        where run.id = $1
          and task.organization_id = run.organization_id
          and task.id = run.task_id`,
      [busyRunId],
    );
    const holder = await seedAttempt(fx, busyRunId, ["steer"], "Busy worker");
    const waiting = await admitFirstStep(fx, queuedRunId);
    try {
      const busyStepId = (await fx.owner.query<{ id: string }>(
        `select step.id from bakery.job_attempts attempt
           join bakery.jobs job
             on job.organization_id = attempt.organization_id
            and job.id = attempt.job_id
           join bakery.run_steps step
             on step.organization_id = job.organization_id
            and step.id = job.run_step_id
          where attempt.id = $1`,
        [holder.attemptId],
      )).rows[0]!.id;

      assertEquals(await stepState(fx, busyRunId, busyStepId), {
        status: "running",
        waitingReason: undefined,
      });
      assertEquals(await stepState(fx, queuedRunId, waiting.stepId), {
        status: "waiting",
        waitingReason: "waiting_for_machine",
      });
      assertEquals(await machineWaitsFor(fx, holder.hostId), [
        "Holds the only slot",
      ]);

      await fx.owner.query(
        `update bakery.jobs set status = 'running', current_fence = 1
          where organization_id = $1 and id = $2`,
        [fx.organizationId, waiting.jobId],
      );
      assertEquals(await stepState(fx, queuedRunId, waiting.stepId), {
        status: "running",
        waitingReason: undefined,
      });
      assertEquals(await machineWaitsFor(fx, holder.hostId), [
        "Holds the only slot",
      ]);
    } finally {
      await fx.owner.query("delete from bakery.jobs where id = $1", [
        waiting.jobId,
      ]);
      await holder.cleanup();
    }
  }, { budget: true, reviewed: true }));
