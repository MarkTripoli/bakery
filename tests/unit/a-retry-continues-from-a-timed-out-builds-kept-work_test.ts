import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  attemptProducedCandidateSql,
  keptWorkHead,
} from "../../apps/server/src/modules/execution/kept-work.ts";
import { stepBoundTimeLimitMs } from "../../apps/worker/src/harness-common.ts";
import { withRunIdentity } from "../../apps/server/src/modules/workflow-adapter/run-identity.ts";

const HEAD = "e".repeat(40);
const STEP = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  runId: "00000000-0000-4000-8000-000000000002",
  stepKey: "build",
};

function answering(rows: readonly Record<string, unknown>[]) {
  const asked: { text: string; values: unknown[] }[] = [];
  const transaction = {
    query: (text: string, values: unknown[]) => {
      asked.push({ text, values });
      return Promise.resolve({ rows });
    },
  };
  return { transaction, asked };
}

test("a retry after the time limit starts from the saved candidate", async () => {
  const { transaction, asked } = answering([{ timed_out: true, head: HEAD }]);
  const head = await keptWorkHead(transaction, STEP);
  assertEquals(head, HEAD);
  assertEquals(asked[0].values.slice(0, 3), [
    STEP.organizationId,
    STEP.runId,
    STEP.stepKey,
  ]);
  const input = withRunIdentity({}, {
    action: "harness.implement",
    startFresh: false,
    continueFrom: head ?? undefined,
    repository: true,
    runId: STEP.runId,
  });
  assertEquals(input.continueFrom, HEAD);
});

test("a timed-out build with no changes leaves nothing to continue from", async () => {
  const { transaction } = answering([{ timed_out: true, head: null }]);
  assertEquals(await keptWorkHead(transaction, STEP), null);
});

test("an attempt that did not time out never supplies a kept head", async () => {
  const { transaction } = answering([{ timed_out: false, head: HEAD }]);
  assertEquals(await keptWorkHead(transaction, STEP), null);
});

test("a step with no earlier attempt supplies no kept head", async () => {
  const { transaction } = answering([]);
  assertEquals(await keptWorkHead(transaction, STEP), null);
});

test("a step's time limit reaches a build as a limit that ends before the server's", () => {
  const input = withRunIdentity({}, {
    action: "harness.implement",
    startFresh: false,
    stepTimeLimitMs: 600_000,
    repository: true,
    runId: STEP.runId,
  });
  assertEquals(input.stepTimeLimitMs, 600_000);
  assertEquals(stepBoundTimeLimitMs(3_600_000, input), 540_000);
  assertEquals(stepBoundTimeLimitMs(60_000, input), 60_000);
  assertEquals(stepBoundTimeLimitMs(3_600_000, { stepTimeLimitMs: 1 }), 1_000);
  assertEquals(stepBoundTimeLimitMs(3_600_000, {}), 3_600_000);
});

test("only a build step carries the step time limit", () => {
  const input = withRunIdentity({}, {
    action: "harness.review",
    startFresh: false,
    stepTimeLimitMs: 600_000,
    repository: true,
    runId: STEP.runId,
  });
  assertEquals(input.stepTimeLimitMs, undefined);
});

test("the candidate filter admits completed attempts and timed-out ones", () => {
  const sql = attemptProducedCandidateSql("producer");
  assertEquals(sql.includes("producer.status = 'completed'"), true);
  assertEquals(sql.includes("CLAUDE_HARNESS_TIMEOUT"), true);
});
