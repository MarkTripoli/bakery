import { test } from "node:test";
import {
  assertEquals,
  assertRejects,
  assertThrows,
} from "../helpers/assert.ts";
import {
  readCounter,
  registerCounterSource,
  unregisterCounterSource,
} from "../../apps/server/src/modules/workflow-adapter/counter-sources.ts";
import {
  teamKeyPattern,
  teamLimitsOf,
} from "../../apps/server/src/modules/workflow-adapter/seat-capacity.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import { WORKFLOW_COUNTER_KEYS } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { compiled } from "../helpers/workflow-interpreter.ts";

const noTransaction = {} as PgTransactionClient;
const scope = {
  organizationId: "org",
  workflowId: "workflow",
  runId: "run",
  limitedSteps: "^team@[0-9]+\\.writer$",
};

const seat = (id: string, handsTo: string[], extra = {}) => ({
  id,
  uses: "workflow.noop",
  handsTo,
  ...extra,
});

async function snapshot() {
  return {
    runtime: {
      document: await compiled([{
        id: "team",
        route: {
          entry: "writer",
          maxHops: 4,
          exits: ["done"],
          maxActiveItems: 5,
          maxSessions: 4,
          counterLimits: [
            { counter: "open_pull_requests", max: 8, seats: ["writer"] },
          ],
          seats: [
            seat("writer", ["reviewer"], { capacity: 2 }),
            seat("reviewer", ["writer", "done"]),
          ],
        },
      }]),
    },
  };
}

test("a seat visit is held by its seat, then the team, then the counters naming the seat", async () => {
  const run = await snapshot();
  assertEquals(
    teamLimitsOf(run, "team@1.writer").map((limit) => [
      limit.limit,
      limit.counter,
      limit.capacity,
    ]),
    [
      ["seat", undefined, 2],
      ["sessions", undefined, 4],
      ["runs", undefined, 5],
      ["counter", "open_pull_requests", 8],
    ],
  );
  assertEquals(
    teamLimitsOf(run, "team@2.reviewer").map((limit) => limit.limit),
    ["sessions", "runs"],
  );
  assertEquals(teamLimitsOf(run, "build"), []);
  assertEquals(teamLimitsOf({}, "team@1.writer"), []);
});

test("the team pattern matches every seat of the route in any round and nothing else", () => {
  const pattern = new RegExp(teamKeyPattern("loop@2.team@1.writer"));
  assertEquals(pattern.test("loop@7.team@3.reviewer"), true);
  assertEquals(pattern.test("loop@7.team@3.reviewer.extra"), false);
  assertEquals(pattern.test("loop@7.other@3.reviewer"), false);
});

test("every built-in counter has a source and a provider can register its own", async () => {
  for (const key of WORKFLOW_COUNTER_KEYS) {
    assertThrows(
      () => registerCounterSource(key, () => Promise.resolve(0)),
      Error,
      "COUNTER_SOURCE_ALREADY_REGISTERED",
    );
  }
  registerCounterSource(
    "provider_queue",
    (_transaction, asked) => Promise.resolve(asked.workflowId.length),
  );
  try {
    assertEquals(
      await readCounter(noTransaction, "provider_queue", scope),
      "workflow".length,
    );
  } finally {
    unregisterCounterSource("provider_queue");
  }
  await assertRejects(
    () => readCounter(noTransaction, "provider_queue", scope),
    Error,
    "COUNTER_SOURCE_MISSING",
  );
});
