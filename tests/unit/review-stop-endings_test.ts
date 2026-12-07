import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  FROM_DECISION_STOP_OUTCOME,
  normalizeWorkflowStop,
} from "../../packages/contracts/src/human-approval.ts";
import {
  DELIVERY_DECISION_REASONS,
  deliveryStopEnding,
} from "../../packages/contracts/src/review-evidence.ts";

const chosen = (reason: string) =>
  normalizeWorkflowStop({ outcome: FROM_DECISION_STOP_OUTCOME, reason });

test("every reason a review can stop a run on has an outcome and a sentence; a clean review has none (#429)", () => {
  for (const reason of DELIVERY_DECISION_REASONS) {
    const ending = deliveryStopEnding(reason);
    assertEquals(ending === undefined, reason === "clean", reason);
  }
});

test("a stop chosen from the ruling takes the outcome and sentence of its reason (#429)", () => {
  assertEquals(
    [
      "repeated_blocker",
      "dispute_upheld",
      "reviewer_unavailable",
      "repair_selected",
    ].map((reason) => chosen(reason)),
    [
      {
        outcome: "no_progress",
        reason: "The same problem came back after a fix.",
      },
      { outcome: "needs_human", reason: "The fix and the review disagree." },
      { outcome: "blocked", reason: "The review couldn't finish." },
      {
        outcome: "needs_human",
        reason: "Bakery used every try, and the review still asks for changes.",
      },
    ],
  );
});

test("a stop cannot take its ending from a reason that stops nothing (#429)", () => {
  for (const reason of ["clean", "The plan is too big."]) {
    assertThrows(
      () => chosen(reason),
      Error,
      "WORKFLOW_STOP_DECISION_UNKNOWN",
    );
  }
});
