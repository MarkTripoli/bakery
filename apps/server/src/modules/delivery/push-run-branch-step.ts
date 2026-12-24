import {
  contractSchemas,
  MAX_ARTIFACT_BYTES,
} from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../platform/database.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { readAppCredentials } from "../integrations/callbacks.ts";
import {
  forgetFailedToken,
  mintInstallationToken,
} from "../integrations/fact-reads.ts";
import { isGitBranchName } from "../integrations/github-app.ts";
import type { ReconcileDependencies } from "../integrations/reconcile.ts";
import { attemptProducedCandidateSql } from "../execution/kept-work.ts";
import { readStoredVersionBytes } from "../knowledge/reads.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import {
  connectionIdFor,
  defaultBranchOf,
  readRegistrationAuthority,
  runActor,
  tokenAuthorityOf,
} from "./pull-request-registration.ts";
import { runPushTarget } from "./continued-pull-request.ts";
import {
  pushRunBranch,
  type RunBranchPushDependencies,
  type RunBranchPushResult,
} from "./run-branch-push.ts";
import {
  createUnfinishedRunBranchFollowUp,
  postgresUnfinishedRunStore,
} from "./push-unfinished-run-branch.ts";

export const PUSH_RUN_BRANCH_STEP = "delivery.push_run_branch";

export function runBranchName(runId: string): string {
  return `bakery/run-${runId}`;
}

export const RUN_BUNDLE_MEDIA_TYPE = "application/x-git-bundle";

const PUSH_STEP_DEADLINE_MS = 60_000;

export const PUSH_STEP_PACING = { retryMs: 10_000, waitLimitMs: 10 * 60_000 };

const PUSH_PERMISSIONS = { metadata: "read", contents: "write" } as const;

const RETRYABLE = new Set([
  "DEPENDENCY_UNAVAILABLE",
  "DEPENDENCY_TIMEOUT",
  "PROVIDER_QUOTA_EXCEEDED",
]);

export type RunBranchRemote = (repositoryFullName: string) => string;

export const githubRunBranchRemote: RunBranchRemote = (repositoryFullName) =>
  `https://github.com/${repositoryFullName}.git`;

export type PushRunBranchStepDependencies = Readonly<{
  database: PgDatabase;
  registration: ReconcileDependencies;
  blobStore?: OrganizationBlobStore;
  remoteUrl?: RunBranchRemote;
  git?: RunBranchPushDependencies;
}>;

type BundleRow = {
  content: Buffer | null;
  blob_id: string | null;
  sha256: string;
  size_bytes: number;
  subject_revision: string;
  subject_base_revision: string | null;
};

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

const WORKFLOWS_PERMISSION_REFUSAL =
  /refusing to allow .+? to create or update workflow `?([^`\s]+)`? without `?(?:workflows`? permission|workflow`? scope)/;

function pushFailure(
  pushed: Extract<RunBranchPushResult, { kind: "failed" }>,
  headSha: string,
  branch: string,
): EngineStepResult {
  const detail =
    `${pushed.command} exited ${pushed.exitCode}: ${pushed.stderrTail}`;
  const refusedFile = WORKFLOWS_PERMISSION_REFUSAL.exec(pushed.stderrTail)?.[1];
  if (refusedFile === undefined) {
    return failed("RUN_BRANCH_PUSH_FAILED", detail);
  }
  return failed(
    "RUN_BRANCH_WORKFLOWS_PERMISSION_MISSING",
    [
      `GitHub refused the push because the app is missing the workflows permission needed to change ${refusedFile}.`,
      `Commit ${headSha} was not pushed to ${branch}.`,
      "The run's .bundle artifacts keep it for 30 days.",
      "To push it by hand, download them, run `git fetch <file>.bundle refs/bakery/candidate` for each one, oldest first,",
      `then run \`git push origin ${headSha}:refs/heads/${branch}\`.`,
      `\n${detail}`,
    ].join(" "),
  );
}

function refusalReason(error: StandardError): string {
  const params = error.params as { reason?: unknown } | undefined;
  return typeof params?.reason === "string" ? params.reason : error.code;
}

async function readRunBundle(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
  headSha: string,
): Promise<BundleRow | null> {
  const result = await transaction.query<BundleRow>(
    `select version.content, version.blob_id, version.sha256,
            version.size_bytes, version.subject_revision,
            version.subject_base_revision
       from bakery.artifact_versions version
       join bakery.job_attempts attempt
         on attempt.organization_id = version.organization_id
        and attempt.id = version.attempt_id
      where version.organization_id = $1 and version.run_id = $2
        and version.subject_revision = $3 and version.media_type = $4
        and version.publication_status = 'current'
        and version.purged_at is null and ${
      attemptProducedCandidateSql("attempt")
    }
      order by version.created_at desc, version.id desc
      limit 1`,
    [organizationId, runId, headSha, RUN_BUNDLE_MEDIA_TYPE],
  );
  return result.rows[0] ?? null;
}

