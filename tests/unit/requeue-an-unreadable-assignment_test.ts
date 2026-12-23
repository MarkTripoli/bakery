import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  isPlacementFault,
  PLACEMENT_RETRY_LIMIT,
  requeueRetryableAttemptFailure,
} from "../../packages/persistence/src/attempts.ts";
import { ASSIGNMENT_INVALID_CODE } from "../../apps/worker/src/client.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";

type Rows = { rows: Record<string, unknown>[]; rowCount: number };

function unreadableJob(options: { failedAttempts: number }) {
  const updates: unknown[][] = [];
  const respond = (rows: Record<string, unknown>[]): Promise<Rows> =>
    Promise.resolve({ rows, rowCount: rows.length });
  const transaction = {
    query(sql: string, params: readonly unknown[] = []) {
      if (
        sql.includes('max_attempts as "maxAttempts"') &&
        !sql.includes("step.run_id")
      ) {
        return respond([{
          status: "running",
          action: "harness.implement",
          runStepId: "step-implement",
          cancelRequestedAt: null,
          currentFence: String(options.failedAttempts),
          maxAttempts: 1,
        }]);
      }
      if (sql.includes("as terminal")) {
        return respond([{
          terminal: String(options.failedAttempts),
          live: "0",
        }]);
      }
      if (sql.includes("as spent")) {
        return respond([{ spent: String(options.failedAttempts) }]);
      }
      if (sql.includes("step.run_id")) return respond([]);
      if (sql.includes("update bakery.jobs")) {
        updates.push([...params]);
        return respond([{ version: 2 }]);
      }
      return respond([{ sequence: "1", id: "event-1" }]);
    },
  } as unknown as PgTransactionClient;
  return { transaction, updates };
}

function requeue(job: ReturnType<typeof unreadableJob>, fence: string) {
  return requeueRetryableAttemptFailure(job.transaction, {
    faultCode: ASSIGNMENT_INVALID_CODE,
    organizationId: "373d1c7d-15be-46e2-b0ec-db8ba09c3312",
    jobId: "0b3b2074-5d9c-4e5c-b579-8c2a0201126b",
    attemptId: "7fd78500-e6fc-4a15-8e99-42d3f5524f34",
    fence,
    metadata: { requestId: "request", traceId: "trace" },
    placementFault: isPlacementFault(ASSIGNMENT_INVALID_CODE),
  });
}

test("the unreadable assignment fault is a placement fault the worker reports", () => {
  assertEquals(isPlacementFault(ASSIGNMENT_INVALID_CODE), true);
});

test("a job handed back as unreadable returns to the queue with an extra attempt", async () => {
  const job = unreadableJob({ failedAttempts: 1 });
  assertEquals(await requeue(job, "1"), true);
  assertEquals(job.updates.length, 1);
  assertEquals(job.updates[0]?.[3], 1);
});

test("a job handed back as unreadable stops returning to the queue after the placement retry limit", async () => {
  const spent = unreadableJob({ failedAttempts: PLACEMENT_RETRY_LIMIT + 1 });
  assertEquals(
    await requeue(spent, String(PLACEMENT_RETRY_LIMIT + 1)),
    false,
  );
  assertEquals(spent.updates.length, 0);
});
