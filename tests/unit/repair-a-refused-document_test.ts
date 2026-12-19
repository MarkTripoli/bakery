import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  DOCUMENT_REPAIR_LIMIT,
  requeueRetryableAttemptFailure,
} from "../../packages/persistence/src/attempts.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";

type Rows = { rows: Record<string, unknown>[]; rowCount: number };

function prDescriptionJob(options: {
  failedAttempts: number;
  refusedAttempts: number;
}) {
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
          action: "agent.freeform",
          runStepId: "step-pr-description",
          cancelRequestedAt: null,
          currentFence: String(options.failedAttempts),
          maxAttempts: options.failedAttempts,
        }]);
      }
      if (sql.includes("as terminal")) {
        return respond([{
          terminal: String(options.failedAttempts),
          live: "0",
        }]);
      }
      if (sql.includes("as spent")) {
        const codes = params[2] as readonly string[];
        return respond([{
          spent: String(
            codes.includes("FREEFORM_DOCUMENT_REFUSED")
              ? options.refusedAttempts
              : 0,
          ),
        }]);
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
  job: ReturnType<typeof prDescriptionJob>,
  fence: string,
  documentRefusal: boolean,
) {
  return requeueRetryableAttemptFailure(job.transaction, {
    organizationId: "373d1c7d-15be-46e2-b0ec-db8ba09c3312",
    jobId: "0b3b2074-5d9c-4e5c-b579-8c2a0201126b",
    attemptId: "7fd78500-e6fc-4a15-8e99-42d3f5524f34",
    fence,
    metadata: { requestId: "request", traceId: "trace" },
    documentRefusal,
  });
}

test("a refused description is sent back to the writer even when its one attempt is spent", async () => {
  const job = prDescriptionJob({ failedAttempts: 1, refusedAttempts: 1 });
  assertEquals(await requeue(job, "1", true), true);
  assertEquals(job.updates.length, 1);
  assertEquals(job.updates[0]?.[3], 1);
});

test(`the writer gets ${DOCUMENT_REPAIR_LIMIT} repairs, then the step fails`, async () => {
  const lastRepair = prDescriptionJob({
    failedAttempts: DOCUMENT_REPAIR_LIMIT,
    refusedAttempts: DOCUMENT_REPAIR_LIMIT,
  });
  assertEquals(
    await requeue(lastRepair, String(DOCUMENT_REPAIR_LIMIT), true),
    true,
  );
  const spent = prDescriptionJob({
    failedAttempts: DOCUMENT_REPAIR_LIMIT + 1,
    refusedAttempts: DOCUMENT_REPAIR_LIMIT + 1,
  });
  assertEquals(
    await requeue(spent, String(DOCUMENT_REPAIR_LIMIT + 1), true),
    false,
  );
  assertEquals(spent.updates.length, 0);
});

test("another retryable fault still stops when the attempts are spent", async () => {
  const job = prDescriptionJob({ failedAttempts: 1, refusedAttempts: 0 });
  assertEquals(await requeue(job, "1", false), false);
  assertEquals(job.updates.length, 0);
});
