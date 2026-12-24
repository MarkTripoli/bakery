import type { Context } from "hono";
import { StandardError } from "@bakery/contracts/http";
import { z } from "zod";
import {
  claimAttempt,
  type LeaseProof,
  leaseProof,
} from "../execution/attempt-claim.ts";
import {
  type ExecutionRouteOptions,
  type PgTransactionClient,
  readAttemptId,
  type WorkerIdentity,
  workerTransaction,
} from "../execution/shared.ts";
import {
  type ConnectedRepositoryDependencies,
  type ConnectedSource,
  BASE_BUNDLE_DEADLINE_MS,
  connectedSourceFailureRecord,
  fetchConnectedBaseBundle,
  fetchConnectedSnapshot,
  openConnectedSource,
  prepareConnectedSource,
  type PreparedConnectedSource,
  reportStageFailure,
} from "./connected-source.ts";
import { attemptProducedCandidateSql } from "../execution/kept-work.ts";
import { targetBranchOf } from "../delivery/target-branch.ts";
import { readStoredVersionBytes } from "../knowledge/reads.ts";
import {
  BASE_BUNDLE_CACHE_LIMITS,
  createBaseBundleCache,
} from "./base-bundle-cache.ts";

export const BASE_BUNDLE_MEDIA_TYPE = "application/x-git-bundle";
export const BASE_SHA_HEADER = "X-Bakery-Base-Sha";
export const MERGE_BASE_HEADER = "X-Bakery-Merge-Base";
export const MERGE_BASE_ONLY_HEADER = "X-Bakery-Merge-Base-Only";
export const TARGET_HEAD_HEADER = "X-Bakery-Target-Head";
const sharedBaseBundleCache = createBaseBundleCache(BASE_BUNDLE_CACHE_LIMITS);

const PinnedBaseSchema = z.object({
  repositoryId: z.string().uuid().describe(
    "Connected repository the job's admitted profile belongs to.",
  ),
  baseSha: z.string().regex(/^[0-9a-f]{40}$/).describe(
    "Commit the job's admitted profile pins as its base.",
  ),
}).describe(
  "The part of a job's admitted repository profile that names its pinned base.",
);

function malformed(): never {
  throw new StandardError({ code: "MALFORMED_REQUEST" });
}

function unavailable(reason: string): never {
  throw new StandardError({ code: "STATE_CONFLICT", params: { reason } });
}

export function pinnedBase(
  input: unknown,
): { repositoryId: string; baseSha: string } {
  const profile = input !== null && typeof input === "object" &&
      !Array.isArray(input)
    ? (input as Record<string, unknown>).repositoryProfile
    : undefined;
  const parsed = PinnedBaseSchema.safeParse(profile);
  if (!parsed.success) unavailable("base_not_pinned");
  return parsed.data;
}

export type BaseBundleGrant = {
  prepared: PreparedConnectedSource;
  repositoryId: string;
  pinnedSha: string;
  continued: string | null;
  requested: string | null;
  mergeBaseOnly: boolean;
  mergedTarget: string | null;
};

export type BaseBundleRead = {
  source: ConnectedSource;
  repositoryId: string;
  baseSha: string;
  mergeBase: string | null;
};

export async function authorizeBaseBundle(
  transaction: PgTransactionClient,
  identity: WorkerIdentity,
  attemptId: string,
  proof: LeaseProof,
  connected: ConnectedRepositoryDependencies,
  requested: string | null = null,
  mergeBaseOnly = false,
): Promise<BaseBundleGrant> {
  const { attempt } = await claimAttempt({
    transaction,
    identity,
    attemptId,
    proof,
    lock: "no key update",
  });
  const job = await transaction.query<{
    status: string;
    cancel_requested_at: Date | null;
    input: unknown;
    action: string;
  }>(
    `select status, cancel_requested_at, input, action from bakery.jobs
    where organization_id = $1 and id = $2`,
    [attempt.organization_id, attempt.job_id],
  );
  const row = job.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (
    row.cancel_requested_at !== null ||
    !["leased", "running"].includes(row.status)
  ) {
    throw new StandardError({ code: "CANCEL_REQUESTED" });
  }
  const pinned = pinnedBase(row.input);
  const continued = continuedHead(row);
  const servesPinned = !mergeBaseOnly &&
    (requested === null || requested === pinned.baseSha);
  const mergedTarget = !mergeBaseOnly && !servesPinned &&
      requested !== continued && row.action === "quality.check" &&
      requested !== null &&
      await isRunMergedTarget(
        transaction,
        attempt.organization_id,
        attemptId,
        requested,
      )
    ? requested
    : null;
  if (!servesPinned && continued === null && mergedTarget === null) {
    unavailable("base_not_pinned");
  }
  if (mergeBaseOnly && requested !== continued) {
    unavailable("base_not_pinned");
  }
  if (
    requested !== null && requested === continued && !mergeBaseOnly &&
    await readPublishedRunRevision(
        transaction,
        attempt.organization_id,
        attemptId,
        requested,
      ) !== null
  ) {
    unavailable("base_not_pinned");
  }
  return {
    prepared: await prepareConnectedSource(transaction, connected, {
      organizationId: attempt.organization_id,
      repositoryId: pinned.repositoryId,
    }),
    repositoryId: pinned.repositoryId,
    pinnedSha: pinned.baseSha,
    continued,
    requested,
    mergeBaseOnly,
    mergedTarget,
  };
}

