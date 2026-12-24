import { test } from "node:test";
import { StandardError } from "@bakery/contracts/http";
import {
  restartedRunInputs,
  type RunRestartRequest,
} from "../../apps/server/src/modules/work/run-restart-inputs.ts";
import {
  type RestartSettings,
  savedRestartOf,
  savedRestartRun,
} from "../../apps/web/src/pages/saved-restart.ts";
import { admissionRefusal } from "../../apps/web/src/pages/run-admission-refusal.ts";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const OTHER_TASK = "33333333-3333-4333-8333-333333333333";
const RUN = "44444444-4444-4444-8444-444444444444";
const WORKFLOW = "55555555-5555-4555-8555-555555555555";
const OTHER_WORKFLOW = "66666666-6666-4666-8666-666666666666";
const AGENT = "77777777-7777-4777-8777-777777777777";
const PROFILE = "88888888-8888-4888-8888-888888888888";

const STOPPED = {
  status: "failed",
  workflow_id: WORKFLOW,
  inputs: { topic: "release notes", audience: null },
  used_paths: false,
};

function restart(
  run: Partial<typeof STOPPED> = {},
  request: Partial<RunRestartRequest> = {},
  taskId = TASK,
) {
  const transaction = {
    query: (_sql: string, values: readonly unknown[] = []) => {
      const rows =
        values[0] === ORG && values[1] === RUN && values[2] === TASK
          ? [{ ...STOPPED, ...run }]
          : [];
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  };
  return restartedRunInputs(transaction as never, {
    organizationId: ORG,
    taskId,
    request: { restartOfRunId: RUN, workflowId: WORKFLOW, ...request },
  });
}

async function refusalOf(attempt: Promise<unknown>) {
  const error = await assertRejects(() => attempt, StandardError);
  return (error as StandardError).params?.reason;
}

test("the stopped run's given inputs are copied", async () => {
  assertEquals(await restart(), { topic: "release notes" });
  assertEquals(await restart({ inputs: {} as never }), {});
});

test("a run of another task is not found", async () => {
  const error = await assertRejects(
    () => restart({}, {}, OTHER_TASK),
    StandardError,
  );
  assertEquals((error as StandardError).code, "RESOURCE_NOT_FOUND");
});

test("a run of another workflow is refused", async () => {
  assertEquals(
    await refusalOf(restart({}, { workflowId: OTHER_WORKFLOW })),
    "restart_run_other_workflow",
  );
});

test("a run that has not ended is refused", async () => {
  assertEquals(
    await refusalOf(restart({ status: "running" })),
    "restart_run_not_ended",
  );
});

test("a run with no stored inputs is refused", async () => {
  assertEquals(
    await refusalOf(restart({ inputs: null as never })),
    "restart_inputs_missing",
  );
});

test("a run that read its inputs from storage paths is refused", async () => {
  assertEquals(
    await refusalOf(restart({ used_paths: true })),
    "restart_inputs_from_paths",
  );
});

test("inputs sent with a restart are refused", async () => {
  const alsoSent: Partial<RunRestartRequest>[] = [
    { inputs: {} },
    { inputPaths: {} },
    { presetId: "fixed-coding" },
  ];
  for (const sent of alsoSent) {
    const error = await assertRejects(
      () => restart({}, sent),
      StandardError,
    );
    assertEquals((error as StandardError).code, "UNPROCESSABLE");
  }
});

const SETTINGS: RestartSettings = {
  presetId: undefined,
  budgetLimitUsd: "10.00",
  agentId: AGENT,
  workflowId: WORKFLOW,
  runId: RUN,
};

test("a saved workflow restart names the stopped run", () => {
  const saved = savedRestartOf(SETTINGS);
  assert(saved !== null);
  assertEquals(
    savedRestartRun(saved, {
      profileId: PROFILE,
      budgetLimitUsd: "10.00",
    }),
    {
      workflowId: WORKFLOW,
      restartOfRunId: RUN,
      repositoryProfileId: PROFILE,
      executionMode: "repository",
      budgetLimitUsd: "10.00",
      agentId: AGENT,
    },
  );
});

test("a built-in workflow restart is not a saved one", () => {
  assertEquals(
    savedRestartOf({ ...SETTINGS, presetId: "fixed-coding" }),
    null,
  );
  assertEquals(savedRestartOf({ ...SETTINGS, runId: undefined }), null);
  assertEquals(savedRestartOf(undefined), null);
});

test("inputs the workflow no longer accepts are explained", () => {
  assertEquals(
    admissionRefusal({
      kind: "problem",
      problem: {
        status: 422,
        code: "UNPROCESSABLE",
        title: "Unprocessable",
        issueCodes: ["input_required"],
      },
    } as never).reason,
    "input_refused",
  );
});
