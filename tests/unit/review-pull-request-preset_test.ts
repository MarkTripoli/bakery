import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  REVIEW_PULL_REQUEST_PRESET,
  WORKFLOW_PRESETS,
  workflowPresetById,
} from "../../packages/contracts/src/workflow-presets.ts";
import {
  WORKFLOW_ACTION_METADATA,
  type WorkflowActionName,
} from "../../packages/contracts/src/workflow-action-registry.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../packages/contracts/src/workflow-compiler/canonical.ts";
import {
  CHECKOUT_PULL_REQUEST_STEP,
  pullRequestReferenceOf,
} from "../../apps/server/src/modules/delivery/checkout-pull-request-step.ts";
import {
  createPostPullRequestReviewStepRunner,
  POST_PULL_REQUEST_REVIEW_STEP,
  postReviewOnce,
  reviewBodyOf,
  type ReviewFindingLine,
  type ReviewPostKey,
  type ReviewPostLedger,
  type ReviewPostPorts,
} from "../../apps/server/src/modules/delivery/post-pull-request-review-step.ts";
import type { EngineStepRequest } from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import type { PgDatabase } from "../../apps/server/src/platform/database.ts";
import type { ReconcileDependencies } from "../../apps/server/src/modules/integrations/reconcile.ts";

type StepNode = { id: string; uses?: string; steps?: StepNode[] };

function flattenedSteps(nodes: readonly StepNode[]): StepNode[] {
  return nodes.flatMap((node) =>
    node.steps === undefined ? [node] : flattenedSteps(node.steps)
  );
}

const presetSteps = flattenedSteps(
  REVIEW_PULL_REQUEST_PRESET.spec.kind === "workflow"
    ? REVIEW_PULL_REQUEST_PRESET.spec.steps as unknown as StepNode[]
    : [],
);

const HEAD = "b".repeat(40);
const REPOSITORY_ID = "00000000-0000-4000-8000-0000000000a1";

const FINDING: ReviewFindingLine = {
  fingerprint: "a".repeat(64),
  severity: "major",
  blocking: true,
  path: "src/a.ts",
  line: 3,
  detail: "The value can be null here.",
};

function request(overrides: Partial<EngineStepRequest> = {}): EngineStepRequest {
  return {
    organizationId: "00000000-0000-4000-8000-0000000000b1",
    runId: "00000000-0000-4000-8000-0000000000c1",
    taskId: "00000000-0000-4000-8000-0000000000d1",
    repositoryId: REPOSITORY_ID,
    requestedBy: "00000000-0000-4000-8000-0000000000e1",
    traceId: "trace",
    stepKey: "flow.post",
    iteration: 0,
    action: POST_PULL_REQUEST_REVIEW_STEP,
    input: { number: 7, headSha: HEAD, findings: [FINDING] },
    ...overrides,
  };
}

function memoryLedger() {
  const recorded = new Map<string, string | null>();
  const ledger: ReviewPostLedger = {
    record: async (key) => {
      if (!recorded.has(key.effectKey)) {
        recorded.set(key.effectKey, null);
        return { kind: "recorded" };
      }
      const providerReviewId = recorded.get(key.effectKey) ?? null;
      return providerReviewId === null
        ? { kind: "unconfirmed" }
        : { kind: "posted", providerReviewId };
    },
    settle: async (key, providerReviewId) => {
      recorded.set(key.effectKey, providerReviewId);
    },
    release: async (key) => {
      recorded.delete(key.effectKey);
    },
  };
  return { ledger, recorded };
}

function fakePorts(
  outcome: Awaited<ReturnType<ReviewPostPorts["post"]>> = {
    kind: "posted",
    reviewId: "991",
  },
) {
  const { ledger, recorded } = memoryLedger();
  const posts: { number: number; headSha: string; body: string }[] = [];
  const keyRecordedAtPost: boolean[] = [];
  const ports: ReviewPostPorts = {
    ledger,
    post: async (review) => {
      keyRecordedAtPost.push(recorded.size === 1);
      posts.push(review);
      return outcome;
    },
  };
  return { ports, posts, recorded, keyRecordedAtPost };
}

function postKey(): ReviewPostKey {
  return {
    organizationId: "org",
    effectKey: "review:run:flow.post:" + HEAD,
    runId: "run",
    repositoryId: REPOSITORY_ID,
    number: 7,
    headSha: HEAD,
  };
}

test("the review-only preset is checkout, review and post, and builds nothing", () => {
  assertEquals(presetSteps.map((step) => step.id), [
    "checkout",
    "review",
    "post",
  ]);
  assertEquals(presetSteps.map((step) => step.uses), [
    "delivery.checkout_pull_request",
    "review.independent",
    "delivery.post_pull_request_review",
  ]);
  const forbidden = [
    "harness.implement",
    "harness.repair",
    "delivery.push_run_branch",
    "delivery.open_pull_request",
  ];
  for (const step of presetSteps) {
    assert(!forbidden.includes(step.uses ?? ""), `${step.id} builds`);
  }
  assertEquals(REVIEW_PULL_REQUEST_PRESET.stages, []);
  assertEquals(
    workflowPresetById("review-pull-request"),
    REVIEW_PULL_REQUEST_PRESET,
  );
  assert(WORKFLOW_PRESETS.includes(REVIEW_PULL_REQUEST_PRESET));
});

test("the review-only preset digest is the sha256 of its canonical specification", async () => {
  assertEquals(
    REVIEW_PULL_REQUEST_PRESET.digest,
    await sha256Hex(canonicalJson(REVIEW_PULL_REQUEST_PRESET.spec)),
  );
  assert(/^[0-9a-f]{64}$/.test(REVIEW_PULL_REQUEST_PRESET.digest));
  assert(!/^0+$/.test(REVIEW_PULL_REQUEST_PRESET.digest));
  assertEquals(REVIEW_PULL_REQUEST_PRESET.revision, 1);
});

