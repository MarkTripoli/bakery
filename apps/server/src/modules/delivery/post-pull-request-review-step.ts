import type { z } from "zod";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../platform/database.ts";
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
  providerFailure,
  readRegistrationAuthority,
  runActor,
  tokenAuthorityOf,
} from "./pull-request-registration.ts";

export const POST_PULL_REQUEST_REVIEW_STEP =
  "delivery.post_pull_request_review";

const POST_STEP_DEADLINE_MS = 60_000;

const REVIEW_PERMISSIONS = {
  metadata: "read",
  pull_requests: "write",
} as const;

const RETRYABLE = new Set([
  "DEPENDENCY_UNAVAILABLE",
  "DEPENDENCY_TIMEOUT",
  "PROVIDER_QUOTA_EXCEEDED",
]);

type PostInput = z.output<typeof contractSchemas.PostPullRequestReviewInput>;

export type ReviewFindingLine = PostInput["findings"][number];

export type PostedReview = Readonly<{
  repositoryId: string;
  number: number;
  headSha: string;
  providerReviewId: string;
  findingCount: number;
}>;

export type ReviewPostKey = Readonly<{
  organizationId: string;
  effectKey: string;
  runId: string;
  repositoryId: string;
  number: number;
  headSha: string;
}>;

export type RecordedReviewPost =
  | Readonly<{ kind: "recorded" }>
  | Readonly<{ kind: "posted"; providerReviewId: string }>
  | Readonly<{ kind: "unconfirmed" }>;

export type ReviewPostLedger = Readonly<{
  record(key: ReviewPostKey): Promise<RecordedReviewPost>;
  settle(key: ReviewPostKey, providerReviewId: string): Promise<void>;
  release(key: ReviewPostKey): Promise<void>;
}>;

export type ReviewPostPorts = Readonly<{
  ledger: ReviewPostLedger;
  post(
    review: Readonly<{ number: number; headSha: string; body: string }>,
    signal: AbortSignal,
  ): Promise<GitHubReviewOutcome>;
}>;

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

function refusalReason(error: StandardError): string {
  const params = error.params as { reason?: unknown } | undefined;
  return typeof params?.reason === "string" ? params.reason : error.code;
}

export function reviewEffectKey(
  request: Pick<EngineStepRequest, "runId" | "stepKey">,
  headSha: string,
): string {
  return `review:${request.runId}:${request.stepKey}:${headSha}`;
}

function findingLine(finding: ReviewFindingLine): string {
  const place = finding.line === null
    ? finding.path
    : `${finding.path}:${finding.line}`;
  return `- **${finding.severity}** \`${place}\`: ${finding.detail}`;
}

export function reviewBodyOf(
  headSha: string,
  findings: readonly ReviewFindingLine[],
): string {
  const heading = `Independent review of ${headSha.slice(0, 10)}`;
  if (findings.length === 0) return `${heading}\n\nNo findings.`;
  return [heading, "", ...findings.map(findingLine)].join("\n");
}

export async function postReviewOnce(
  ports: ReviewPostPorts,
  key: ReviewPostKey,
  review: Readonly<{ body: string; findingCount: number }>,
  signal: AbortSignal,
): Promise<EngineStepResult> {
  const output = (providerReviewId: string): PostedReview => ({
    repositoryId: key.repositoryId,
    number: key.number,
    headSha: key.headSha,
    providerReviewId,
    findingCount: review.findingCount,
  });
  const recorded = await ports.ledger.record(key);
  if (recorded.kind === "posted") {
    return { kind: "completed", output: output(recorded.providerReviewId) };
  }
  if (recorded.kind === "unconfirmed") {
    return failed(
      "REVIEW_POST_UNCONFIRMED",
      "An earlier attempt to post this review was recorded but never confirmed. Check the pull request before running the step again.",
    );
  }
  let outcome: GitHubReviewOutcome;
  try {
    outcome = await ports.post({
      number: key.number,
      headSha: key.headSha,
      body: review.body,
    }, signal);
  } catch (error) {
    await ports.ledger.release(key);
    throw error;
  }
  if (outcome.kind === "posted") {
    await ports.ledger.settle(key, outcome.reviewId);
    return { kind: "completed", output: output(outcome.reviewId) };
  }
  if (outcome.kind === "refused") {
    await ports.ledger.release(key);
    return failed(
      "PULL_REQUEST_REVIEW_REFUSED",
      `GitHub refused the review (status ${outcome.status}).`,
    );
  }
  return failed(
    "REVIEW_POST_UNCONFIRMED",
    "GitHub did not confirm the review. Check the pull request before running the step again.",
  );
}

