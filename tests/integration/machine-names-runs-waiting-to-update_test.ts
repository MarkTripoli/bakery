import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  EXECUTE_LABEL,
  withTicketFixture,
} from "../helpers/ticket-admission/fixtures.ts";
import {
  read,
  ticketCall,
} from "../helpers/ticket-admission/operations-http.ts";
import { seedAttempt } from "../helpers/ticket-admission/seed-attempt.ts";

type Host = { id: string; waitingRunNames: string[] };

test("a machine names only its own unfinished runs, and none once they settle", () =>
  withTicketFixture(async (fx) => {
    const sourceId = await fx.insertSource({ policy: fx.policy() });
    fx.reader.setIssue({ number: 961, labels: [EXECUTE_LABEL] });
    fx.reader.setIssue({ number: 962, labels: [EXECUTE_LABEL] });
    const first = await fx.admit(sourceId, { number: 961, intent: "start" });
    const second = await fx.admit(sourceId, { number: 962, intent: "start" });
    const nameRun = (runId: string, title: string) =>
      fx.owner.query(
        `update bakery.tasks task
            set title = $2
           from bakery.workflow_runs run
          where run.id = $1
            and task.organization_id = run.organization_id
            and task.id = run.task_id`,
        [runId, title],
      );
    await nameRun(first.request!.workflowRunId!, "Fix login");
    await nameRun(second.request!.workflowRunId!, "Add export");
    const mine = await seedAttempt(
      fx,
      first.request!.workflowRunId!,
      ["steer"],
      "Waiting worker",
    );
    const other = await seedAttempt(
      fx,
      second.request!.workflowRunId!,
      ["steer"],
      "Other worker",
    );
    try {
      const names = async (hostId: string) =>
        (await read<Host>(
          await ticketCall(fx, "GET", `/v1/workers/${hostId}`),
          200,
        )).waitingRunNames;
      assertEquals(await names(mine.hostId), ["Fix login"]);
      assertEquals(await names(other.hostId), ["Add export"]);
      await fx.owner.query(
        `update bakery.job_attempts
            set status = 'completed', ended_at = now()
          where id = $1`,
        [mine.attemptId],
      );
      assertEquals(await names(mine.hostId), []);
      assertEquals(await names(other.hostId), ["Add export"]);
    } finally {
      await mine.cleanup();
      await other.cleanup();
    }
  }));
