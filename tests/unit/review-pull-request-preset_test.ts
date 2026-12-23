import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  REVIEW_PULL_REQUEST_DEFINITION,
  REVIEW_PULL_REQUEST_PRESET,
  workflowPresetById,
} from "../../packages/contracts/src/workflow-presets.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import {
  createPostPullRequestReviewStepRunner,
  POST_PULL_REQUEST_REVIEW_STEP,
  postFindingsReview,
  type PullRequestReviewClient,
  renderReviewBody,
} from "../../apps/server/src/modules/delivery/post-pull-request-review-step.ts";
import type { PgDatabase } from "../../apps/server/src/platform/database.ts";
import type { ReconcileDependencies } from "../../apps/server/src/modules/integrations/reconcile.ts";

const headSha = "a".repeat(40);

const finding = {
  severity: "major",
  path: "src/a.ts",
  line: 7,
  body: "Handle the empty case.",
};

type FlowStep = { id: string; uses: string; effectKey?: readonly string[] };

function flowSteps(): readonly FlowStep[] {
  const flow = REVIEW_PULL_REQUEST_DEFINITION.steps[0] as {
    steps: readonly FlowStep[];
  };
  return flow.steps;
}

test("the review pull request preset is registered under its id", () => {
  assertEquals(
    workflowPresetById("review-pull-request"),
    REVIEW_PULL_REQUEST_PRESET,
  );
  assertEquals(REVIEW_PULL_REQUEST_PRESET.revision, 1);
});

test("the review pull request preset reviews and posts, and builds and pushes nothing", () => {
  assertEquals(flowSteps().map((step) => step.uses), [
    "review.independent",
    "delivery.post_pull_request_review",
  ]);
  const forbidden = [
    "harness.implement",
    "harness.repair",
    "delivery.push_run_branch",
    "delivery.open_pull_request",
  ];
  for (const step of flowSteps()) {
    assert(!forbidden.includes(step.uses));
  }
});

test("the review post step is keyed by the review so a replay does not post twice", () => {
  const post = flowSteps().find((step) =>
    step.uses === POST_PULL_REQUEST_REVIEW_STEP
  );
  assertEquals(post?.effectKey, [
    "review-post",
    "$task.id",
    "$step.flow.review.reviewId",
  ]);
});

test("the review pull request preset digest pins its canonical specification", async () => {
  assertEquals(
    REVIEW_PULL_REQUEST_PRESET.digest,
    await sha256Hex(canonicalJson(REVIEW_PULL_REQUEST_PRESET.spec)),
  );
});

test("the review body lists each finding with its severity and place", () => {
  assertEquals(
    renderReviewBody([finding]),
    "Independent review found 1 issue:\n\n- **major** `src/a.ts:7`: Handle the empty case.",
  );
  assertEquals(renderReviewBody([]), "Independent review found no issues.");
});

test("posting findings calls the client once with the review text", async () => {
  const calls: unknown[] = [];
  const client: PullRequestReviewClient = {
    postPullRequestReview(request) {
      calls.push(request);
      return Promise.resolve({ kind: "posted", reviewId: "991" });
    },
  };
  const posted = await postFindingsReview(client, {
    token: "t",
    fullName: "o/r",
    number: 12,
    headSha,
    findings: [finding],
  }, AbortSignal.timeout(1_000));
  assertEquals(calls.length, 1);
  assertEquals(calls[0], {
    token: "t",
    fullName: "o/r",
    number: 12,
    commitSha: headSha,
    body: renderReviewBody([finding]),
  });
  assertEquals(posted, {
    pullRequestNumber: 12,
    reviewId: "991",
    findingCount: 1,
  });
});

test("the post step runner completes with the posted review and hands the findings on", async () => {
  const seen: unknown[] = [];
  const runner = createPostPullRequestReviewStepRunner({
    database: {} as PgDatabase,
    registration: {} as ReconcileDependencies,
    post: (_database, _dependencies, post) => {
      seen.push(post);
      return Promise.resolve({
        pullRequestNumber: post.pullRequestNumber,
        reviewId: "5",
        findingCount: post.findings.length,
      });
    },
  });
  assert(runner.handles(POST_PULL_REQUEST_REVIEW_STEP));
  const result = await runner.run({
    organizationId: "org",
    runId: "run",
    taskId: "task",
    repositoryId: "00000000-0000-4000-8000-0000000000a1",
    requestedBy: "person",
    traceId: "trace",
    stepKey: "flow.post_review",
    iteration: 0,
    action: POST_PULL_REQUEST_REVIEW_STEP,
    input: { pullRequestNumber: 3, headSha, findings: [finding] },
  });
  assertEquals(result, {
    kind: "completed",
    output: { pullRequestNumber: 3, reviewId: "5", findingCount: 1 },
  });
  assertEquals(seen.length, 1);
});

test("the post step runner refuses an input that is not a review to post", async () => {
  const runner = createPostPullRequestReviewStepRunner({
    database: {} as PgDatabase,
    registration: {} as ReconcileDependencies,
  });
  const result = await runner.run({
    organizationId: "org",
    runId: "run",
    taskId: "task",
    repositoryId: null,
    requestedBy: "person",
    traceId: "trace",
    stepKey: "flow.post_review",
    iteration: 0,
    action: POST_PULL_REQUEST_REVIEW_STEP,
    input: { pullRequestNumber: 0 },
  });
  assertEquals(result.kind, "failed");
});
