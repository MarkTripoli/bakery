import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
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
  postgresReviewPostLedger,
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
import { createFetchGitHubAppClient } from "../../apps/server/src/modules/integrations/github-app.ts";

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

function request(
  overrides: Partial<EngineStepRequest> = {},
): EngineStepRequest {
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
    record: (key) => {
      if (!recorded.has(key.effectKey)) {
        recorded.set(key.effectKey, null);
        return Promise.resolve({ kind: "recorded" });
      }
      const providerReviewId = recorded.get(key.effectKey) ?? null;
      return Promise.resolve(
        providerReviewId === null
          ? { kind: "unconfirmed" }
          : { kind: "posted", providerReviewId },
      );
    },
    settle: (key, providerReviewId) => {
      recorded.set(key.effectKey, providerReviewId);
      return Promise.resolve();
    },
    release: (key) => {
      recorded.delete(key.effectKey);
      return Promise.resolve();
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
    post: (review) => {
      keyRecordedAtPost.push(recorded.size === 1);
      posts.push(review);
      return Promise.resolve(outcome);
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

test("the review step's input, which names no evidence, satisfies ReviewInput", () => {
  const review = presetSteps.find((step) => step.id === "review") as
    | (StepNode & { with: Record<string, unknown> })
    | undefined;
  assertEquals(Object.keys(review!.with).sort(), ["repositoryId", "revision"]);
  assert(
    contractSchemas.ReviewInput.safeParse({
      repositoryId: REPOSITORY_ID,
      revision: HEAD,
    }).success,
  );
  assert(
    !contractSchemas.ReviewInput.safeParse({
      repositoryId: REPOSITORY_ID,
      revision: HEAD,
      evidence: [],
    }).success,
  );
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
  assert(
    body.includes("- **major** `src/a.ts:3`: The value can be null here."),
  );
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
    ports: () => Promise.resolve(ports),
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
    ports: () => Promise.resolve(ports),
  });
  const result = await runner.run(
    request({ input: { number: 7, headSha: "short", findings: [] } }),
  );
  assertEquals(result.kind, "failed");
  assertEquals(posts.length, 0);
});

type Statement = { sql: string; values: readonly unknown[] | undefined };

function scriptedDatabase(rowsFor: (sql: string) => unknown[]) {
  const statements: Statement[] = [];
  const query = (sql: string, values?: unknown[]) => {
    statements.push({ sql, values });
    return Promise.resolve({ rows: rowsFor(sql) });
  };
  const database = {
    connect: () => Promise.resolve({ query, release: () => {} }),
  } as unknown as PgDatabase;
  const work = () =>
    statements.filter((statement) =>
      !/^(begin|commit|rollback)/.test(statement.sql)
    );
  return { database, work };
}

test("the ledger records a new key with an insert that does nothing on conflict", async () => {
  const { database, work } = scriptedDatabase((sql) =>
    sql.startsWith("insert") ? [{ effect_key: postKey().effectKey }] : []
  );
  const recorded = await postgresReviewPostLedger(database).record(postKey());
  assertEquals(recorded, { kind: "recorded" });
  const [insert] = work();
  assertEquals(work().length, 1);
  assert(
    insert!.sql.includes("insert into bakery.pull_request_review_posts"),
  );
  assert(
    insert!.sql.includes(
      "on conflict (organization_id, effect_key) do nothing",
    ),
  );
  assertEquals(insert!.values, [
    "org",
    postKey().effectKey,
    "run",
    REPOSITORY_ID,
    7,
    HEAD,
  ]);
});

test("the ledger answers a key already posted with the review GitHub gave", async () => {
  const { database, work } = scriptedDatabase((sql) =>
    sql.startsWith("select")
      ? [{ state: "posted", provider_review_id: "991" }]
      : []
  );
  const recorded = await postgresReviewPostLedger(database).record(postKey());
  assertEquals(recorded, { kind: "posted", providerReviewId: "991" });
  const lookup = work()[1]!;
  assert(lookup.sql.includes("from bakery.pull_request_review_posts"));
  assertEquals(lookup.values, ["org", postKey().effectKey]);
});

test("the ledger answers a key recorded but never settled as unconfirmed", async () => {
  const recordedOnly = scriptedDatabase((sql) =>
    sql.startsWith("select")
      ? [{ state: "recorded", provider_review_id: null }]
      : []
  );
  assertEquals(
    await postgresReviewPostLedger(recordedOnly.database).record(postKey()),
    { kind: "unconfirmed" },
  );
  const postedWithoutId = scriptedDatabase((sql) =>
    sql.startsWith("select")
      ? [{ state: "posted", provider_review_id: null }]
      : []
  );
  assertEquals(
    await postgresReviewPostLedger(postedWithoutId.database).record(postKey()),
    { kind: "unconfirmed" },
  );
});

test("the ledger settles a key with the review id and releases only a recorded key", async () => {
  const settling = scriptedDatabase(() => []);
  await postgresReviewPostLedger(settling.database).settle(postKey(), "991");
  const [update] = settling.work();
  assertEquals(settling.work().length, 1);
  assert(update!.sql.includes("update bakery.pull_request_review_posts"));
  assert(update!.sql.includes("state = 'posted'"));
  assertEquals(update!.values, ["org", postKey().effectKey, "991"]);

  const releasing = scriptedDatabase(() => []);
  await postgresReviewPostLedger(releasing.database).release(postKey());
  const [removal] = releasing.work();
  assertEquals(releasing.work().length, 1);
  assert(removal!.sql.includes("delete from bakery.pull_request_review_posts"));
  assert(removal!.sql.includes("state = 'recorded'"));
  assertEquals(removal!.values, ["org", postKey().effectKey]);
});

type ReviewCall = {
  url: string;
  method: string | undefined;
  authorization: string | undefined;
  body: unknown;
};

function reviewClient(answer: (calls: ReviewCall[]) => Promise<Response>) {
  const calls: ReviewCall[] = [];
  const client = createFetchGitHubAppClient((input, init) => {
    const headers = init?.headers as Record<string, string> | undefined;
    calls.push({
      url: String(input),
      method: init?.method,
      authorization: headers?.Authorization,
      body: init?.body === undefined
        ? undefined
        : JSON.parse(String(init.body)),
    });
    return answer(calls);
  });
  return { client, calls };
}

const reviewRequest = {
  token: "installation-token",
  fullName: "acme/widgets",
  number: 7,
  headSha: HEAD,
  body: "Independent review of bbbbbbbbbb\n\nNo findings.",
};

test("the GitHub client posts a comment review on the exact commit and answers its id", async () => {
  const { client, calls } = reviewClient(() =>
    Promise.resolve(Response.json({ id: 991 }, { status: 200 }))
  );
  const outcome = await client.postPullRequestReview(
    reviewRequest,
    AbortSignal.timeout(1_000),
  );
  assertEquals(outcome, { kind: "posted", reviewId: "991" });
  assertEquals(calls, [{
    url: "https://api.github.com/repos/acme/widgets/pulls/7/reviews",
    method: "POST",
    authorization: "Bearer installation-token",
    body: { commit_id: HEAD, body: reviewRequest.body, event: "COMMENT" },
  }]);
});

test("the GitHub client reports the statuses GitHub refuses a review with", async () => {
  for (const status of [403, 404, 422]) {
    const { client } = reviewClient(() =>
      Promise.resolve(Response.json({ message: "no" }, { status }))
    );
    assertEquals(
      await client.postPullRequestReview(
        reviewRequest,
        AbortSignal.timeout(1_000),
      ),
      { kind: "refused", status },
    );
  }
});

test("the GitHub client does not claim a review it could not confirm", async () => {
  const unreadable = reviewClient(() =>
    Promise.resolve(Response.json({ unexpected: true }, { status: 200 }))
  );
  assertEquals(
    await unreadable.client.postPullRequestReview(
      reviewRequest,
      AbortSignal.timeout(1_000),
    ),
    { kind: "unknown" },
  );
  const serverError = reviewClient(() =>
    Promise.resolve(Response.json({}, { status: 500 }))
  );
  assertEquals(
    await serverError.client.postPullRequestReview(
      reviewRequest,
      AbortSignal.timeout(1_000),
    ),
    { kind: "unknown" },
  );
});

test("a review request that times out is unknown, never refused", async () => {
  const client = createFetchGitHubAppClient(
    (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        );
      }),
    { requestTimeoutMs: 20 },
  );
  assertEquals(
    await client.postPullRequestReview(
      reviewRequest,
      AbortSignal.timeout(5_000),
    ),
    { kind: "unknown" },
  );
});
