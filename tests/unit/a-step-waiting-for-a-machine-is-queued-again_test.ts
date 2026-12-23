import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { machineRequeueRefusal } from "../../apps/server/src/modules/execution/step-retry-admission.ts";
import { retryFailedStep } from "../../apps/server/src/modules/execution/step-retry.ts";

const ORGANIZATION = "22222222-2222-4222-8222-222222222222";
const RUN = "11111111-1111-4111-8111-111111111111";
const STEP = "33333333-3333-4333-8333-333333333333";
const JOB = "99999999-9999-4999-8999-999999999999";

type Scripted = {
  readonly runStatus: string;
  readonly stepStatus: string;
  readonly jobStatuses: readonly string[];
  readonly requeuedRows?: number;
};

function scriptedTransaction(state: Scripted) {
  const requeues: unknown[][] = [];
  const audits: unknown[][] = [];
  const retirements: unknown[][] = [];
  const statements: string[] = [];
  const transaction = {
    query: (sql: string, params: unknown[] = []) => {
      statements.push(sql);
      if (sql.includes("as stopped")) {
        return Promise.resolve({
          rows: [{
            status: state.runStatus,
            stopped: false,
            snapshot: { runtime: {} },
          }],
        });
      }
      if (sql.includes("select step_key, status, iteration")) {
        return Promise.resolve({
          rows: [{
            step_key: "build",
            status: state.stepStatus,
            iteration: 0,
          }],
        });
      }
      if (sql.includes("from bakery.jobs")) {
        return Promise.resolve({
          rows: state.jobStatuses.map((status) => ({ id: JOB, status })),
        });
      }
      if (sql.includes("update bakery.jobs")) {
        requeues.push(params);
        return Promise.resolve({ rows: [], rowCount: state.requeuedRows ?? 1 });
      }
      if (sql.includes("set iteration = $4")) {
        retirements.push(params);
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (sql.includes("as retired")) {
        return Promise.resolve({ rows: [{ retired: 0 }] });
      }
      if (sql.includes("audit")) audits.push(params);
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  };
  return {
    transaction: transaction as unknown as Parameters<
      typeof retryFailedStep
    >[0],
    requeues,
    audits,
    retirements,
    statements,
  };
}

async function retry(
  transaction: Parameters<typeof retryFailedStep>[0],
): Promise<unknown> {
  try {
    await retryFailedStep(transaction, {
      organizationId: ORGANIZATION,
      principalId: "55555555-5555-4555-8555-555555555555",
      runId: RUN,
      stepId: STEP,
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

const RUNNING = { status: "running", stopped: false };
const CURRENT_RUNNING = { status: "running", iteration: 0 };

test("a running step whose only job is queued is waiting for a machine", () => {
  assertEquals(
    machineRequeueRefusal(RUNNING, CURRENT_RUNNING, ["queued"]),
    null,
  );
});

test("a step with a leased, running or reconciling job is not waiting", () => {
  for (const claimed of ["leased", "running", "awaiting_reconciliation"]) {
    assertEquals(
      machineRequeueRefusal(RUNNING, CURRENT_RUNNING, ["queued", claimed]),
      "step_not_waiting_for_machine",
    );
  }
});

test("a step that is not running or has no queued job is not waiting", () => {
  assertEquals(
    machineRequeueRefusal(
      RUNNING,
      { status: "completed", iteration: 0 },
      ["completed"],
    ),
    "step_not_waiting_for_machine",
  );
  assertEquals(
    machineRequeueRefusal(RUNNING, CURRENT_RUNNING, []),
    "step_not_waiting_for_machine",
  );
  assertEquals(
    machineRequeueRefusal(RUNNING, { status: "running", iteration: -1 }, [
      "queued",
    ]),
    "step_not_current",
  );
});

test("a run that is not running is not re-queued by this path", () => {
  assertEquals(
    machineRequeueRefusal(
      { status: "completed", stopped: false },
      CURRENT_RUNNING,
      ["queued"],
    ),
    "run_not_failed",
  );
});

test("a running run's waiting step gets its queued job made claimable again and the run keeps running", async () => {
  const { transaction, requeues, audits, retirements, statements } =
    scriptedTransaction({
      runStatus: "running",
      stepStatus: "running",
      jobStatuses: ["queued"],
    });
  assertEquals(await retry(transaction), undefined);
  assertEquals(requeues, [[ORGANIZATION, [JOB]]]);
  const requeueSql = statements.find((sql) =>
    sql.includes("update bakery.jobs")
  );
  assert(requeueSql !== undefined, "expected the job update");
  assert(
    requeueSql.includes("current_fence = current_fence + 1"),
    "the fence must advance",
  );
  assert(
    requeueSql.includes("available_at = clock_timestamp()"),
    "the job must be available now",
  );
  assert(
    requeueSql.includes("and status = 'queued'"),
    "only a still-queued job may be re-queued",
  );
  assertEquals(
    statements.filter((sql) =>
      !sql.includes("as stopped") &&
      (sql.includes("insert into bakery.jobs") ||
        sql.includes("status = 'canceled'") ||
        sql.includes("budget_reservations"))
    ),
    [],
  );
  assertEquals(retirements, []);
  assertEquals(audits.length, 1);
  assert(
    JSON.stringify(audits[0]).includes("waiting_for_machine"),
    "the audit must carry the requeue marker",
  );
});

test("a job claimed while the re-queue ran is a conflict and no audit is written", async () => {
  const { transaction, audits } = scriptedTransaction({
    runStatus: "running",
    stepStatus: "running",
    jobStatuses: ["queued"],
    requeuedRows: 0,
  });
  const error = await retry(transaction);
  assert(error instanceof StandardError, "expected a StandardError");
  assertEquals(error.code, "STATE_CONFLICT");
  assertEquals(audits, []);
});

test("a running run's step with a leased job is refused and nothing changes", async () => {
  const { transaction, requeues, audits } = scriptedTransaction({
    runStatus: "running",
    stepStatus: "running",
    jobStatuses: ["leased"],
  });
  assertEquals(
    refusalReason(await retry(transaction)),
    "step_not_waiting_for_machine",
  );
  assertEquals(requeues, []);
  assertEquals(audits, []);
});

test("a completed step of a running run is refused", async () => {
  const { transaction, requeues } = scriptedTransaction({
    runStatus: "running",
    stepStatus: "completed",
    jobStatuses: ["completed"],
  });
  assertEquals(
    refusalReason(await retry(transaction)),
    "step_not_waiting_for_machine",
  );
  assertEquals(requeues, []);
});

test("a completed run is still refused as not failed", async () => {
  const { transaction, requeues } = scriptedTransaction({
    runStatus: "completed",
    stepStatus: "completed",
    jobStatuses: ["completed"],
  });
  assertEquals(refusalReason(await retry(transaction)), "run_not_failed");
  assertEquals(requeues, []);
});
