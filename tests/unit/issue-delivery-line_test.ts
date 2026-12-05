import { assertEquals } from "@std/assert";
import type { Translator } from "@bakery/i18n";
import { createTranslator } from "../../packages/i18n/src/index.ts";
import {
  deliveryLine,
  type IssueDeliveryView,
} from "../../apps/web/src/pages/issues/delivery-line.ts";

const t = createTranslator({
  locale: "en",
  surface: "unit",
}) as unknown as Translator;

const line = (overrides: Partial<IssueDeliveryView>): string =>
  deliveryLine({
    taskId: "00000000-0000-4000-8000-000000000001",
    runId: "00000000-0000-4000-8000-000000000002",
    state: "working",
    stepKey: null,
    approvalFor: null,
    environment: null,
    releaseStatus: null,
    pullRequestId: null,
    pullRequestNumber: null,
    targetBranch: null,
    stopReason: null,
    mergedBranch: null,
    pausedBy: null,
    pausedByName: null,
    pausedReason: null,
    ...overrides,
  }, t);

Deno.test("an issue's delivery line says where its work is (#429)", () => {
  assertEquals(line({ state: "starting" }), "Starting");
  assertEquals(line({}), "Working");
  assertEquals(
    line({ stepKey: "build_the_phase" }),
    "Working on Build the phase",
  );
  assertEquals(line({ state: "fixing" }), "Fixing what the review found");
  assertEquals(
    line({ state: "approval_waiting", approvalFor: "plan" }),
    "Waiting for approval of the plan",
  );
  assertEquals(
    line({ state: "approval_waiting", approvalFor: "change" }),
    "Waiting for approval of the change",
  );
  assertEquals(
    line({
      state: "approval_waiting",
      approvalFor: "step",
      stepKey: "signoff",
    }),
    "Waiting for approval of Signoff",
  );
  assertEquals(
    line({ state: "approval_waiting", approvalFor: "step" }),
    "Waiting for approval",
  );
  assertEquals(
    line({ state: "question_open" }),
    "Waiting for an answer to a question",
  );
  assertEquals(
    line({ state: "question_expired" }),
    "A question went unanswered",
  );
});

Deno.test("a paused issue says who paused it or what changed (#429)", () => {
  assertEquals(line({ state: "paused" }), "Paused");
  assertEquals(
    line({ state: "paused", pausedBy: "person", pausedByName: "Dana" }),
    "Paused by Dana",
  );
  const bakery = (pausedReason: IssueDeliveryView["pausedReason"]) =>
    line({ state: "paused", pausedBy: "bakery", pausedReason });
  assertEquals(
    bakery("edited_after_setup"),
    "Paused: the issue changed after work started",
  );
  assertEquals(bakery("label_removed"), "Paused: its label was removed");
  assertEquals(bakery("hold_label_added"), "Paused: it has the hold label");
  assertEquals(
    bakery("dependency_unreadable"),
    "Paused: Bakery can't read an issue it depends on",
  );
});

Deno.test("a stopped issue gives the reason when there is one (#429)", () => {
  const stopped = (stopReason: IssueDeliveryView["stopReason"]) =>
    line({ state: "stopped", stopReason });
  assertEquals(stopped(null), "Stopped");
  assertEquals(
    ([
      "dispute_upheld",
      "review_failed",
      "reviewer_unavailable",
      "checks_unavailable",
      "stale_evidence",
      "repeated_blocker",
      "repair_cycles_exhausted",
      "repair_time_exhausted",
      "repair_budget_exhausted",
      "policy_missing",
    ] as const).map(stopped),
    [
      "Stopped: the fix and the review disagree about a blocking finding.",
      "Stopped: the review failed.",
      "Stopped: no reviewer could run.",
      "Stopped: the checks couldn't run.",
      "Stopped: the checks are out of date.",
      "Stopped: the same blocking finding came back.",
      "Stopped: it used all its fix tries.",
      "Stopped: it ran out of time to fix.",
      "Stopped: it reached its cost limit while fixing.",
      "Stopped: no review policy is set.",
    ],
  );
});

Deno.test("finished, merged and released issues name the pull request, branch or environment (#429)", () => {
  assertEquals(line({ state: "finished" }), "Done");
  assertEquals(
    line({ state: "finished", pullRequestNumber: 214 }),
    "Done, with pull request #214",
  );
  assertEquals(line({ state: "merged" }), "Merged");
  assertEquals(
    line({ state: "merged", mergedBranch: "main" }),
    "Merged into main",
  );
  const released = (
    releaseStatus: IssueDeliveryView["releaseStatus"],
    environment: IssueDeliveryView["environment"] = "staging",
  ) => line({ state: "released", environment, releaseStatus });
  assertEquals(released("healthy"), "Released to staging");
  assertEquals(
    released("healthy", "preview"),
    "Released to the preview environment",
  );
  assertEquals(released("queued"), "Releasing to staging");
  assertEquals(released("deploying"), "Releasing to staging");
  assertEquals(released("verifying"), "Releasing to staging");
  assertEquals(released("failed"), "Release to staging failed");
  assertEquals(released("rolling_back"), "Rolling back the release to staging");
  assertEquals(released("rolled_back"), "Release to staging was rolled back");
  assertEquals(released("degraded"), "Release to staging needs checking");
  assertEquals(released("unknown"), "Release to staging needs checking");
});
