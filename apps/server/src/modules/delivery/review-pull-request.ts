export const CHECKOUT_PULL_REQUEST_STEP = "delivery.checkout_pull_request";
export const POST_PULL_REQUEST_REVIEW_STEP =
  "delivery.post_pull_request_review";

export type PullRequestReferenceResult =
  | Readonly<{ kind: "ok"; number: number }>
  | Readonly<{ kind: "refused"; reason: string }>;

const PULL_REQUEST_URL =
  /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i;

function positiveNumber(text: string): number | null {
  const value = Number(text);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function parsePullRequestReference(
  reference: string,
  repositoryFullName: string,
): PullRequestReferenceResult {
  const trimmed = reference.trim();
  if (/^#?\d+$/.test(trimmed)) {
    const number = positiveNumber(trimmed.replace("#", ""));
    return number === null
      ? { kind: "refused", reason: "pull_request_reference_invalid" }
      : { kind: "ok", number };
  }
  const match = PULL_REQUEST_URL.exec(trimmed);
  if (match === null) {
    return { kind: "refused", reason: "pull_request_reference_invalid" };
  }
  const named = `${match[1]}/${match[2]}`.toLowerCase();
  if (named !== repositoryFullName.toLowerCase()) {
    return { kind: "refused", reason: "pull_request_other_repository" };
  }
  const number = positiveNumber(match[3]!);
  return number === null
    ? { kind: "refused", reason: "pull_request_reference_invalid" }
    : { kind: "ok", number };
}

export type PullRequestSnapshot = Readonly<{
  number: number;
  state: "open" | "closed";
  merged: boolean;
  headSha: string;
  headRepositoryFullName: string | null;
  baseRepositoryFullName: string;
}>;

export type PullRequestCheckoutResult =
  | Readonly<{ kind: "ok"; number: number; headSha: string }>
  | Readonly<{ kind: "refused"; reason: string }>;

export function pullRequestCheckout(
  snapshot: PullRequestSnapshot,
): PullRequestCheckoutResult {
  if (snapshot.merged) {
    return { kind: "refused", reason: "pull_request_merged" };
  }
  if (snapshot.state !== "open") {
    return { kind: "refused", reason: "pull_request_closed" };
  }
  const sameRepository = snapshot.headRepositoryFullName !== null &&
    snapshot.headRepositoryFullName.toLowerCase() ===
      snapshot.baseRepositoryFullName.toLowerCase();
  if (!sameRepository) {
    return { kind: "refused", reason: "pull_request_other_repository" };
  }
  return { kind: "ok", number: snapshot.number, headSha: snapshot.headSha };
}

export type ReviewCommentFinding = Readonly<{
  severity: string;
  message: string;
  path?: string;
  line?: number;
}>;

export type ReviewCommentInput = Readonly<{
  headSha: string;
  findings: readonly ReviewCommentFinding[];
}>;

function findingLine(finding: ReviewCommentFinding): string {
  const place = finding.path === undefined
    ? ""
    : finding.line === undefined
    ? ` (${finding.path})`
    : ` (${finding.path}:${finding.line})`;
  return `- **${finding.severity}**${place}: ${finding.message}`;
}

export function reviewCommentBody(input: ReviewCommentInput): string {
  const shortSha = input.headSha.slice(0, 12);
  if (input.findings.length === 0) {
    return `Independent review of ${shortSha}: no findings.`;
  }
  const count = input.findings.length;
  const noun = count === 1 ? "finding" : "findings";
  return [
    `Independent review of ${shortSha}: ${count} ${noun}.`,
    "",
    ...input.findings.map(findingLine),
  ].join("\n");
}

export type PostReviewRequest = Readonly<{
  pullRequestNumber: number;
  headSha: string;
  body: string;
  idempotencyKey: string;
}>;

export type PostReviewPort = (request: PostReviewRequest) => Promise<void>;

export type PostedReviewLedger = Readonly<{
  has: (idempotencyKey: string) => Promise<boolean>;
  record: (idempotencyKey: string) => Promise<void>;
}>;

export type PostPullRequestReviewResult =
  | Readonly<{ kind: "posted"; headSha: string; findings: number }>
  | Readonly<{ kind: "already_posted"; headSha: string }>
  | Readonly<{ kind: "refused"; reason: string }>;

export function reviewPostIdempotencyKey(
  pullRequestNumber: number,
  headSha: string,
): string {
  return `review-pull-request:${pullRequestNumber}:${headSha}`;
}

export async function postPullRequestReview(
  input: Readonly<{
    pullRequestNumber: number;
    headSha: string;
    findings: readonly ReviewCommentFinding[];
    currentHeadSha: string;
  }>,
  post: PostReviewPort,
  ledger: PostedReviewLedger,
): Promise<PostPullRequestReviewResult> {
  if (input.currentHeadSha !== input.headSha) {
    return { kind: "refused", reason: "pull_request_head_moved" };
  }
  const idempotencyKey = reviewPostIdempotencyKey(
    input.pullRequestNumber,
    input.headSha,
  );
  if (await ledger.has(idempotencyKey)) {
    return { kind: "already_posted", headSha: input.headSha };
  }
  try {
    await post({
      pullRequestNumber: input.pullRequestNumber,
      headSha: input.headSha,
      body: reviewCommentBody(input),
      idempotencyKey,
    });
  } catch {
    return { kind: "refused", reason: "pull_request_review_post_failed" };
  }
  await ledger.record(idempotencyKey);
  return {
    kind: "posted",
    headSha: input.headSha,
    findings: input.findings.length,
  };
}
