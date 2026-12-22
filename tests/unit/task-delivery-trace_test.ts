import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  deliveryTrace,
  mayDo,
  tracePath,
  unknownEvidence,
} from "../../apps/web/src/pages/task-delivery/trace.ts";
import type { RunDeliveryResponse } from "../../apps/web/src/api/client.ts";

const SHA = "4be19c2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function trace(patch: Partial<RunDeliveryResponse> = {}): RunDeliveryResponse {
  return {
    runId: "11111111-1111-4111-8111-111111111111",
    issue: {
      id: "22222222-2222-4222-8222-222222222222",
      key: "acme/web#7",
      url: "https://example.test/7",
      state: "open",
    },
    run: {
      id: "11111111-1111-4111-8111-111111111111",
      taskId: "33333333-3333-4333-8333-333333333333",
      status: "succeeded",
    },
    candidate: null,
    checks: [],
    review: null,
    repairs: { tries: 0, remaining: 3, exhausted: false },
    mergeBlocked: false,
    missingEvidence: [],
    pullRequest: {
      id: "44444444-4444-4444-8444-444444444444",
      url: "https://example.test/pull/12",
      providerNumber: 12,
    },
    merge: { state: "merged", mergedSha: SHA, attemptId: null },
    deployment: null,
    pendingApproval: null,
    allowedActions: [],
    ...patch,
  } as RunDeliveryResponse;
}

function deployment(
  patch: Partial<NonNullable<RunDeliveryResponse["deployment"]>> = {},
): NonNullable<RunDeliveryResponse["deployment"]> {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    environment: "production",
    revision: SHA,
    status: "healthy",
    health: "healthy",
    rollback: {
      available: true,
      failed: false,
      previousRevision: "b".repeat(40),
    },
    ...patch,
  };
}

test("the path runs issue, pull request, merge and release in order", () => {
  const parts = tracePath(trace({ deployment: deployment() }));
  assertEquals(parts.map((part) => part.kind), [
    "issue",
    "pullRequest",
    "merged",
    "running",
  ]);
});

test("the path leaves out the issue when there is none", () => {
  const parts = tracePath(trace({ issue: null }));
  assertEquals(parts.map((part) => part.kind), ["pullRequest", "merged"]);
});

test("the path says merged only when the merge is merged", () => {
  const parts = tracePath(
    trace({ merge: { state: "unknown", mergedSha: null, attemptId: null } }),
  );
  assertEquals(parts.map((part) => part.kind), ["issue", "pullRequest"]);
});

test("the path says running only when the release is healthy", () => {
  for (
    const health of [
      "pending",
      "degraded",
      "failed",
      "unknown",
      "rolled_back",
    ] as const
  ) {
    const parts = tracePath(trace({ deployment: deployment({ health }) }));
    assert(!parts.some((part) => part.kind === "running"), health);
  }
});

test("an evidence code with no home is unknown, the known ones are not", () => {
  assertEquals(
    unknownEvidence([
      "candidate_moved",
      "approval_pending",
      "decision_stop:repair_cycles_exhausted",
      "review_missing",
    ]),
    false,
  );
  assertEquals(unknownEvidence(["candidate_moved", "something_new"]), true);
});

test("a failed run step is known evidence", () => {
  assertEquals(unknownEvidence(["run_step_failed:implement"]), false);
});

test("a button shows only when the trace lists the action", () => {
  const listed = deliveryTrace(trace({ allowedActions: ["rollback"] }));
  assert(mayDo(listed, "rollback", true));
  assert(!mayDo(listed, "merge", true));
  assert(mayDo(listed, "rollback", false));
});

test("without a trace the existing rules decide", () => {
  assert(mayDo(null, "merge", true));
  assert(!mayDo(null, "merge", false));
});

test("rollback is offered only when the release can be rolled back", () => {
  assertEquals(
    deliveryTrace(trace({ deployment: deployment() })).rollback
      ?.previousRevision,
    "b".repeat(40),
  );
  assertEquals(
    deliveryTrace(
      trace({
        deployment: deployment({
          rollback: { available: false, failed: false, previousRevision: null },
        }),
      }),
    ).rollback,
    null,
  );
  assertEquals(deliveryTrace(trace()).rollback, null);
});
