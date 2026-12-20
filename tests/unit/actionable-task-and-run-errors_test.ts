import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  createNormalizedCommandMetadata,
  toProblem,
} from "../../packages/contracts/src/http.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";

const TASK = "11111111-1111-4111-8111-111111111111";

function problemOf(error: unknown) {
  return toProblem(error, {
    requestId: "22222222-2222-4222-8222-222222222222",
    traceId: "33333333333333333333333333333333",
    publicBaseUrl: "https://bakery.example",
  });
}

function captureError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

const updateAction = {
  name: "tasks.update",
  method: "PATCH",
  path: "/v1/tasks/:id",
  input: contractSchemas.TaskUpdate,
} as unknown as Parameters<typeof createNormalizedCommandMetadata>[0];

test("a PATCH without Idempotency-Key is a 428 that names the header", () => {
  const request = new Request(`https://bakery.example/v1/tasks/${TASK}`, {
    method: "PATCH",
    headers: { "if-match": '"v1"' },
  });
  const problem = problemOf(
    captureError(() =>
      createNormalizedCommandMetadata(updateAction, request, { id: TASK })
    ),
  );
  assertEquals(problem.status, 428);
  assertEquals(problem.code, "PRECONDITION_REQUIRED");
  assertEquals(
    JSON.stringify(problem.issues).includes("Idempotency-Key"),
    true,
  );
});

test("a PATCH without If-Match is a 428 that names the header", () => {
  const request = new Request(`https://bakery.example/v1/tasks/${TASK}`, {
    method: "PATCH",
    headers: { "idempotency-key": "key-1" },
  });
  const problem = problemOf(
    captureError(() =>
      createNormalizedCommandMetadata(updateAction, request, { id: TASK })
    ),
  );
  assertEquals(problem.status, 428);
  assertEquals(JSON.stringify(problem.issues).includes("If-Match"), true);
});

test("a run start without executionMode names the missing field", () => {
  const result = contractSchemas.RunCreate.safeParse({
    presetId: "fixed-coding",
  });
  assertEquals(result.success, false);
  if (result.success) return;
  const problem = problemOf(result.error);
  assertEquals(
    JSON.stringify(problem.issues).includes("executionMode"),
    true,
  );
});