export function postgresReviewPostLedger(
  database: PgDatabase,
): ReviewPostLedger {
  return {
    record: (key) =>
      withPgTransaction(
        database,
        (transaction) => recordReviewPost(transaction, key),
      ),
    settle: (key, providerReviewId) =>
      withPgTransaction(database, async (transaction) => {
        await transaction.query(
          `update bakery.pull_request_review_posts
              set state = 'posted', provider_review_id = $3,
                  settled_at = now()
            where organization_id = $1 and effect_key = $2`,
          [key.organizationId, key.effectKey, providerReviewId],
        );
      }),
    release: (key) =>
      withPgTransaction(database, async (transaction) => {
        await transaction.query(
          `delete from bakery.pull_request_review_posts
            where organization_id = $1 and effect_key = $2
              and state = 'recorded'`,
          [key.organizationId, key.effectKey],
        );
      }),
  };
}

async function recordReviewPost(
  transaction: PgTransactionClient,
  key: ReviewPostKey,
): Promise<RecordedReviewPost> {
  const inserted = await transaction.query<{ effect_key: string }>(
    `insert into bakery.pull_request_review_posts
       (organization_id, effect_key, run_id, repository_id, provider_number,
        head_sha)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (organization_id, effect_key) do nothing
     returning effect_key`,
    [
      key.organizationId,
      key.effectKey,
      key.runId,
      key.repositoryId,
      key.number,
      key.headSha,
    ],
  );
  if (inserted.rows.length === 1) return { kind: "recorded" };
  const existing = await transaction.query<{
    state: string;
    provider_review_id: string | null;
  }>(
    `select state, provider_review_id
       from bakery.pull_request_review_posts
      where organization_id = $1 and effect_key = $2`,
    [key.organizationId, key.effectKey],
  );
  const row = existing.rows[0];
  return row?.state === "posted" && row.provider_review_id !== null
    ? { kind: "posted", providerReviewId: row.provider_review_id }
    : { kind: "unconfirmed" };
}

export type PostPullRequestReviewStepDependencies = Readonly<{
  database: PgDatabase;
  registration: ReconcileDependencies;
  ports?: (
    request: EngineStepRequest,
    repositoryId: string,
  ) => Promise<ReviewPostPorts>;
}>;

async function githubPorts(
  deps: PostPullRequestReviewStepDependencies,
  request: EngineStepRequest,
  repositoryId: string,
  signal: AbortSignal,
): Promise<ReviewPostPorts> {
  const registration = deps.registration;
  const connectionId = await withPgTransaction(
    deps.database,
    async (transaction) => {
      await runActor(transaction, {
        organizationId: request.organizationId,
        principalId: request.requestedBy,
      });
      return await connectionIdFor(
        transaction,
        request.organizationId,
        repositoryId,
      );
    },
  );
  const generation = registration.broker.generation(connectionId);
  const read = await withPgTransaction(
    deps.database,
    async (transaction) => ({
      authority: await readRegistrationAuthority(
        transaction,
        request.organizationId,
        request.taskId,
        { repositoryId, runId: request.runId },
        connectionId,
        false,
      ),
      credentials: await readAppCredentials(transaction),
    }),
  );
  const token = await mintInstallationToken(
    registration,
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
  return {
    ledger: postgresReviewPostLedger(deps.database),
    post: async (review, postSignal) => {
      try {
        return await registration.github.postPullRequestReview({
          token: token.token,
          fullName: read.authority.displayName,
          number: review.number,
          headSha: review.headSha,
          body: review.body,
        }, postSignal);
      } catch (error) {
        forgetFailedToken(
          registration,
          read.authority.connectionId,
          token.token,
          error,
          postSignal,
        );
        postSignal.throwIfAborted();
        throw providerFailure(error);
      }
    },
  };
}

async function runPost(
  deps: PostPullRequestReviewStepDependencies,
  request: EngineStepRequest,
): Promise<EngineStepResult> {
  const parsed = contractSchemas.PostPullRequestReviewInput.safeParse(
    request.input,
  );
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
  const signal = AbortSignal.timeout(POST_STEP_DEADLINE_MS);
  try {
    const ports = deps.ports
      ? await deps.ports(request, repositoryId)
      : await githubPorts(deps, request, repositoryId, signal);
    return await postReviewOnce(
      ports,
      {
        organizationId: request.organizationId,
        effectKey: reviewEffectKey(request, parsed.data.headSha),
        runId: request.runId,
        repositoryId,
        number: parsed.data.number,
        headSha: parsed.data.headSha,
      },
      {
        body: reviewBodyOf(parsed.data.headSha, parsed.data.findings),
        findingCount: parsed.data.findings.length,
      },
      signal,
    );
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
    if (RETRYABLE.has(error.code)) {
      return { kind: "pending", reason: error.code };
    }
    return failed(error.code, refusalReason(error));
  }
}

export function createPostPullRequestReviewStepRunner(
  deps: PostPullRequestReviewStepDependencies,
): EngineStepRunner {
  return {
    handles: (action) => action === POST_PULL_REQUEST_REVIEW_STEP,
    run: (request) => runPost(deps, request),
  };
}
