import { test } from "node:test";
import { StandardError } from "@bakery/contracts/http";
import { quotaResetDetail } from "@bakery/contracts/quota-reset";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { recordAttemptRouteEvidence } from "../../apps/server/src/modules/execution/attempt-route-evidence.ts";
import {
  assertNoQuotaBlock,
  DEFAULT_QUOTA_BLOCK_MS,
  MAX_QUOTA_BLOCK_MS,
  quotaBlockEnd,
} from "../../apps/server/src/modules/execution/quota-block.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const OBSERVED = new Date("2026-12-01T12:00:00.000Z");
const RESET = new Date("2026-12-01T17:30:00.000Z");
const AGENT = {
  harness: "claude_code",
  billingAccountId: "acct-1",
  model: "claude-fable-5",
};

type Statement = { sql: string; values: readonly unknown[] };

function quotaFault(resetsAt: Date | null) {
  return {
    code: "quota_exceeded",
    status: 429,
    detail: `The provider reported exhausted quota or rate limit.${
      quotaResetDetail(resetsAt === null ? null : resetsAt.getTime() / 1000)
    }`,
  };
}

function recordingTransaction(blockedUntil: Date | null = null) {
  const recorded: Statement[] = [];
  const transaction = {
    query: (sql: string, values: readonly unknown[] = []) => {
      recorded.push({ sql, values });
      if (/max\(pr\.quota_blocked_until\)/.test(sql)) {
        const now = values[3] as Date;
        const active = blockedUntil !== null && blockedUntil > now;
        return Promise.resolve({
          rows: [{ blocked_until: active ? blockedUntil : null }],
        });
      }
      return Promise.resolve({ rows: [] });
    },
  };
  return { transaction: transaction as never, recorded };
}

test("a stated reset time becomes the end of the block", () => {
  assertEquals(quotaBlockEnd(quotaFault(RESET), OBSERVED), RESET);
});

test("a missing or past reset time gets the bounded default", () => {
  const fallback = new Date(OBSERVED.getTime() + DEFAULT_QUOTA_BLOCK_MS);
  assertEquals(quotaBlockEnd(quotaFault(null), OBSERVED), fallback);
  assertEquals(
    quotaBlockEnd(quotaFault(new Date("2026-11-01T00:00:00.000Z")), OBSERVED),
    fallback,
  );
  assertEquals(quotaBlockEnd(undefined, OBSERVED), fallback);
});

test("a reset time far in the future is capped", () => {
  const far = new Date("2027-12-01T12:00:00.000Z");
  assertEquals(
    quotaBlockEnd(quotaFault(far), OBSERVED),
    new Date(OBSERVED.getTime() + MAX_QUOTA_BLOCK_MS),
  );
});

test("a step failing with a quota error records the block with the parsed reset time", async () => {
  const { transaction, recorded } = recordingTransaction();
  await recordAttemptRouteEvidence(transaction, {
    organizationId: ORG,
    jobId: JOB,
    attemptId: ATTEMPT,
    status: "failed",
    fault: quotaFault(RESET),
    observedAt: OBSERVED,
  });
  const write = recorded.find(({ sql }) =>
    /set quota_blocked_until = greatest/.test(sql)
  );
  assert(write !== undefined);
  assertEquals(write.values, [ORG, JOB, RESET, false]);
});

test("a failure that is not a quota error records no block", async () => {
  const { transaction, recorded } = recordingTransaction();
  await recordAttemptRouteEvidence(transaction, {
    organizationId: ORG,
    jobId: JOB,
    attemptId: ATTEMPT,
    status: "failed",
    fault: { code: "CLAUDE_HARNESS_TIMEOUT" },
    observedAt: OBSERVED,
  });
  assertEquals(recorded.length, 0);
});

test("starting a run is refused with the reset time while a block is active", async () => {
  const { transaction, recorded } = recordingTransaction(RESET);
  const error = await assertRejects(
    () =>
      assertNoQuotaBlock(transaction, {
        organizationId: ORG,
        agents: [AGENT],
        now: OBSERVED,
      }),
    StandardError,
  );
  assertEquals(error.code, "STATE_CONFLICT");
  assertEquals(error.params, {
    reason: "provider_quota_blocked",
    resetsAt: RESET.toISOString(),
  });
  assert(recorded.every(({ sql }) => !/insert|update/.test(sql)));
});

test("a run starts once the reset time has passed", async () => {
  const { transaction } = recordingTransaction(RESET);
  await assertNoQuotaBlock(transaction, {
    organizationId: ORG,
    agents: [AGENT],
    now: new Date(RESET.getTime() + 1),
  });
});

test("an agent with no billing account is never refused", async () => {
  const { transaction, recorded } = recordingTransaction(RESET);
  await assertNoQuotaBlock(transaction, {
    organizationId: ORG,
    agents: [{ ...AGENT, billingAccountId: null }],
    now: OBSERVED,
  });
  assertEquals(recorded.length, 0);
});