async function isRunMergedTarget(
  transaction: PgTransactionClient,
  organizationId: string,
  attemptId: string,
  commit: string,
): Promise<boolean> {
  const found = await transaction.query(
    `select 1
       from bakery.job_attempts reader
       join bakery.jobs job
         on job.organization_id = reader.organization_id
        and job.id = reader.job_id
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
       join bakery.run_steps target_step
         on target_step.organization_id = step.organization_id
        and target_step.run_id = step.run_id
       join bakery.jobs target_job
         on target_job.organization_id = target_step.organization_id
        and target_job.run_step_id = target_step.id
      where reader.organization_id = $1 and reader.id = $2
        and target_job.action = 'delivery.merge_target'
        and target_step.status = 'completed'
        and target_step.output->>'targetSha' = $3
      limit 1`,
    [organizationId, attemptId, commit],
  );
  return found.rows.length > 0;
}

export async function resolveBaseBundle(
  grant: BaseBundleGrant,
  connected: ConnectedRepositoryDependencies,
  signal: AbortSignal,
): Promise<BaseBundleRead> {
  const { repositoryId, pinnedSha, continued, requested, mergeBaseOnly } =
    grant;
  const source = await openConnectedSource(grant.prepared, signal);
  const served = (baseSha: string, mergeBase: string | null) => ({
    source,
    repositoryId,
    baseSha,
    mergeBase,
  });
  if (!mergeBaseOnly && (requested === null || requested === pinnedSha)) {
    return served(pinnedSha, null);
  }
  if (grant.mergedTarget !== null) return served(grant.mergedTarget, null);
  if (continued === null) return unavailable("base_not_pinned");
  if (!mergeBaseOnly && requested === continued) {
    return served(continued, null);
  }
  const mergeBase = await mergeBaseOf(
    connected,
    source,
    { base: pinnedSha, head: continued },
    signal,
  );
  if (mergeBaseOnly) return served(continued, mergeBase);
  if (mergeBase !== null && requested === mergeBase) {
    return served(mergeBase, mergeBase);
  }
  return unavailable("base_not_pinned");
}

function continuedHead(
  job: { action: string; input: unknown },
): string | null {
  const record = job.input !== null && typeof job.input === "object" &&
      !Array.isArray(job.input)
    ? job.input as Record<string, unknown>
    : {};
  const head = job.action === "delivery.merge_target"
    ? record.headSha
    : record.continueFrom ?? record.startRevision;
  return typeof head === "string" && /^[0-9a-f]{40}$/.test(head) ? head : null;
}

async function mergeBaseOf(
  connected: ConnectedRepositoryDependencies,
  source: ConnectedSource,
  commits: { base: string; head: string },
  signal: AbortSignal,
): Promise<string | null> {
  if (connected.readMergeBase === undefined) return null;
  return await connected.readMergeBase(
    { token: source.token, owner: source.row.owner, name: source.row.name },
    commits,
    signal,
  ).catch(() => null);
}

export type PublishedRunRevision = {
  content: Buffer | null;
  blob_id: string | null;
  sha256: string;
  size_bytes: number;
  subject_revision: string;
};

