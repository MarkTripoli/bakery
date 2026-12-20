import { test } from "node:test";
import { Hono } from "hono";
import { assertEquals } from "../helpers/assert.ts";
import { PrincipalType } from "../../packages/contracts/src/contracts.ts";
import { problemResponse } from "../../packages/contracts/src/http.ts";
import {
  DECISION_RETRY_AFTER_SECONDS,
  decideApproval,
} from "../../apps/server/src/modules/conversation/approvals.ts";
import { isPostgresBusy } from "../../apps/server/src/platform/postgres-errors.ts";

const ORGANIZATION_ID = "11111111-1111-4111-8111-111111111111";
const PRINCIPAL_ID = "22222222-2222-4222-8222-222222222222";
const APPROVAL_ID = "33333333-3333-4333-8333-333333333333";

test("a slow database answers 503 with Retry-After, never 500 or 504", async () => {
  const slow = Object.assign(
    new Error("canceling statement due to statement timeout"),
    {
      code: "57014",
    },
  );
  const context = {
    params: { id: APPROVAL_ID },
    requestId: "request",
    traceId: "trace",
    authority: {
      organizationId: ORGANIZATION_ID,
      subject: {
        principalId: PRINCIPAL_ID,
        principalType: PrincipalType.Human,
      },
    },
    transaction: {
      query: () => Promise.reject(slow),
    },
  };
  const app = new Hono();
  app.post("/decide", async (c) => {
    try {
      return c.json(
        await decideApproval(
          context as unknown as Parameters<typeof decideApproval>[0],
          { decision: "approve", expectedVersion: 1 },
        ),
      );
    } catch (error) {
      return problemResponse(c, error, {
        publicBaseUrl: "https://bakery.test",
      });
    }
  });
  const response = await app.request("/decide", { method: "POST" });
  assertEquals(response.status, 503);
  assertEquals(
    response.headers.get("Retry-After"),
    String(DECISION_RETRY_AFTER_SECONDS),
  );
  const body = await response.json() as { retryable: boolean; status: number };
  assertEquals(body.retryable, true);
  assertEquals(body.status, 503);
});

test("only database timeouts and exhaustion count as busy", () => {
  assertEquals(
    isPostgresBusy(Object.assign(new Error("x"), { code: "55P03" })),
    true,
  );
  assertEquals(
    isPostgresBusy(new Error("timeout exceeded when trying to connect")),
    true,
  );
  assertEquals(
    isPostgresBusy(
      new Error("wrapped", {
        cause: Object.assign(new Error("x"), { code: "57014" }),
      }),
    ),
    true,
  );
  assertEquals(isPostgresBusy(new Error("boom")), false);
  assertEquals(isPostgresBusy(new Error("the provider timed out")), false);
  assertEquals(
    isPostgresBusy(Object.assign(new Error("x"), { code: "23505" })),
    false,
  );
});
