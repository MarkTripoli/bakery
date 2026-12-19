import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  supportedActions,
  usesSharedWorkspace,
} from "../../apps/worker/src/supervisor-claims.ts";
import type { SupervisorState } from "../../apps/worker/src/supervisor-state.ts";

const executorActions = [
  "agent.freeform",
  "harness.implement",
  "harness.repair",
  "quality.check",
  "review.independent",
  "rpi.research",
];

function workerRunning(
  actions: readonly string[],
  executor: readonly string[] | null = executorActions,
): SupervisorState {
  const active = new Map(
    actions.map((action, index) => [
      `attempt-${index}`,
      { assignment: { action } },
    ]),
  );
  const state = {
    executor: executor === null ? {} : { supportedActions: executor },
    preparedSecretInvoker: undefined,
    active,
  };
  return state as unknown as SupervisorState;
}

test("an idle worker asks for every action it supports (#2009)", () => {
  assertEquals(supportedActions(workerRunning([])), executorActions);
});

test("a worker running an edit does not ask for another job that uses its workspace (#2009)", () => {
  for (
    const running of ["harness.implement", "harness.repair", "rpi.research"]
  ) {
    assertEquals(supportedActions(workerRunning([running])), [
      "agent.freeform",
      "quality.check",
      "review.independent",
    ]);
  }
});

test("jobs that work in their own checkout leave the workspace open (#2009)", () => {
  assertEquals(
    supportedActions(
      workerRunning(["agent.freeform", "quality.check", "review.independent"]),
    ),
    executorActions,
  );
});

test("a worker whose only actions use the workspace asks for nothing while one runs (#2009)", () => {
  assertEquals(
    supportedActions(
      workerRunning(["harness.implement"], [
        "harness.implement",
        "harness.repair",
      ]),
    ),
    null,
  );
});

test("a worker with no action list asks for nothing while an edit runs (#2009)", () => {
  assertEquals(supportedActions(workerRunning([], null)), undefined);
  assertEquals(
    supportedActions(workerRunning(["harness.implement"], null)),
    null,
  );
});

test("only edits and research use the shared workspace (#2009)", () => {
  assertEquals(
    executorActions.filter(usesSharedWorkspace),
    ["harness.implement", "harness.repair", "rpi.research"],
  );
});
