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

type RunView = { slotWaitMachine?: string; slotWaitPlace?: number };

async function slotWaitOfRun(fx: TicketFixture, runId: string) {
  const run = await read<RunView>(
    await ticketCall(fx, "GET", `/v1/runs/${runId}`),
    200,
  );
  return { machine: run.slotWaitMachine, place: run.slotWaitPlace };
}

async function pinQueuedJob(
  fx: TicketFixture,
  jobId: string,
  hostId: string,
  queuedFor: string,
) {
  await fx.owner.query(
    `update bakery.jobs
        set requirements = case jsonb_typeof(requirements)
              when 'object' then requirements
              else '{}'::jsonb
            end || jsonb_build_object('workerHostId', $3::text),
            priority = 50,
            available_at = clock_timestamp() - $4::interval
      where organization_id = $1 and id = $2 and status = 'queued'`,
    [fx.organizationId, jobId, hostId, queuedFor],
  );
}

test("runs pinned to a busy one-slot machine read its name and their places in line until the slot frees (#2313)", () =>
  withTicketFixture(async (fx) => {
    const sourceId = await fx.insertSource({ policy: fx.policy() });
    for (const number of [2313, 2314, 2315]) {
      fx.reader.setIssue({ number, labels: [EXECUTE_LABEL] });
    }
    const holdingRunId = admittedRunId(
      await fx.admit(sourceId, { number: 2313, intent: "start" }),
    );
    const firstWaitingRunId = admittedRunId(
      await fx.admit(sourceId, { number: 2314, intent: "start" }),
    );
    const secondWaitingRunId = admittedRunId(
      await fx.admit(sourceId, { number: 2315, intent: "start" }),
    );
    const holder = await seedAttempt(
      fx,
      holdingRunId,
      ["steer"],
      "One slot worker",
    );
    const firstWaiting = await admitFirstStep(fx, firstWaitingRunId);
    const secondWaiting = await admitFirstStep(fx, secondWaitingRunId);
    try {
      const machine = (await fx.owner.query<{ name: string; slots: number }>(
        "select name, slots from bakery.worker_hosts where id = $1",
        [holder.hostId],
      )).rows[0]!;
      assertEquals(machine.slots, 1);
      await pinQueuedJob(fx, firstWaiting.jobId, holder.hostId, "2 minutes");
      await pinQueuedJob(fx, secondWaiting.jobId, holder.hostId, "1 minute");

      assertEquals(await slotWaitOfRun(fx, holdingRunId), {
        machine: undefined,
        place: undefined,
      });
      assertEquals(await slotWaitOfRun(fx, firstWaitingRunId), {
        machine: machine.name,
        place: 1,
      });
      assertEquals(await slotWaitOfRun(fx, secondWaitingRunId), {
        machine: machine.name,
        place: 2,
      });

      await fx.owner.query(
        `update bakery.job_attempts
            set status = 'completed', ended_at = clock_timestamp()
          where id = $1`,
        [holder.attemptId],
      );
      for (const runId of [firstWaitingRunId, secondWaitingRunId]) {
        assertEquals(await slotWaitOfRun(fx, runId), {
          machine: undefined,
          place: undefined,
        });
      }
    } finally {
      for (const jobId of [firstWaiting.jobId, secondWaiting.jobId]) {
        await fx.owner.query("delete from bakery.jobs where id = $1", [jobId]);
      }
      await holder.cleanup();
    }
  }, { budget: true, reviewed: true }));
