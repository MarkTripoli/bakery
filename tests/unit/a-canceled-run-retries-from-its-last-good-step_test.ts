import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  admitRunRetry,
  stepRetryRefusal,
} from "../../apps/server/src/modules/execution/step-retry-admission.ts";
import { retryFailedStep } from "../../apps/server/src/modules/execution/step-retry.ts";
import { reopenableEnding } from "../../apps/server/src/modules/work/run-reopen.ts";
import { offersStepRetry } from "../../apps/web/src/pages/task-run-retry/retry-offer.ts";

const ORGANIZATION = "22222222-2222-4222-8222-222222222222";
const RUN = "11111111-1111-4111-8111-111111111111";
const IMPLEMENT_STEP = "33333333-3333-4333-8333-333333333333";
const REVIEW_LANE = "44444444-4444-4444-8444-444444444444";
const REOPEN_REACHED = "reopen reached";

type RunState = {
  readonly status: string;
  readonly stopped: boolean;
  readonly snapshot: unknown;
};

type StepState = {
  readonly step_key: string;
  readonly status: string;
  readonly iteration: number;
};

function scriptedTransaction(run: RunState, target: StepState) {
  const retirements: unknown[][] = [];
  const transaction = {
    query: (sql: string, params: unknown[] = []) => {
      if (sql.includes("as coordinated")) {
        return Promise.reject(new Error(REOPEN_REACHED));
      }
      if (sql.includes("as stopped")) return Promise.resolve({ rows: [run] });
      if (sql.includes("select step_key, status, iteration")) {
        return Promise.resolve({ rows: [target] });
      }
      if (sql.includes("as retired")) {
        return Promise.resolve({ rows: [{ retired: 0 }] });
      }
      if (sql.includes("status = 'canceled' and iteration = 0")) {
        return Promise.resolve({
          rows: [{ id: REVIEW_LANE, step_key: "review" }],
        });
      }
      if (sql.includes("set iteration = $4")) {
        retirements.push(params);
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  };
  return {
    transaction: transaction as unknown as Parameters<
      typeof retryFailedStep
    >[0],
    retirements,
  };
}

async function retry(
  transaction: Parameters<typeof retryFailedStep>[0],
  stepId: string = IMPLEMENT_STEP,
): Promise<unknown> {
  try {
    await retryFailedStep(transaction, {
      organizationId: ORGANIZATION,
      principalId: "55555555-5555-4555-8555-555555555555",
      runId: RUN,
      stepId,
      requestId: "66666666-6666-4666-8666-666666666666",
      traceId: "77777777777777777777777777777777",
    });
  } catch (error) {
    return error;
  }
  return undefined;
}

function refusalReason(error: unknown): unknown {
  assert(error instanceof StandardError, "expected a StandardError");
  assertEquals(error.code, "STATE_CONFLICT");
  return error.params?.reason;
}

test("a canceled plan run is admitted for a retry, as a failed one is", () => {
  assertEquals(
    admitRunRetry({ status: "canceled", stopped: false, carriesPlan: true }),
    { admitted: true, ending: "canceled" },
  );
  assertEquals(
    admitRunRetry({ status: "failed", stopped: false, carriesPlan: true }),
    { admitted: true, ending: "failed" },
  );
});

test("a run that has not ended, was stopped by its plan, or has no plan is refused", () => {
  assertEquals(
    admitRunRetry({ status: "running", stopped: false, carriesPlan: true }),
    { admitted: false, refusal: "run_not_failed" },
  );
  assertEquals(
    admitRunRetry({ status: "completed", stopped: false, carriesPlan: true }),
    { admitted: false, refusal: "run_not_failed" },
  );
  assertEquals(
    admitRunRetry({ status: "canceled", stopped: true, carriesPlan: true }),
    { admitted: false, refusal: "run_stopped" },
  );
  assertEquals(
    admitRunRetry({ status: "canceled", stopped: false, carriesPlan: false }),
    { admitted: false, refusal: "plan_runs_only" },
  );
});

test("only the current step that ended the way the run ended is retried", () => {
  assertEquals(
    stepRetryRefusal("canceled", { status: "canceled", iteration: 0 }),
    null,
  );
  assertEquals(
    stepRetryRefusal("failed", { status: "failed", iteration: 0 }),
    null,
  );
  assertEquals(
    stepRetryRefusal("canceled", { status: "completed", iteration: 0 }),
    "step_not_failed",
  );
  assertEquals(
    stepRetryRefusal("failed", { status: "canceled", iteration: 0 }),
    "step_not_failed",
  );
  assertEquals(
    stepRetryRefusal("canceled", { status: "failed", iteration: 0 }),
    null,
  );
  assertEquals(
    stepRetryRefusal("canceled", { status: "canceled", iteration: -1 }),
    "step_not_current",
  );
});

test("a run reopens only from an ending its caller allows and its task shares", () => {
  assertEquals(
    reopenableEnding(["canceled"], {
      run_status: "canceled",
      task_status: "canceled",
    }),
    "canceled",
  );
  assertEquals(
    reopenableEnding(["failed"], {
      run_status: "canceled",
      task_status: "canceled",
    }),
    null,
  );
  assertEquals(
    reopenableEnding(["failed", "canceled"], {
      run_status: "canceled",
      task_status: "failed",
    }),
    null,
  );
});

test("retrying a canceled run retires its canceled steps and leaves the finished check alone", async () => {
  const { transaction, retirements } = scriptedTransaction(
    { status: "canceled", stopped: false, snapshot: { runtime: {} } },
    { step_key: "implement", status: "canceled", iteration: 0 },
  );
  const error = await retry(transaction);
  assert(error instanceof Error && error.message === REOPEN_REACHED);
  assertEquals(retirements, [
    [ORGANIZATION, RUN, IMPLEMENT_STEP, -1],
    [ORGANIZATION, RUN, REVIEW_LANE, -1],
  ]);
});

test("retrying the failed step of a canceled run is accepted and retires that step", async () => {
  const { transaction, retirements } = scriptedTransaction(
    { status: "canceled", stopped: false, snapshot: { runtime: {} } },
    { step_key: "implement", status: "failed", iteration: 0 },
  );
  const error = await retry(transaction);
  assert(error instanceof Error && error.message === REOPEN_REACHED);
  assertEquals(retirements[0], [ORGANIZATION, RUN, IMPLEMENT_STEP, -1]);
});

test("retrying the failed step of a failed run is accepted and retires that step", async () => {
  const { transaction, retirements } = scriptedTransaction(
    { status: "failed", stopped: false, snapshot: { runtime: {} } },
    { step_key: "implement", status: "failed", iteration: 0 },
  );
  const error = await retry(transaction);
  assert(error instanceof Error && error.message === REOPEN_REACHED);
  assertEquals(retirements, [[ORGANIZATION, RUN, IMPLEMENT_STEP, -1]]);
});

test("a canceled step of a failed run is refused as not failed", async () => {
  const { transaction, retirements } = scriptedTransaction(
    { status: "failed", stopped: false, snapshot: { runtime: {} } },
    { step_key: "implement", status: "canceled", iteration: 0 },
  );
  assertEquals(refusalReason(await retry(transaction)), "step_not_failed");
  assertEquals(retirements, []);
});

test("retrying the finished check of a canceled run is refused and changes nothing", async () => {
  const { transaction, retirements } = scriptedTransaction(
    { status: "canceled", stopped: false, snapshot: { runtime: {} } },
    { step_key: "check", status: "completed", iteration: 0 },
  );
  assertEquals(refusalReason(await retry(transaction)), "step_not_failed");
  assertEquals(retirements, []);
});

test("retrying a failed publish step retires only that step and reopens the run", async () => {
  const publishStep = "88888888-8888-4888-8888-888888888888";
  const { transaction, retirements } = scriptedTransaction(
    { status: "failed", stopped: false, snapshot: { runtime: {} } },
    { step_key: "pr_description", status: "failed", iteration: 0 },
  );
  const error = await retry(transaction, publishStep);
  assert(error instanceof Error && error.message === REOPEN_REACHED);
  assertEquals(retirements, [[ORGANIZATION, RUN, publishStep, -1]]);
  assert(
    retirements.every((retired) => retired[2] === publishStep),
    "only the publish step is retired; build and review keep their iteration",
  );
});

test("a canceled run the plan stopped is not reopened by a retry", async () => {
  const { transaction, retirements } = scriptedTransaction(
    { status: "canceled", stopped: true, snapshot: { runtime: {} } },
    { step_key: "implement", status: "canceled", iteration: 0 },
  );
  assertEquals(refusalReason(await retry(transaction)), "run_stopped");
  assertEquals(retirements, []);
});

test("the run page offers a retry on the canceled step of a canceled run", () => {
  assertEquals(
    offersStepRetry("canceled", { status: "canceled", iteration: 0 }),
    true,
  );
  assertEquals(
    offersStepRetry("failed", { status: "failed", iteration: 0 }),
    true,
  );
  assertEquals(
    offersStepRetry("canceled", { status: "completed", iteration: 0 }),
    false,
  );
  assertEquals(
    offersStepRetry("canceled", { status: "canceled", iteration: -1 }),
    false,
  );
  assertEquals(
    offersStepRetry("running", { status: "running", iteration: 0 }),
    false,
  );
  assertEquals(
    offersStepRetry("failed", { status: "canceled", iteration: 0 }),
    false,
  );
  assertEquals(offersStepRetry(undefined, undefined), false);
});