function refusedAsUnpinned(error: unknown): boolean {
  return error instanceof StandardError &&
    error.code === "STATE_CONFLICT" &&
    (error.params as { reason?: unknown } | undefined)?.reason ===
      "base_not_pinned";
}

export async function readPublishedRunRevision(
  transaction: PgTransactionClient,
  organizationId: string,
  attemptId: string,
  revision: string,
): Promise<PublishedRunRevision | null> {
  const result = await transaction.query<PublishedRunRevision>(
    `select version.content, version.blob_id, version.sha256,
            version.size_bytes, version.subject_revision
       from bakery.artifact_versions version
       join bakery.job_attempts producer
         on producer.organization_id = version.organization_id
        and producer.id = version.attempt_id
       join bakery.run_steps step
         on step.organization_id = version.organization_id
        and step.run_id = version.run_id
       join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
       join bakery.job_attempts reader
         on reader.organization_id = job.organization_id
        and reader.job_id = job.id
      where reader.organization_id = $1 and reader.id = $2
        and version.subject_revision = $3 and version.media_type = $4
        and version.publication_status = 'current'
        and version.purged_at is null and ${
      attemptProducedCandidateSql("producer")
    }
      order by version.created_at desc, version.id desc
      limit 1`,
    [organizationId, attemptId, revision, BASE_BUNDLE_MEDIA_TYPE],
  );
  return result.rows[0] ?? null;
}

export async function publishedBundleResponse(
  store: ExecutionRouteOptions["storageBlobStore"],
  organizationId: string,
  published: PublishedRunRevision,
  baseSha: string,
): Promise<Response> {
  const bytes = await readStoredVersionBytes(store, organizationId, published)
    .catch(() => unavailable("base_not_pinned"));
  return new Response(bytes.slice(), {
    status: 200,
    headers: {
      "Content-Type": BASE_BUNDLE_MEDIA_TYPE,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      [BASE_SHA_HEADER]: baseSha,
    },
  });
}

function fallsBackToPublished(
  error: unknown,
  requested: string | null,
  mergeBaseOnly: boolean,
): requested is string {
  return refusedAsUnpinned(error) && requested !== null && !mergeBaseOnly;
}

async function publishedFallback(
  error: unknown,
  transaction: PgTransactionClient,
  organizationId: string,
  attemptId: string,
  requested: string | null,
  mergeBaseOnly: boolean,
): Promise<{ published: PublishedRunRevision; baseSha: string }> {
  if (!fallsBackToPublished(error, requested, mergeBaseOnly)) throw error;
  const published = await readPublishedRunRevision(
    transaction,
    organizationId,
    attemptId,
    requested,
  );
  if (published === null) throw error;
  return { published, baseSha: requested };
}

export type WorkerTransact = <T>(
  work: (
    transaction: PgTransactionClient,
    identity: WorkerIdentity,
  ) => Promise<T>,
) => Promise<T>;

export type BaseBundleRequest = {
  attemptId: string;
  proof: LeaseProof;
  requested: string | null;
  mergeBaseOnly: boolean;
  signal: AbortSignal;
};

export async function readBaseBundle(
  transact: WorkerTransact,
  connected: ConnectedRepositoryDependencies,
  request: BaseBundleRequest,
) {
  const { attemptId, proof, requested, mergeBaseOnly, signal } = request;
  const granted = await transact(async (transaction, identity) => ({
    organizationId: identity.host.organization_id,
    grant: await authorizeBaseBundle(
      transaction,
      identity,
      attemptId,
      proof,
      connected,
      requested,
      mergeBaseOnly,
    ).catch((error: unknown) =>
      publishedFallback(
        error,
        transaction,
        identity.host.organization_id,
        attemptId,
        requested,
        mergeBaseOnly,
      )
    ),
  }));
  if ("published" in granted.grant) {
    return { ...granted.grant, organizationId: granted.organizationId };
  }
  return await resolveBaseBundle(granted.grant, connected, signal).then(
    (resolved) => ({ ...resolved, organizationId: granted.organizationId }),
    (error: unknown) => {
      if (!fallsBackToPublished(error, requested, mergeBaseOnly)) throw error;
      return transact(async (transaction, identity) => {
        await claimAttempt({
          transaction,
          identity,
          attemptId,
          proof,
          lock: "no key update",
        });
        return {
          ...await publishedFallback(
            error,
            transaction,
            identity.host.organization_id,
            attemptId,
            requested,
            mergeBaseOnly,
          ),
          organizationId: identity.host.organization_id,
        };
      });
    },
  );
}

