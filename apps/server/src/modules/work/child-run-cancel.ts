import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import {
  cancelQueuedJobsOfRun,
  cancelRunWithoutAttempt,
  enqueueWorkerControlCommand,
  LIVE_ATTEMPT_STATUSES_SQL,
} from "../execution/coordination.ts";

const PARENT_CANCELED_REASON = "parent_run_canceled";

export async function cancelOpenChildRuns(
  transaction: PgTransactionClient,
  input: { organizationId: string; runId: string; traceId: string },
): Promise<void> {
  const children = await transaction.query<{ id: string }>(
    `select child.id
       from bakery.run_steps step
       join bakery.workflow_runs child
         on child.organization_id = step.organization_id
        and child.parent_step_id = step.id
      where step.organization_id = $1 and step.run_id = $2
        and child.status not in
          ('completed', 'failed', 'canceled', 'blocked', 'needs_human')
      order by child.created_at asc, child.id asc`,
    [input.organizationId, input.runId],
  );
  for (const child of children.rows) {
    const attempts = await transaction.query<{ id: string }>(
      `select attempt.id
         from bakery.run_steps step
         join bakery.jobs job
           on job.organization_id = step.organization_id
          and job.run_step_id = step.id
         join bakery.job_attempts attempt
           on attempt.organization_id = job.organization_id
          and attempt.job_id = job.id
        where step.organization_id = $1 and step.run_id = $2
          and attempt.status in ${LIVE_ATTEMPT_STATUSES_SQL}
          and job.current_fence = attempt.fence
        order by attempt.id`,
      [input.organizationId, child.id],
    );
    if (attempts.rows.length === 0) {
      await cancelChildWithoutAttempt(transaction, {
        organizationId: input.organizationId,
        runId: child.id,
        traceId: input.traceId,
      });
      continue;
    }
    for (const attempt of attempts.rows) {
      await transaction.query("savepoint parent_cancel_child_attempt");
      try {
        await enqueueWorkerControlCommand(transaction, {
          organizationId: input.organizationId,
          attemptId: attempt.id,
          action: "cancel",
          reason: PARENT_CANCELED_REASON,
          idempotencyKey: `parent-cancel:${input.runId}:${attempt.id}`,
          requestDigest: await sha256Hex(canonicalJson({
            parentRunId: input.runId,
            runId: child.id,
            action: "cancel",
          })),
          traceId: input.traceId,
        });
        await transaction.query(
          "release savepoint parent_cancel_child_attempt",
        );
      } catch (error) {
        await transaction.query(
          "rollback to savepoint parent_cancel_child_attempt",
        );
        if (
          !(error instanceof StandardError) ||
          (error.code !== "STATE_CONFLICT" && error.code !== "ALREADY_TERMINAL")
        ) throw error;
      }
    }
    await cancelQueuedJobsOfRun(transaction, {
      organizationId: input.organizationId,
      runId: child.id,
      traceId: input.traceId,
    });
  }
}

async function cancelChildWithoutAttempt(
  transaction: PgTransactionClient,
  input: { organizationId: string; runId: string; traceId: string },
): Promise<void> {
  await transaction.query("savepoint parent_cancel_child");
  try {
    await cancelRunWithoutAttempt(transaction, input);
    await transaction.query("release savepoint parent_cancel_child");
  } catch (error) {
    await transaction.query("rollback to savepoint parent_cancel_child");
    if (!(error instanceof StandardError)) throw error;
  }
}
