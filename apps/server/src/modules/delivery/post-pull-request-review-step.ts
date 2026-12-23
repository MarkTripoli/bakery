import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import { readAppCredentials } from "../integrations/callbacks.ts";
import {
  forgetFailedToken,
  mintInstallationToken,
} from "../integrations/fact-reads.ts";
import type { GitHubReviewOutcome } from "../integrations/github-app.ts";
import type { ReconcileDependencies } from "../integrations/reconcile.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import {
  connectionIdFor,
  readRegistrationAuthority,
  runActor,
  tokenAuthorityOf,
} from "./pull-request-registration.ts";

export const POST_PULL_REQUEST_REVIEW_STEP =
  "delivery.post_pull_request_review";

const POST_STEP_DEADLINE_MS = 60_000;

const REVIEW_BODY_MAX = 65_536;

const REVIEW_PERMISSIONS = {
  metadata: "read",
  pull_requests: "write",
} as const;

const RETRYABLE = new Set([
  "DEPENDENCY_UNAVAILABLE",
  "DEPENDENCY_TIMEOUT",
  "PROVIDER_QUOTA_EXCEEDED",
]);

const ReviewFindingSchema = z.object({
  severity: z.string(),
  path: z.string(),
  line: z.number().int().nullable().optional(),
  body: z.string(),
});

const PostPullRequestReviewInputSchema = z.object({
  repositoryId: z.string().uuid().optional(),
  pullRequestNumber: z.number().int().min(1),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
  findings: z.array(ReviewFindingSchema).max(100),
});

export type ReviewFindingToPost = z.output<typeof ReviewFindingSchema>;

export type PostPullRequestReview = Readonly<{
  organizationId: string;
  taskId: string;
  runId: string;
  principalId: string;
  repositoryId: string;
  pullRequestNumber: number;
  headSha: string;
  findings: readonly ReviewFindingToPost[];
}>;

export type PostedPullRequestReview = Readonly<{
  pullRequestNumber: number;
  reviewId: string;
  findingCount: number;
}>;

export type PullRequestReviewClient = Readonly<{
  postPullRequestReview(
    request: {
      token: string;
      fullName: string;
      number: number;
      commitSha: string;
      body: string;
    },
    signal: AbortSignal,
  ): Promise<GitHubReviewOutcome>;
}>;

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

function findingLine(finding: ReviewFindingToPost): string {
  const where = finding.line === null || finding.line === undefined
    ? finding.path
    : `${finding.path}:${finding.line}`;
  return `- **${finding.severity}** \`${where}\`: ${finding.body}`;
}

export function renderReviewBody(
  findings: readonly ReviewFindingToPost[],
): string {
  const text = findings.length === 0
    ? "Independent review found no issues."
    : [
      `Independent review found ${findings.length} ${
        findings.length === 1 ? "issue" : "issues"
      }:`,
      "",
      ...findings.map(findingLine),
    ].join("\n");
  return text.slice(0, REVIEW_BODY_MAX);
}

export async function postFindingsReview(
  client: PullRequestReviewClient,
  request: Readonly<{
    token: string;
    fullName: string;
    number: number;
    headSha: string;
    findings: readonly ReviewFindingToPost[];
  }>,
  signal: AbortSignal,
): Promise<PostedPullRequestReview> {
  const outcome = await client.postPullRequestReview({
    token: request.token,
    fullName: request.fullName,
    number: request.number,
    commitSha: request.headSha,
    body: renderReviewBody(request.findings),
  }, signal);
  if (outcome.kind === "refused") {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "pull_request_review_refused" },
    });
  }
  return {
    pullRequestNumber: request.number,
    reviewId: outcome.reviewId,
    findingCount: request.findings.length,
  };
}

export async function postReviewForRun(
  database: PgDatabase,
  dependencies: ReconcileDependencies,
  post: PostPullRequestReview,
  signal: AbortSignal,
): Promise<PostedPullRequestReview> {
  const connectionId = await withPgTransaction(
    database,
    async (transaction) => {
      await runActor(transaction, post);
      return await connectionIdFor(
        transaction,
        post.organizationId,
        post.repositoryId,
      );
    },
  );
  const generation = dependencies.broker.generation(connectionId);
  const read = await withPgTransaction(database, async (transaction) => ({
    authority: await readRegistrationAuthority(
      transaction,
      post.organizationId,
      post.taskId,
      { repositoryId: post.repositoryId, runId: post.runId },
      connectionId,
      false,
    ),
    credentials: await readAppCredentials(transaction),
  }));
  const token = await mintInstallationToken(
    dependencies,
    tokenAuthorityOf(read.authority, generation, read.credentials),
    REVIEW_PERMISSIONS,
    signal,
  );
  if (token.kind === "refused") {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "provider_review_authority_missing" },
    });
  }
  try {
    return await postFindingsReview(dependencies.github, {
      token: token.token,
      fullName: read.authority.displayName,
      number: post.pullRequestNumber,
      headSha: post.headSha,
      findings: post.findings,
    }, signal);
  } catch (error) {
    if (error instanceof StandardError) throw error;
    forgetFailedToken(
      dependencies,
      read.authority.connectionId,
      token.token,
      error,
      signal,
    );
    signal.throwIfAborted();
    throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
  }
}

function refusalReason(error: StandardError): string {
  const reason = (error.params as { reason?: unknown } | undefined)?.reason;
  return typeof reason === "string" ? reason : error.code;
}

async function runPost(
  database: PgDatabase,
  dependencies: ReconcileDependencies,
  request: EngineStepRequest,
  post: typeof postReviewForRun,
): Promise<EngineStepResult> {
  const parsed = PostPullRequestReviewInputSchema.safeParse(request.input);
  if (!parsed.success) {
    return failed("STEP_INPUT_INVALID", "The step's input is not valid.");
  }
  const repositoryId = parsed.data.repositoryId ?? request.repositoryId;
  if (repositoryId === null) {
    return failed(
      "REPOSITORY_REQUIRED",
      "The step names no repository and its run has none.",
    );
  }
  try {
    const posted = await post(database, dependencies, {
      organizationId: request.organizationId,
      taskId: request.taskId,
      runId: request.runId,
      principalId: request.requestedBy,
      repositoryId,
      pullRequestNumber: parsed.data.pullRequestNumber,
      headSha: parsed.data.headSha,
      findings: parsed.data.findings,
    }, AbortSignal.timeout(POST_STEP_DEADLINE_MS));
    return { kind: "completed", output: posted };
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
    if (RETRYABLE.has(error.code)) return { kind: "pending" };
    return failed(error.code, refusalReason(error));
  }
}

export function createPostPullRequestReviewStepRunner(
  deps: Readonly<{
    database: PgDatabase;
    registration: ReconcileDependencies;
    post?: typeof postReviewForRun;
  }>,
): EngineStepRunner {
  return {
    handles: (action) => action === POST_PULL_REQUEST_REVIEW_STEP,
    run: (request) =>
      runPost(
        deps.database,
        deps.registration,
        request,
        deps.post ?? postReviewForRun,
      ),
  };
}