async function readRunBundleChain(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
  headSha: string,
): Promise<BundleRow[]> {
  const chain: BundleRow[] = [];
  const read = new Set<string>();
  let revision: string | null = headSha;
  while (revision !== null && !read.has(revision)) {
    read.add(revision);
    const row: BundleRow | null = await readRunBundle(
      transaction,
      organizationId,
      runId,
      revision,
    );
    if (row === null) break;
    chain.unshift(row);
    revision = row.subject_base_revision;
  }
  return chain;
}

async function runPush(
  deps: PushRunBranchStepDependencies,
  request: EngineStepRequest,
  options: Readonly<{ advancesOwnBranch?: boolean }> = {},
): Promise<EngineStepResult> {
  const parsed = contractSchemas.PushRunBranchInput.safeParse(request.input);
  if (!parsed.success) {
    return failed("STEP_INPUT_INVALID", "The step's input is not valid.");
  }
  const { headSha } = parsed.data;
  const repositoryId = parsed.data.repositoryId ?? request.repositoryId;
  const continued = parsed.data.branch !== undefined || repositoryId === null
    ? null
    : await withPgTransaction(
      deps.database,
      async (transaction) =>
        await runPushTarget(
          transaction,
          request.organizationId,
          request.runId,
        ),
    );
  const updates = continued?.repositoryId === repositoryId ? continued : null;
  const branch = parsed.data.branch ?? updates?.branch ??
    runBranchName(request.runId);
  if (repositoryId === null) {
    return failed(
      "REPOSITORY_REQUIRED",
      "The step names no repository and its run has none.",
    );
  }
  if (!isGitBranchName(branch)) {
    return failed("STEP_INPUT_INVALID", "branch_name_invalid");
  }
  const signal = AbortSignal.timeout(PUSH_STEP_DEADLINE_MS);
  const registration = deps.registration;
  const actor = {
    organizationId: request.organizationId,
    principalId: request.requestedBy,
  };
  try {
    const connectionId = await withPgTransaction(
      deps.database,
      async (transaction) => {
        await runActor(transaction, actor);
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
        defaultBranch: await defaultBranchOf(
          transaction,
          request.organizationId,
          repositoryId,
        ),
        bundles: await readRunBundleChain(
          transaction,
          request.organizationId,
          request.runId,
          headSha,
        ),
      }),
    );
    if (branch === read.defaultBranch) {
      return failed("RUN_BRANCH_IS_DEFAULT", "branch_is_default_branch");
    }
    if (read.bundles.length === 0) {
      return failed("RUN_BUNDLE_MISSING", "run_bundle_missing");
    }
    if (
      read.bundles.some((row) => Number(row.size_bytes) > MAX_ARTIFACT_BYTES)
    ) {
      return failed("RUN_BUNDLE_TOO_LARGE", "run_bundle_too_large");
    }
    const earlierBundles = [];
    for (const row of read.bundles) {
      earlierBundles.push({
        bytes: await readStoredVersionBytes(
          deps.blobStore,
          request.organizationId,
          row,
        ),
        headSha: row.subject_revision,
      });
    }
    const head = earlierBundles.pop()!;
    const token = await mintInstallationToken(
      registration,
      tokenAuthorityOf(read.authority, generation, read.credentials),
      PUSH_PERMISSIONS,
      signal,
    );
    if (token.kind === "refused") {
      return failed(
        "DELIVERY_PUSH_AUTHORITY_MISSING",
        "provider_push_authority_missing",
      );
    }
    const pushed = await pushRunBranch({
      bundleBytes: head.bytes,
      headSha,
      earlierBundles,
      branch,
      ...(updates === null ? {} : { replaces: updates.headSha }),
      ...(options.advancesOwnBranch === true
        ? { advancesFrom: earlierBundles.map((bundle) => bundle.headSha) }
        : {}),
      remoteUrl: (deps.remoteUrl ?? githubRunBranchRemote)(
        read.authority.displayName,
      ),
      token: token.token,
    }, deps.git);
    if (pushed.kind === "unavailable") {
      forgetFailedToken(
        registration,
        read.authority.connectionId,
        token.token,
        new Error("run branch push unavailable"),
        signal,
      );
      return { kind: "pending", reason: pushed.reason };
    }
    if (pushed.kind === "failed") {
      forgetFailedToken(
        registration,
        read.authority.connectionId,
        token.token,
        new Error("run branch push failed"),
        signal,
      );
      return pushFailure(pushed, headSha, branch);
    }
    if (pushed.kind === "refused") {
      return failed(pushed.code, pushed.code.toLowerCase());
    }
    return {
      kind: "completed",
      output: { repositoryId, branch, headSha },
    };
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
    if (RETRYABLE.has(error.code)) {
      return { kind: "pending", reason: error.code };
    }
    return failed(error.code, refusalReason(error));
  }
}

export function createPushRunBranchStepRunner(
  deps: PushRunBranchStepDependencies,
): EngineStepRunner {
  return {
    ...createUnfinishedRunBranchFollowUp({
      store: postgresUnfinishedRunStore(deps.database),
      push: (request) => runPush(deps, request, { advancesOwnBranch: true }),
      branchName: runBranchName,
    }),
    handles: (action) => action === PUSH_RUN_BRANCH_STEP,
    pacing: (action) =>
      action === PUSH_RUN_BRANCH_STEP ? PUSH_STEP_PACING : undefined,
    run: (request) => runPush(deps, request),
  };
}
