import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { PrincipalType } from "../../packages/contracts/src/contracts.ts";
import { StandardError, toProblem } from "../../packages/contracts/src/http.ts";
import { runControlAction } from "../../apps/server/src/modules/execution/control.ts";

const RUN = "11111111-1111-4111-8111-111111111111";

test("controlling a run with no task, version or conversation is a 409 with an issue", async () => {
  const queries: string[] = [];
  const transaction = {
    query: (sql: string) => {
      queries.push(sql);
      return Promise.resolve({
        rows: [{
          id: RUN,
          kind: "workflow",
          status: "running",
          task_id: null,
          workflow_version_id: null,
          conversation_id: null,
        }],
      });
    },
  };
  const context = {
    transaction,
    authority: {
      organizationId: "22222222-2222-4222-8222-222222222222",
      subject: { principalId: "33333333-3333-4333-8333-333333333333" },
    },
    principal: { principalType: PrincipalType.Human },
    params: { id: RUN },
    traceId: "44444444444444444444444444444444",
    requestId: "55555555-5555-4555-8555-555555555555",
  } as unknown as Parameters<typeof runControlAction>[0];

  let thrown: unknown;
  try {
    await runControlAction(context, { action: "cancel" } as never);
  } catch (error) {
    thrown = error;
  }
  assert(thrown instanceof StandardError, "expected a StandardError");
  const problem = toProblem(thrown, {
    requestId: "55555555-5555-4555-8555-555555555555",
    traceId: "44444444444444444444444444444444",
    publicBaseUrl: "https://bakery.example",
  });
  assertEquals(problem.status, 409);
  assertEquals(problem.reason, "run_owner_invalid");
  assertEquals(
    Array.isArray(problem.issues) && problem.issues.length > 0,
    true,
  );
  assertEquals(queries.length, 1, "nothing is written for a refused control");
});
