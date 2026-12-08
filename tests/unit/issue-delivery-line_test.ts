import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { Translator } from "@bakery/i18n";
import { createTranslator } from "../../packages/i18n/src/index.ts";
import {
  deliveryLine,
  type IssueDeliveryView,
  pageDeliveryLine,
} from "../../apps/web/src/pages/issues/delivery-line.ts";
import {
  deliveryIsOvertaken,
  type IssueRow,
  listedStatus,
} from "../../apps/web/src/pages/issue-state.ts";
import { overtakenByDelivery } from "../../apps/web/src/pages/issues/work-model.ts";

const t = createTranslator({
  locale: "en",
  surface: "unit",
}) as unknown as Translator;

const delivery = (
  overrides: Partial<IssueDeliveryView>,
): IssueDeliveryView => ({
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
});

const line = (overrides: Partial<IssueDeliveryView>): string | null =>
  deliveryLine(delivery(overrides), t);

test("an issue's delivery line says where its work is (#429)", () => {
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
  assertEquals(line({ state: "question_open" }), null);
  assertEquals(
    line({ state: "question_expired" }),
    "A question went unanswered",
  );
});

test("a paused issue names the person who paused it (#429)", () => {
  assertEquals(
    line({ state: "paused", pausedBy: "person", pausedByName: "Dana" }),
    "By Dana",
  );
  assertEquals(line({ state: "paused" }), null);
  assertEquals(
    line({
      state: "paused",
      pausedBy: "bakery",
      pausedReason: "hold_label_added",
    }),
    null,
  );
});

test("a stopped issue gives only the reason, when there is one (#429)", () => {
  const stopped = (stopReason: IssueDeliveryView["stopReason"]) =>
    line({ state: "stopped", stopReason });
  assertEquals(stopped(null), null);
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
      "verifier_requested_changes",
    ] as const).map(stopped),
    [
      "The fix and the review disagree about a blocking finding.",
      "The review failed.",
      "No reviewer could run.",
      "The checks couldn't run.",
      "The checks are out of date.",
      "The same blocking finding came back.",
      "It used all its fix tries.",
      "It ran out of time to fix.",
      "It reached its cost limit while fixing.",
      "No review policy is set.",
      "The review asked for changes.",
    ],
  );
});

test("the issue page keeps a line only where nothing else says it (#429)", () => {
  const onPage = (overrides: Partial<IssueDeliveryView>) =>
    pageDeliveryLine(delivery(overrides), t);
  assertEquals(onPage({ state: "starting" }), "Starting");
  assertEquals(onPage({ state: "merged" }), "Merged");
  assertEquals(
    onPage({ state: "stopped", stopReason: "review_failed" }),
    "The review failed.",
  );
  assertEquals(onPage({ state: "finished", pullRequestNumber: 214 }), null);
  assertEquals(onPage({ state: "question_expired" }), null);
  assertEquals(
    onPage({ state: "paused", pausedBy: "person", pausedByName: "Dana" }),
    null,
  );
});

const row = (
  disposition: string,
  state: IssueDeliveryView["state"],
): IssueRow =>
  ({
    activeRequest: { disposition },
    delivery: delivery({ state }),
    openQuestionCount: 0,
    snapshot: { state: "open" },
    state: "open",
  }) as unknown as IssueRow;

test("the status word follows the delivery unless Bakery suspended the request (#429)", () => {
  assertEquals(listedStatus(row("active", "stopped"), false), "stopped");
  assertEquals(listedStatus(row("active", "paused"), false), "deliveryPaused");
  assertEquals(
    listedStatus(row("active", "question_open"), false),
    "needsAnswer",
  );
  assertEquals(listedStatus(row("suspended", "paused"), false), "paused");
  assertEquals(
    listedStatus(row("active", "question_expired"), false),
    "inProgress",
  );
});

test("a closed or switched-off issue, or one that cannot start, keeps its status word over a stopped delivery (#429)", () => {
  const closed = {
    ...row("completed", "stopped"),
    snapshot: { state: "closed" },
    state: "closed",
  } as unknown as IssueRow;
  assertEquals(listedStatus(closed, false), "closed");
  assertEquals(deliveryIsOvertaken(closed, false), true);
  assertEquals(deliveryIsOvertaken(row("active", "stopped"), false), false);
  assertEquals(
    listedStatus(row("completed", "stopped"), true),
    "repositoryOff",
  );
  for (
    const [verdict, shown] of [["waiting", "waiting"], [
      "rejected",
      "cannotStart",
    ]]
  ) {
    const unready = {
      ...row("completed", "stopped"),
      latestReadiness: { verdict },
    } as unknown as IssueRow;
    assertEquals(listedStatus(unready, false), shown);
  }
  const ready = {
    ...row("completed", "stopped"),
    latestReadiness: { verdict: "ready" },
  } as unknown as IssueRow;
  assertEquals(listedStatus(ready, false), "stopped");
});

test("the work badge never reads as running once the delivery stopped (#429)", () => {
  const request = (progress: "active" | "completed") => ({
    progress,
    workflowRunId: "00000000-0000-4000-8000-000000000002",
  });
  const stopped = delivery({ state: "stopped" });
  assertEquals(overtakenByDelivery(request("active"), stopped), "stopped");
  assertEquals(overtakenByDelivery(request("completed"), stopped), null);
  assertEquals(
    overtakenByDelivery(request("active"), delivery({ state: "paused" })),
    "deliveryPaused",
  );
  assertEquals(
    overtakenByDelivery(
      request("active"),
      delivery({ state: "stopped", runId: null }),
    ),
    null,
  );
});

test("finished, merged and released issues name the branch or environment (#429)", () => {
  assertEquals(line({ state: "finished" }), "Done");
  assertEquals(line({ state: "finished", pullRequestNumber: 214 }), "Done");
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
  assertEquals(released("healthy", null), null);
});
