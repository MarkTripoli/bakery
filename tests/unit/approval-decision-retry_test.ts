import { test } from "node:test";
import { Hono } from "hono";
import { assertEquals, assertNotEquals } from "../helpers/assert.ts";
import { PrincipalType } from "../../packages/contracts/src/contracts.ts";
import { problemResponse } from "../../packages/contracts/src/http.ts";
import {
  DECISION_RETRY_AFTER_SECONDS,
  decideApproval,
  isDatabaseBusy,
  recordedDecisionReplay,
} from "../../apps/server/src/modules/conversation/approvals.ts";

const ORGANIZATION_ID = "11111111-1111-4111-8111-111111111111";
const PRINCIPAL_ID = "22222222-2222-4222-8222-222222222222";
const APPROVAL_ID = "33333333-3333-4333-8333-333333333333";

function decidedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: APPROVAL_ID,
    kind: "approval",
    conversation_id: "44444444-4444-4444-8444-444444444444",
    task_id: "55555555-5555-4555-8555-555555555555",
    turn_id: null,
    prompt: "Approve plan revision 1: Title",
    status: "answered",
    subject_type: "plan_revision",
    subject_id: "66666666-6666-4666-8666-666666666666",
    subject_digest: "digest",
    scope: { stage: "plan" },
    policy_digest: "policy",
    decision: "approve",
    decision_comment: null,
    decided_by: PRINCIPAL_ID,
    decided_at: "2026-12-19T10:00:00.000Z",
    consumed_at: null,
    consumed_by_run_id: null,
    run_id: null,
    revoked_at: null,
    revoked_by: null,
    expires_at: "2026-12-26T10:00:00.000Z",
    answer_digest: "recorded",
    audience: { type: "task_participants" },
    created_at: "2026-12-19T09:00:00.000Z",
    updated_at: "2026-12-19T10:00:00.000Z",
    version: 2,
    step_key: null,
    answer_handoff: null,
    seat_input: null,
    deciders: [],
    from_documents: [],
    ...overrides,
  } as Parameters<typeof recordedDecisionReplay>[0];
}

test("repeating a decision that already landed returns the same recorded decision", () => {
  const row = decidedRow();
  const first = recordedDecisionReplay(row, "recorded");
  const second = recordedDecisionReplay(row, "recorded");
  assertEquals(first?.decision, "approve");
  assertEquals(first, second);
});

test("a recorded decision is still returned after the approval window passed", () => {
  const replay = recordedDecisionReplay(
    decidedRow({ status: "expired" }),
    "recorded",
  );
  assertEquals(replay?.decision, "approve");
});

test("a different decision on a decided approval is refused and not recorded", () => {
  let refused: unknown;
  try {
    recordedDecisionReplay(decidedRow(), "other");
  } catch (error) {
    refused = error;
  }
  assertNotEquals(refused, undefined);
  assertEquals(
    recordedDecisionReplay(
      decidedRow({ decision: null, answer_digest: null }),
      "x",
    ),
    undefined,
  );
});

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
    isDatabaseBusy(Object.assign(new Error("x"), { code: "55P03" })),
    true,
  );
  assertEquals(
    isDatabaseBusy(new Error("timeout exceeded when trying to connect")),
    true,
  );
  assertEquals(isDatabaseBusy(new Error("boom")), false);
  assertEquals(
    isDatabaseBusy(Object.assign(new Error("x"), { code: "23505" })),
    false,
  );
});
