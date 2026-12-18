import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { deterministicWorkflowFailure } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";

const DENIED =
  "WORKFLOW_DATABASE_PERMISSION_DENIED:The server could not save this step's records.";

function pgError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

test("a database permission error fails the run with a step error instead of retrying", () => {
  assertEquals(
    deterministicWorkflowFailure(
      pgError("permission denied for table run_steps", "42501"),
    ),
    DENIED,
  );
});

test("a permission error wrapped by the step runner is still recognised", () => {
  assertEquals(
    deterministicWorkflowFailure(
      new Error("step failed", {
        cause: pgError("permission denied for table run_steps", "42501"),
      }),
    ),
    DENIED,
  );
  assertEquals(
    deterministicWorkflowFailure(
      new Error("permission denied for table artifact_versions"),
    ),
    DENIED,
  );
});

test("known workflow codes keep their code and other errors stay retryable", () => {
  assertEquals(
    deterministicWorkflowFailure(new Error("WORKFLOW_STATE_CONFLICT:moved")),
    "WORKFLOW_STATE_CONFLICT",
  );
  assertEquals(
    deterministicWorkflowFailure(
      pgError("could not serialize access", "40001"),
    ),
    null,
  );
  assertEquals(deterministicWorkflowFailure(new Error("socket hang up")), null);
});