export async function readTargetHead(
  transact: WorkerTransact,
  connected: ConnectedRepositoryDependencies,
  request: { attemptId: string; proof: LeaseProof; signal: AbortSignal },
) {
  const { attemptId, proof, signal } = request;
  const granted = await transact(async (transaction, identity) => {
    const { attempt } = await claimAttempt({
      transaction,
      identity,
      attemptId,
      proof,
      lock: "no key update",
    });
    const job = (await transaction.query<{
      status: string;
      cancel_requested_at: Date | null;
      input: unknown;
      taskId: string;
    }>(
      `select job.status, job.cancel_requested_at, job.input,
              run.task_id as "taskId"
         from bakery.jobs job
         join bakery.run_steps step
           on step.organization_id = job.organization_id
          and step.id = job.run_step_id
         join bakery.workflow_runs run
           on run.organization_id = step.organization_id
          and run.id = step.run_id
        where job.organization_id = $1 and job.id = $2
          and job.action = 'delivery.merge_target'`,
      [attempt.organization_id, attempt.job_id],
    )).rows[0];
    if (!job) unavailable("base_not_pinned");
    if (
      job.cancel_requested_at !== null ||
      !["leased", "running"].includes(job.status)
    ) {
      throw new StandardError({ code: "CANCEL_REQUESTED" });
    }
    const scope = {
      organizationId: attempt.organization_id,
      repositoryId: pinnedBase(job.input).repositoryId,
    };
    return {
      scope,
      branch: await targetBranchOf(
        transaction,
        scope.organizationId,
        job.taskId,
        scope.repositoryId,
      ),
      prepared: await prepareConnectedSource(transaction, connected, scope),
    };
  });
  const source = await openConnectedSource(granted.prepared, signal);
  const snapshot = await fetchConnectedSnapshot(
    source,
    connected,
    { ...granted.scope, applicationId: granted.scope.repositoryId },
    signal,
    granted.branch,
  );
  await snapshot.cleanup();
  return {
    ...granted.scope,
    source,
    baseSha: snapshot.snapshotSha,
    mergeBase: null,
  };
}

export async function repositoryBaseBundleRoute(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const attemptId = readAttemptId(context);
  if (new URL(context.req.url).search !== "") malformed();
  const proof = leaseProof(context.req.raw.headers);
  const mergeBaseOnly =
    context.req.raw.headers.get(MERGE_BASE_ONLY_HEADER) === "true";
  const connected = options.connectedRepositories;
  if (connected === undefined) {
    reportStageFailure(
      connectedSourceFailureRecord("configuration", null, new Uint8Array()),
    );
    unavailable("source_unreadable");
  }
  const signal = AbortSignal.timeout(BASE_BUNDLE_DEADLINE_MS);
  const requested = context.req.raw.headers.get(BASE_SHA_HEADER);
  const transact: WorkerTransact = (work) =>
    workerTransaction(options.database, context.req.raw.headers, work);
  const read = context.req.raw.headers.get(TARGET_HEAD_HEADER) === "true"
    ? await readTargetHead(transact, connected, { attemptId, proof, signal })
    : await readBaseBundle(transact, connected, {
      attemptId,
      proof,
      requested,
      mergeBaseOnly,
      signal,
    });
  if ("published" in read) {
    return await publishedBundleResponse(
      options.storageBlobStore,
      read.organizationId,
      read.published,
      read.baseSha,
    );
  }
  if (mergeBaseOnly) {
    return new Response(null, {
      status: 204,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        [BASE_SHA_HEADER]: read.baseSha,
        ...(read.mergeBase === null
          ? {}
          : { [MERGE_BASE_HEADER]: read.mergeBase }),
      },
    });
  }
  const bundle = await sharedBaseBundleCache.read(
    {
      organizationId: read.organizationId,
      repositoryId: read.repositoryId,
      baseSha: read.baseSha,
    },
    (shared) =>
      fetchConnectedBaseBundle(read.source, connected, read.baseSha, shared),
    signal,
  );
  return new Response(bundle, {
    status: 200,
    headers: {
      "Content-Type": BASE_BUNDLE_MEDIA_TYPE,
      "Content-Length": String(bundle.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      [BASE_SHA_HEADER]: read.baseSha,
    },
  });
}