test("the post action is a keyed external effect and checkout is the only revision step", () => {
  assertEquals(
    WORKFLOW_ACTION_METADATA["delivery.post_pull_request_review"].effectPolicy,
    "external_effect_keyed",
  );
  const used = presetSteps.map((step) => step.uses as WorkflowActionName);
  const revisionActions = used.filter((action) =>
    WORKFLOW_ACTION_METADATA[action].effectPolicy === "workspace_revision"
  );
  assertEquals(revisionActions, [CHECKOUT_PULL_REQUEST_STEP]);
});

test("a pull request is named by number or by its GitHub URL", () => {
  assertEquals(pullRequestReferenceOf("42"), { number: 42, fullName: null });
  assertEquals(pullRequestReferenceOf(" #42 "), { number: 42, fullName: null });
  assertEquals(
    pullRequestReferenceOf("https://github.com/acme/widgets/pull/17/files"),
    { number: 17, fullName: "acme/widgets" },
  );
  assertEquals(pullRequestReferenceOf("0"), null);
  assertEquals(pullRequestReferenceOf("acme/widgets"), null);
  assertEquals(
    pullRequestReferenceOf("https://example.com/acme/widgets/pull/1"),
    null,
  );
});

test("the review body lists every finding with its place", () => {
  const body = reviewBodyOf(HEAD, [
    FINDING,
    { ...FINDING, severity: "note", line: null, path: "README.md" },
  ]);
  assert(body.includes("Independent review of bbbbbbbbbb"));
  assert(body.includes("- **major** `src/a.ts:3`: The value can be null here."));
  assert(body.includes("- **note** `README.md`: The value can be null here."));
  assertEquals(
    reviewBodyOf(HEAD, []),
    "Independent review of bbbbbbbbbb\n\nNo findings.",
  );
});

test("posting records the key first and calls the client once with the findings", async () => {
  const { ports, posts, recorded, keyRecordedAtPost } = fakePorts();
  const body = reviewBodyOf(HEAD, [FINDING]);
  const result = await postReviewOnce(
    ports,
    postKey(),
    { body, findingCount: 1 },
    AbortSignal.timeout(1_000),
  );
  assertEquals(posts, [{ number: 7, headSha: HEAD, body }]);
  assertEquals(keyRecordedAtPost, [true]);
  assertEquals(recorded.get(postKey().effectKey), "991");
  assertEquals(result, {
    kind: "completed",
    output: {
      repositoryId: REPOSITORY_ID,
      number: 7,
      headSha: HEAD,
      providerReviewId: "991",
      findingCount: 1,
    },
  });
});

test("a replay with the recorded key does not call the client again", async () => {
  const { ports, posts } = fakePorts();
  const review = { body: reviewBodyOf(HEAD, [FINDING]), findingCount: 1 };
  const first = await postReviewOnce(
    ports,
    postKey(),
    review,
    AbortSignal.timeout(1_000),
  );
  const replay = await postReviewOnce(
    ports,
    postKey(),
    review,
    AbortSignal.timeout(1_000),
  );
  assertEquals(posts.length, 1);
  assertEquals(replay, first);
});

test("a post GitHub did not confirm is never repeated and says why", async () => {
  const { ports, posts } = fakePorts({ kind: "unknown" });
  const review = { body: "body", findingCount: 0 };
  const first = await postReviewOnce(
    ports,
    postKey(),
    review,
    AbortSignal.timeout(1_000),
  );
  const replay = await postReviewOnce(
    ports,
    postKey(),
    review,
    AbortSignal.timeout(1_000),
  );
  assertEquals(posts.length, 1);
  assertEquals(first.kind, "failed");
  assertEquals(replay.kind, "failed");
});

test("a refused review releases its key so the step can be tried again", async () => {
  const { ports, posts, recorded } = fakePorts({
    kind: "refused",
    status: 422,
  });
  const result = await postReviewOnce(
    ports,
    postKey(),
    { body: "body", findingCount: 0 },
    AbortSignal.timeout(1_000),
  );
  assertEquals(result.kind, "failed");
  assertEquals(recorded.size, 0);
  assertEquals(posts.length, 1);
});

test("starting the post step posts the findings once and replays without posting", async () => {
  const { ports, posts } = fakePorts();
  const runner = createPostPullRequestReviewStepRunner({
    database: {} as unknown as PgDatabase,
    registration: {} as unknown as ReconcileDependencies,
    ports: async () => ports,
  });
  assert(runner.handles(POST_PULL_REQUEST_REVIEW_STEP));
  assert(!runner.handles("delivery.open_pull_request"));
  const first = await runner.run(request());
  const replay = await runner.run(request());
  assertEquals(first.kind, "completed");
  assertEquals(replay, first);
  assertEquals(posts.length, 1);
  assertEquals(posts[0]!.headSha, HEAD);
  assert(posts[0]!.body.includes("src/a.ts:3"));
});

test("the post step refuses an input that is not a review of a pull request", async () => {
  const { ports, posts } = fakePorts();
  const runner = createPostPullRequestReviewStepRunner({
    database: {} as unknown as PgDatabase,
    registration: {} as unknown as ReconcileDependencies,
    ports: async () => ports,
  });
  const result = await runner.run(
    request({ input: { number: 7, headSha: "short", findings: [] } }),
  );
  assertEquals(result.kind, "failed");
  assertEquals(posts.length, 0);
});
