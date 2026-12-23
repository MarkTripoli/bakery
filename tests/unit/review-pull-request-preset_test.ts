import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  parsePullRequestReference,
  type PostedReviewLedger,
  postPullRequestReview,
  type PostReviewRequest,
  pullRequestCheckout,
  type PullRequestSnapshot,
  reviewCommentBody,
  reviewPostIdempotencyKey,
} from "../../apps/server/src/modules/delivery/review-pull-request.ts";

const REPOSITORY = "acme/widgets";
const HEAD = "0123456789abcdef0123456789abcdef01234567";

function snapshot(
  overrides: Partial<PullRequestSnapshot> = {},
): PullRequestSnapshot {
  return {
    number: 7,
    state: "open",
    merged: false,
    headSha: HEAD,
    headRepositoryFullName: REPOSITORY,
    baseRepositoryFullName: REPOSITORY,
    ...overrides,
  };
}

test("a pull request number is accepted bare or with a hash", () => {
  assertEquals(parsePullRequestReference("7", REPOSITORY), {
    kind: "ok",
    number: 7,
  });
  assertEquals(parsePullRequestReference(" #12 ", REPOSITORY), {
    kind: "ok",
    number: 12,
  });
});

test("a pull request URL of the repository is accepted", () => {
  assertEquals(
    parsePullRequestReference(
      "https://github.com/Acme/Widgets/pull/42/files",
      REPOSITORY,
    ),
    { kind: "ok", number: 42 },
  );
});

test("a pull request URL of another repository is refused with a reason", () => {
  assertEquals(
    parsePullRequestReference(
      "https://github.com/acme/other/pull/42",
      REPOSITORY,
    ),
    { kind: "refused", reason: "pull_request_other_repository" },
  );
});

test("a reference that is neither a number nor a pull request URL is refused", () => {
  for (const reference of ["", "0", "abc", "https://example.com/pull/1"]) {
    assertEquals(parsePullRequestReference(reference, REPOSITORY), {
      kind: "refused",
      reason: "pull_request_reference_invalid",
    });
  }
});

test("an open pull request from the repository checks out its head", () => {
  assertEquals(pullRequestCheckout(snapshot()), {
    kind: "ok",
    number: 7,
    headSha: HEAD,
  });
});

test("a closed pull request is refused with a named reason", () => {
  assertEquals(pullRequestCheckout(snapshot({ state: "closed" })), {
    kind: "refused",
    reason: "pull_request_closed",
  });
});

test("a merged pull request is refused with a named reason", () => {
  assertEquals(
    pullRequestCheckout(snapshot({ state: "closed", merged: true })),
    { kind: "refused", reason: "pull_request_merged" },
  );
});

test("a pull request from another repository is refused with a named reason", () => {
  for (const headRepositoryFullName of ["someone/widgets", null]) {
    assertEquals(
      pullRequestCheckout(snapshot({ headRepositoryFullName })),
      { kind: "refused", reason: "pull_request_other_repository" },
    );
  }
});

test("the review body is built from the findings in order", () => {
  const body = reviewCommentBody({
    headSha: HEAD,
    findings: [
      { severity: "blocker", message: "Leaks a token.", path: "a.ts", line: 3 },
      { severity: "minor", message: "Rename this.", path: "b.ts" },
      { severity: "nit", message: "Spacing." },
    ],
  });
  assertEquals(
    body,
    [
      "Independent review of 0123456789ab: 3 findings.",
      "",
      "- **blocker** (a.ts:3): Leaks a token.",
      "- **minor** (b.ts): Rename this.",
      "- **nit**: Spacing.",
    ].join("\n"),
  );
});

test("a clean review says it has no findings", () => {
  assertEquals(
    reviewCommentBody({ headSha: HEAD, findings: [] }),
    "Independent review of 0123456789ab: no findings.",
  );
});

function memoryLedger(): PostedReviewLedger {
  const keys = new Set<string>();
  return {
    has: (key) => Promise.resolve(keys.has(key)),
    record: (key) => {
      keys.add(key);
      return Promise.resolve();
    },
  };
}

const ONE_FINDING = [{ severity: "minor", message: "Rename this." }];

test("posting sends one review for the reviewed head", async () => {
  const posted: PostReviewRequest[] = [];
  const result = await postPullRequestReview(
    {
      pullRequestNumber: 7,
      headSha: HEAD,
      currentHeadSha: HEAD,
      findings: ONE_FINDING,
    },
    (request) => {
      posted.push(request);
      return Promise.resolve();
    },
    memoryLedger(),
  );
  assertEquals(result, { kind: "posted", headSha: HEAD, findings: 1 });
  assertEquals(posted.length, 1);
  assertEquals(posted[0]!.pullRequestNumber, 7);
  assertEquals(posted[0]!.headSha, HEAD);
  assertEquals(posted[0]!.idempotencyKey, reviewPostIdempotencyKey(7, HEAD));
});

test("a replayed post does not post the review twice", async () => {
  const posted: PostReviewRequest[] = [];
  const ledger = memoryLedger();
  const input = {
    pullRequestNumber: 7,
    headSha: HEAD,
    currentHeadSha: HEAD,
    findings: ONE_FINDING,
  };
  const post = (request: PostReviewRequest) => {
    posted.push(request);
    return Promise.resolve();
  };
  await postPullRequestReview(input, post, ledger);
  const replay = await postPullRequestReview(input, post, ledger);
  assertEquals(replay, { kind: "already_posted", headSha: HEAD });
  assertEquals(posted.length, 1);
});

test("a failed post is a named refusal and may be retried", async () => {
  const ledger = memoryLedger();
  const result = await postPullRequestReview(
    {
      pullRequestNumber: 7,
      headSha: HEAD,
      currentHeadSha: HEAD,
      findings: ONE_FINDING,
    },
    () => Promise.reject(new Error("github unavailable")),
    ledger,
  );
  assertEquals(result, {
    kind: "refused",
    reason: "pull_request_review_post_failed",
  });
  assertEquals(await ledger.has(reviewPostIdempotencyKey(7, HEAD)), false);
});

test("posting is refused when the pull request head moved after the review", async () => {
  const posted: PostReviewRequest[] = [];
  const result = await postPullRequestReview(
    {
      pullRequestNumber: 7,
      headSha: HEAD,
      currentHeadSha: "f".repeat(40),
      findings: [],
    },
    (request) => {
      posted.push(request);
      return Promise.resolve();
    },
    memoryLedger(),
  );
  assertEquals(result, { kind: "refused", reason: "pull_request_head_moved" });
  assertEquals(posted.length, 0);
});
