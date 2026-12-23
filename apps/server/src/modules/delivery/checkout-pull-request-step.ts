import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import { readAppCredentials } from "../integrations/callbacks.ts";
import {
  forgetFailedToken,
  mintReadToken,
} from "../integrations/fact-reads.ts";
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

export const CHECKOUT_PULL_REQUEST_STEP = "delivery.checkout_pull_request";

const CHECKOUT_STEP_DEADLINE_MS = 60_000;

const RETRYABLE = new Set([
  "DEPENDENCY_UNAVAILABLE",
  "DEPENDENCY_TIMEOUT",
  "PROVIDER_QUOTA_EXCEEDED",
]);

const PULL_REQUEST_URL =
  /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/;

export type PullRequestReference = Readonly<{
  number: number;
  fullName: string | null;
}>;

export function pullRequestReferenceOf(
  text: string,
): PullRequestReference | null {
  const reference = text.trim();
  const bare = /^#?(\d+)$/.exec(reference);
  if (bare) return toReference(bare[1]!, null);
  const url = PULL_REQUEST_URL.exec(reference);
  return url ? toReference(url[2]!, url[1]!) : null;
}

function toReference(
  digits: string,
  fullName: string | null,
): PullRequestReference | null {
  const number = Number(digits);
  return Number.isSafeInteger(number) && number > 0
    ? { number, fullName }
    : null;
}

function sameRepository(expected: string, named: string | null): boolean {
  return named === null || named.toLowerCase() === expected.toLowerCase();
}

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

function refusalReason(error: StandardError): string {
  const params = error.params as { reason?: unknown } | undefined;
  return typeof params?.reason === "string" ? params.reason : error.code;
}

export type CheckoutPullRequestStepDependencies = Readonly<{
  database: PgDatabase;
  registration: ReconcileDependencies;
}>;

async function runCheckout(
  deps: CheckoutPullRequestStepDependencies,
  request: EngineStepRequest,
): Promise<EngineStepResult> {
  const parsed = contractSchemas.CheckoutPullRequestInput.safeParse(
    request.input,
  );
  if (!parsed.success) {
    return failed("STEP_INPUT_INVALID", "The step's input is not valid.");
  }
  const reference = pullRequestReferenceOf(parsed.data.pullRequest);
  if (reference === null) {
    return failed("STEP_INPUT_INVALID", "pull_request_reference_invalid");
  }
  const repositoryId = parsed.data.repositoryId ?? request.repositoryId;
  if (repositoryId === null) {
    return failed(
      "REPOSITORY_REQUIRED",
      "The step names no repository and its run has none.",
    );
  }
  const signal = AbortSignal.timeout(CHECKOUT_STEP_DEADLINE_MS);
  const registration = deps.registration;
  try {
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
    if (!sameRepository(read.authority.displayName, reference.fullName)) {
      return failed(
        "PULL_REQUEST_REPOSITORY_MISMATCH",
        "pull_request_names_another_repository",
      );
    }
    const token = await mintReadToken(
      registration,
      tokenAuthorityOf(read.authority, generation, read.credentials),
      "pull_request",
      signal,
    );
    if (token.kind === "refused") {
      return failed(
        "PULL_REQUEST_READ_AUTHORITY_MISSING",
        "provider_read_authority_changed",
      );
    }
    let pullRequest;
    try {
      pullRequest = await registration.github.readPullRequest({
        token: token.token,
        fullName: read.authority.displayName,
        number: reference.number,
      }, signal);
    } catch (error) {
      forgetFailedToken(
        registration,
        read.authority.connectionId,
        token.token,
        error,
        signal,
      );
      signal.throwIfAborted();
      throw providerFailure(error);
    }
    if ("kind" in pullRequest) {
      return failed("PULL_REQUEST_NOT_FOUND", "pull_request_not_found");
    }
    if (pullRequest.state !== "open") {
      return failed("PULL_REQUEST_NOT_OPEN", "pull_request_not_open");
    }
    return {
      kind: "completed",
      output: {
        repositoryId,
        number: pullRequest.number,
        headSha: pullRequest.headSha,
      },
    };
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
    if (RETRYABLE.has(error.code)) {
      return { kind: "pending", reason: error.code };
    }
    return failed(error.code, refusalReason(error));
  }
}

export function createCheckoutPullRequestStepRunner(
  deps: CheckoutPullRequestStepDependencies,
): EngineStepRunner {
  return {
    handles: (action) => action === CHECKOUT_PULL_REQUEST_STEP,
    run: (request) => runCheckout(deps, request),
  };
}
