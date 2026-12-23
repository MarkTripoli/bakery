import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  isPlacementFault,
  PLACEMENT_RETRY_LIMIT,
  requeueRetryableAttemptFailure,
  STEP_FAULT_BACKOFF_SECONDS,
  STEP_FAULT_RETRY_LIMIT,
  STREAM_FAULT_CODES,
  STREAM_FAULT_RETRY_LIMIT,
} from "../../packages/persistence/src/attempts.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";

type Rows = { rows: Record<string, unknown>[]; rowCount: number };

function checkJob(options: { failedAttempts: number }) {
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
          action: "quality.check",
          runStepId: "step-check-the-phase",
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

function requeue(
  job: ReturnType<typeof checkJob>,
  fence: string,
  placementFault: boolean,
  faultCode?: string,
) {
  return requeueRetryableAttemptFailure(job.transaction, {
    faultCode,
    organizationId: "373d1c7d-15be-46e2-b0ec-db8ba09c3312",
    jobId: "0b3b2074-5d9c-4e5c-b579-8c2a0201126b",
    attemptId: "7fd78500-e6fc-4a15-8e99-42d3f5524f34",
    fence,
    metadata: { requestId: "request", traceId: "trace" },
    placementFault,
  });
}

test("a check job that cannot find its commit goes back to the queue with one more attempt (#2147)", async () => {
  assertEquals(isPlacementFault("CHECK_REVISION_UNAVAILABLE"), true);
  const job = checkJob({ failedAttempts: 1 });
  assertEquals(await requeue(job, "1", true), true);
  assertEquals(job.updates.length, 1);
  assertEquals(job.updates[0]?.[3], 1);
  assertEquals(job.updates[0]?.[4], true);
});

test("a check job that keeps failing at a placement fault stops after the retry limit (#2147)", async () => {
  const last = checkJob({ failedAttempts: PLACEMENT_RETRY_LIMIT });
  assertEquals(
    await requeue(last, String(PLACEMENT_RETRY_LIMIT), true),
    true,
  );
  const spent = checkJob({ failedAttempts: PLACEMENT_RETRY_LIMIT + 1 });
  assertEquals(
    await requeue(spent, String(PLACEMENT_RETRY_LIMIT + 1), true),
    false,
  );
  assertEquals(spent.updates.length, 0);
});

for (const code of STREAM_FAULT_CODES) {
  test(`a step whose ${code} stream faults once is requeued on the same job and the run continues (#2351)`, async () => {
    const job = checkJob({ failedAttempts: 1 });
    assertEquals(await requeue(job, "1", false, code), true);
    assertEquals(job.updates.map((update) => update.slice(3, 5)), [[1, true]]);
  });

  test(`a step whose ${code} stream faults twice is not requeued, so it fails with its retryable error (#2351)`, async () => {
    assertEquals(STREAM_FAULT_RETRY_LIMIT, 1);
    const job = checkJob({ failedAttempts: STREAM_FAULT_RETRY_LIMIT + 1 });
    assertEquals(
      await requeue(job, String(STREAM_FAULT_RETRY_LIMIT + 1), false, code),
      false,
    );
    assertEquals(job.updates.length, 0);
  });
}

test(`another retryable check fault gets ${STEP_FAULT_RETRY_LIMIT} more attempts ${STEP_FAULT_BACKOFF_SECONDS} s apart, then the step fails (#2147)`, async () => {
  const retried = checkJob({ failedAttempts: STEP_FAULT_RETRY_LIMIT });
  assertEquals(
    await requeue(retried, String(STEP_FAULT_RETRY_LIMIT), false),
    true,
  );
  assertEquals(retried.updates.map((update) => update.slice(3)), [
    [1, true, STEP_FAULT_BACKOFF_SECONDS],
  ]);
  const spent = checkJob({ failedAttempts: STEP_FAULT_RETRY_LIMIT + 1 });
  assertEquals(
    await requeue(spent, String(STEP_FAULT_RETRY_LIMIT + 1), false),
    false,
  );
  assertEquals(spent.updates.length, 0);
});
