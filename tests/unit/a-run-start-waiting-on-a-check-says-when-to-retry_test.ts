import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  checkRetryAfterSeconds,
  RUN_START_BASE_EXPECTED_CHECK_SECONDS,
  RUN_START_BASE_MAX_RETRY_SECONDS,
  RUN_START_BASE_RETRY_SECONDS,
  runningCheckRetryAfterSeconds,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import type { PgTransactionClient } from "@bakery/persistence";

const SCOPE = {
  organizationId: "00000000-0000-4000-8000-0000000000a1",
  repositoryId: "00000000-0000-4000-8000-0000000000b1",
};

function transactReturning(rows: Array<{ elapsed: string }>) {
  return <T>(work: (transaction: PgTransactionClient) => Promise<T>) =>
    work({
      query: () => Promise.resolve({ rows }),
    } as unknown as PgTransactionClient);
}

test("a check that just started is expected to take its full duration", () => {
  assertEquals(
    checkRetryAfterSeconds(0),
    RUN_START_BASE_EXPECTED_CHECK_SECONDS,
  );
});

test("the retry time shrinks as the check runs", () => {
  assertEquals(
    checkRetryAfterSeconds(RUN_START_BASE_EXPECTED_CHECK_SECONDS - 40),
    40,
  );
});

test("an overdue check still asks for the minimum retry time", () => {
  assertEquals(
    checkRetryAfterSeconds(RUN_START_BASE_EXPECTED_CHECK_SECONDS * 10),
    RUN_START_BASE_RETRY_SECONDS,
  );
  assertEquals(
    RUN_START_BASE_MAX_RETRY_SECONDS >= RUN_START_BASE_EXPECTED_CHECK_SECONDS,
    true,
  );
});

test("the retry time comes from the running check's age", async () => {
  const seconds = await runningCheckRetryAfterSeconds(
    transactReturning([{ elapsed: "110.2" }]),
    SCOPE,
  );
  assertEquals(seconds, RUN_START_BASE_RETRY_SECONDS);
  const early = await runningCheckRetryAfterSeconds(
    transactReturning([{ elapsed: "30" }]),
    SCOPE,
  );
  assertEquals(early, RUN_START_BASE_EXPECTED_CHECK_SECONDS - 30);
});

test("a check that has already finished gives the minimum retry time", async () => {
  assertEquals(
    await runningCheckRetryAfterSeconds(transactReturning([]), SCOPE),
    RUN_START_BASE_RETRY_SECONDS,
  );
});
