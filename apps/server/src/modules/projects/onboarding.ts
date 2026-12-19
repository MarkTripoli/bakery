import type { ActionContext } from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { z } from "zod";
import {
  RepositoryInspectionJobInputSchema,
  RepositoryProfileObservationPayloadSchema,
  RepositoryVersionedProfileConfigSchema,
} from "@bakery/contracts/repository-inspection";
import {
  appendAudit,
  appendDomainEvent,
} from "@bakery/persistence/event-audit";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import {
  createTrustedRepositoryResolver,
  hasOperatorRepositoryEntry,
} from "../knowledge/trusted-repositories.ts";
import {
  deriveRepositoryInspectionConfig,
  inspectTrustedRepositorySource,
  RepositoryInspectionError,
  repositoryInspectionSourceMetadata,
} from "./repository-inspect.ts";
import {
  type ConnectedRepositoryDependencies,
  fetchConnectedSnapshot,
  openConnectedSource,
  prepareConnectedSource,
  type PreparedConnectedSource,
} from "./connected-source.ts";
import { fetchedByNetworkStage, type NetworkStage } from "./network-stage.ts";
import {
  encodedByteLength,
  inspectionInputWithinBudget,
} from "./inspection-budget.ts";
import { profileDigest } from "./postgres.ts";
import {
  type PgTransactionClient,
  WORKER_OFFLINE_AFTER_SECONDS,
} from "@bakery/persistence";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  detectCheckHostDefaults,
  type PackageFile,
  sourcePackageFiles,
} from "./check-host-rules.ts";
import { recordCheckHostDefaults } from "./check-hosts.ts";
import { detectPreviewCommandDefault } from "./preview-command-rules.ts";
import { recordPreviewCommandDefault } from "./preview-command.ts";
import {
  BAKERY_PRINCIPAL_ID,
  ensureBakeryPrincipal,
} from "../catalog/bakery-principal.ts";

type LockedRepository = {
  id: string;
  application_id: string;
  default_branch: string;
  active_profile_id: string | null;
  archived_at: Date | null;
  version: number;
};

// Shared application lock must precede the repository update lock, as in
// manual profile creation and run admission.
export async function lockInspectionRepository(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<LockedRepository> {
  const application = await transaction.query<{
    id: string;
    archived_at: Date | null;
  }>(
    `select a.id, a.archived_at
       from bakery.applications a
       join bakery.repositories r
         on r.organization_id = a.organization_id and r.application_id = a.id
      where r.organization_id = $1 and r.id = $2
      for share of a`,
    [organizationId, repositoryId],
  );
  const app = application.rows[0];
  if (!app) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const result = await transaction.query<LockedRepository>(
    `select id, application_id, default_branch, active_profile_id, archived_at, version
       from bakery.repositories
      where organization_id = $1 and application_id = $2 and id = $3
      for update`,
    [organizationId, app.id, repositoryId],
  );
  const repository = result.rows[0];
  if (!repository) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (app.archived_at !== null || repository.archived_at !== null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_unavailable" },
    });
  }
  return repository;
}

function pathId(context: ActionContext): string {
  const id = context.params.id;
  if (!id) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return id;
}
async function requireInspectionMachine(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<void> {
  const machines = (await transaction.query<{
    linked: number;
    ready: number;
  }>(
    `select count(*)::int as linked,
            count(*) filter (
              where status = 'online' and desired_mode = 'accepting'
                and capabilities ? 'git'
                and last_heartbeat_at >=
                  clock_timestamp() - ($2::integer * interval '1 second')
            )::int as ready
       from bakery.worker_hosts
      where organization_id = $1 and archived_at is null
        and status <> 'revoked'`,
    [organizationId, WORKER_OFFLINE_AFTER_SECONDS],
  )).rows[0];
  if (!machines || machines.linked === 0) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "no_machine_linked" },
    });
  }
  if (machines.ready === 0) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "no_machine_ready" },
    });
  }
}

function inspectionRefusal(error: RepositoryInspectionError): never {
  if (error.code === "deadline") {
    throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
  }
  if (error.code === "source_limit") {
    throw new StandardError({
      code: "UNPROCESSABLE",
      params: { reason: "source_limit" },
    });
  }
  throw new StandardError({
    code: "STATE_CONFLICT",
    params: { reason: "source_unreadable" },
  });
}

function deriveObservedConfig(
  ...args: Parameters<typeof deriveRepositoryInspectionConfig>
): ReturnType<typeof deriveRepositoryInspectionConfig> {
  try {
    return deriveRepositoryInspectionConfig(...args);
  } catch (error) {
    if (error instanceof RepositoryInspectionError) inspectionRefusal(error);
    throw error;
  }
}

function logRefusal(context: ActionContext, error: unknown): void {
  console.warn(JSON.stringify({
    component: "projects",
    event: "repository_check_refused",
    code: error instanceof StandardError ? error.code : null,
    reason: error instanceof StandardError
      ? error.params?.reason ?? null
      : null,
    errorClass: error instanceof Error ? error.name : typeof error,
    repositoryId: context.params.id ?? null,
    requestId: context.requestId,
    traceId: context.traceId,
  }));
}

type OnboardingStartInput = z.output<
  typeof contractSchemas.RepositoryOnboardingStart
>;

type InspectedPlan = { planned: PlannedInspection; inspected: InspectedSource };

async function loggingRefusal<T>(
  context: ActionContext,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    logRefusal(context, error);
    throw error;
  }
}

function actionOnboardingRequest(
  context: ActionContext,
  requestedBranch: string | undefined,
): OnboardingRequest {
  const { organizationId, principalId } = requireWorkTransaction(context);
  return {
    organizationId,
    repositoryId: pathId(context),
    principalId,
    requestedBranch,
    signal: context.signal,
    requestId: context.requestId,
    traceId: context.traceId,
  };
}

export function createOnboardRepositoryStage(
  dependencies: ConnectedRepositoryDependencies,
): NetworkStage<PlannedInspection, InspectedPlan> {
  return {
    prepare: (context, input) =>
      loggingRefusal(context, () =>
        planInspection(
          requireWorkTransaction(context).transaction,
          dependencies,
          actionOnboardingRequest(
            context,
            (input as OnboardingStartInput).branch,
          ),
        )),
    fetch: (planned, context) =>
      loggingRefusal(context, async () => ({
        planned,
        inspected: await inspectPlannedSource(
          dependencies,
          planned,
          context.signal,
        ),
      })),
  };
}

export function createOnboardRepository() {
  return (context: ActionContext, input: OnboardingStartInput) =>
    loggingRefusal(context, () => onboardRepository(context, input.branch));
}

const START_BRANCH_NAME = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._\/-]+$/;

function startBranchRefusal(reason: string): never {
  throw new StandardError({ code: "STATE_CONFLICT", params: { reason } });
}

export type OnboardingTransact = <T>(
  work: (transaction: PgTransactionClient) => Promise<T>,
) => Promise<T>;

type OnboardingRequest = {
  organizationId: string;
  repositoryId: string;
  principalId: string;
  requestedBranch: string | undefined;
  signal: AbortSignal;
  requestId: string;
  traceId: string;
};

type OnboardingPlan = {
  repository: LockedRepository;
  baseline: { id: string; revision: number; digest: string };
  config: z.output<typeof RepositoryVersionedProfileConfigSchema>;
  branch: string | undefined;
  operatorMapped: boolean;
  scope: {
    organizationId: string;
    applicationId: string;
    repositoryId: string;
  };
  trustedScope: {
    organizationId: string;
    applicationId: string;
    repositoryUuid: string;
  };
};

type PlannedInspection = {
  plan: OnboardingPlan;
  source: PreparedConnectedSource | null;
};

type InspectedSource = {
  envelope: Awaited<ReturnType<typeof inspectTrustedRepositorySource>>;
  registryFiles: PackageFile[];
};

export type OnboardingStages<Plan, Inspected, Recorded> = {
  plan(transaction: PgTransactionClient): Promise<Plan>;
  inspect(plan: Plan): Promise<Inspected>;
  record(
    transaction: PgTransactionClient,
    plan: Plan,
    inspected: Inspected,
  ): Promise<Recorded>;
};

export async function runOnboardingStages<Plan, Inspected, Recorded>(
  transact: OnboardingTransact,
  stages: OnboardingStages<Plan, Inspected, Recorded>,
): Promise<Recorded> {
  const plan = await transact((transaction) => stages.plan(transaction));
  const inspected = await stages.inspect(plan);
  return await transact((transaction) =>
    stages.record(transaction, plan, inspected)
  );
}

async function refuseInspectionInFlight(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<void> {
  const inflight = await transaction.query<{ id: string }>(
    `select o.id from bakery.repository_onboardings o
       join bakery.jobs j on j.organization_id = o.organization_id and j.id = o.job_id
      where o.organization_id = $1 and o.repository_id = $2
        and j.status not in ('completed', 'failed', 'canceled') limit 1`,
    [organizationId, repositoryId],
  );
  if (inflight.rows.length !== 0) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: {
        reason: "inspection_in_flight",
        existingResourceId: inflight.rows[0].id,
      },
    });
  }
}

export async function claimInspectionSlot(
  transaction: PgTransactionClient,
  organizationId: string,
  planned: Pick<LockedRepository, "id" | "version" | "active_profile_id">,
): Promise<{ repository: LockedRepository; nextRevision: number }> {
  const repository = await lockInspectionRepository(
    transaction,
    organizationId,
    planned.id,
  );
  if (
    repository.version !== planned.version ||
    repository.active_profile_id !== planned.active_profile_id
  ) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "baseline_stale" },
    });
  }
  await refuseInspectionInFlight(transaction, organizationId, planned.id);
  const maximum = await transaction.query<{ max: number }>(
    `select coalesce(max(revision), 0) as max from bakery.repository_profiles
      where organization_id = $1 and repository_id = $2`,
    [organizationId, planned.id],
  );
  return {
    repository,
    nextRevision: (maximum.rows[0]?.max ?? 0) + 1,
  };
}

async function planOnboarding(
  transaction: PgTransactionClient,
  request: OnboardingRequest,
): Promise<OnboardingPlan> {
  const { organizationId, repositoryId, requestedBranch } = request;
  const repository = await lockInspectionRepository(
    transaction,
    organizationId,
    repositoryId,
  );
  if (
    requestedBranch !== undefined &&
    (!START_BRANCH_NAME.test(requestedBranch) ||
      requestedBranch.endsWith("/") || requestedBranch.endsWith(".lock"))
  ) startBranchRefusal("branch_name_invalid");
  const branch = requestedBranch === repository.default_branch
    ? undefined
    : requestedBranch;
  await refuseInspectionInFlight(transaction, organizationId, repositoryId);
  if (repository.active_profile_id === null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "baseline_required" },
    });
  }
  const baselineResult = await transaction.query<{
    id: string;
    revision: number;
    digest: string;
    config: unknown;
  }>(
    `select id, revision, digest, config from bakery.repository_profiles
      where organization_id = $1 and application_id = $2 and repository_id = $3 and id = $4`,
    [
      organizationId,
      repository.application_id,
      repositoryId,
      repository.active_profile_id,
    ],
  );
  const baseline = baselineResult.rows[0];
  const config = RepositoryVersionedProfileConfigSchema.safeParse(
    baseline?.config,
  );
  if (
    !baseline || !config.success ||
    await profileDigest(config.data) !== baseline.digest ||
    config.data.branches.base !== repository.default_branch
  ) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "baseline_stale" },
    });
  }
  const trustedScope = {
    organizationId,
    applicationId: repository.application_id,
    repositoryUuid: repositoryId,
  };
  await requireInspectionMachine(transaction, organizationId);
  const operatorMapped = hasOperatorRepositoryEntry(trustedScope);
  if (branch !== undefined && operatorMapped) {
    startBranchRefusal("branch_source_not_connected");
  }
  return {
    repository,
    baseline: {
      id: baseline.id,
      revision: baseline.revision,
      digest: baseline.digest,
    },
    config: config.data,
    branch,
    operatorMapped,
    scope: {
      organizationId,
      applicationId: repository.application_id,
      repositoryId,
    },
    trustedScope,
  };
}

async function planInspection(
  transaction: PgTransactionClient,
  dependencies: ConnectedRepositoryDependencies,
  request: OnboardingRequest,
): Promise<PlannedInspection> {
  const plan = await planOnboarding(transaction, request);
  return {
    plan,
    source: plan.operatorMapped
      ? null
      : await prepareConnectedSource(transaction, dependencies, plan.scope),
  };
}

async function inspectPlannedSource(
  dependencies: ConnectedRepositoryDependencies,
  { plan, source }: PlannedInspection,
  signal: AbortSignal,
): Promise<InspectedSource> {
  const registryFiles: PackageFile[] = [];
  const envelope = source === null
    ? await inspectTrustedRepositorySource(
      plan.scope,
      await createTrustedRepositoryResolver().resolve(plan.trustedScope),
      signal,
      "full",
      registryFiles,
    )
    : await inspectConnectedRepository(
      source,
      dependencies,
      plan.scope,
      signal,
      plan.branch,
      registryFiles,
    );
  return { envelope, registryFiles };
}

async function recordOnboarding(
  transaction: PgTransactionClient,
  plan: OnboardingPlan,
  inspected: InspectedSource,
  request: OnboardingRequest,
): Promise<string> {
  const { organizationId, repositoryId, principalId } = request;
  const { branch, baseline, scope } = plan;
  const { repository, nextRevision } = await claimInspectionSlot(
    transaction,
    organizationId,
    plan.repository,
  );
  const { envelope, registryFiles } = inspected;
  if (branch === undefined) {
    const packageFiles = sourcePackageFiles({
      entries: envelope.entries,
      skipped: envelope.source.skipped.entries,
    }, registryFiles);
    await recordCheckHostDefaults(
      transaction,
      organizationId,
      repositoryId,
      detectCheckHostDefaults(packageFiles),
    );
    await recordPreviewCommandDefault(
      transaction,
      organizationId,
      repositoryId,
      detectPreviewCommandDefault(packageFiles),
    );
  }
  const observedConfig = deriveObservedConfig(
    branch === undefined
      ? plan.config
      : { ...plan.config, branches: { ...plan.config.branches, base: branch } },
    envelope,
  );
  const id = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  const input = RepositoryInspectionJobInputSchema.parse({
    inspectionId: id,
    jobId,
    ...scope,
    baseline: {
      profileId: baseline.id,
      revision: baseline.revision,
      digest: baseline.digest,
      repositoryVersion: repository.version,
      defaultBranch: repository.default_branch,
    },
    ...(branch === undefined ? {} : { branch }),
    profile: {
      id: crypto.randomUUID(),
      revision: nextRevision,
      digest: await profileDigest(observedConfig),
      config: observedConfig,
    },
    source: await repositoryInspectionSourceMetadata(envelope),
  });
  const encodedInput = canonicalJson(input);
  // Leave room in the 64 KiB report for the repeated receipt, bounded host
  // inventory and one worst-case result per server check. Never enqueue an
  // input that the real producer cannot report within the independent cap.
  if (
    !inspectionInputWithinBudget(
      encodedByteLength(encodedInput),
      observedConfig.checkPolicy.checks.length,
    )
  ) {
    throw new StandardError({
      code: "UNPROCESSABLE",
      params: { reason: "inspection_report_limit" },
    });
  }
  await transaction.query(
    `insert into bakery.jobs (
       id, organization_id, action, input, requirements, status, max_attempts,
       application_id, repository_id, repository_profile_id,
       repository_profile_revision, repository_profile_digest
     ) values ($1, $2, 'repository.inspect', $3::jsonb, '{"capabilities":["git"]}'::jsonb,
               'queued', 1, $4, $5, $6, $7, $8)`,
    [
      jobId,
      organizationId,
      encodedInput,
      repository.application_id,
      repositoryId,
      baseline.id,
      baseline.revision,
      baseline.digest,
    ],
  );
  await transaction.query(
    `insert into bakery.repository_onboardings (
       id, organization_id, application_id, repository_id, job_id, requested_by,
       input, input_digest, source_envelope
     ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
    [
      id,
      organizationId,
      repository.application_id,
      repositoryId,
      jobId,
      principalId,
      encodedInput,
      await sha256Hex(encodedInput),
      canonicalJson(envelope),
    ],
  );
  await appendDomainEvent(transaction, {
    organizationId,
    applicationId: repository.application_id,
    repositoryId,
    eventType: "repository.onboarding_requested",
    aggregateId: id,
    aggregateVersion: 1,
    payload: { resourceId: id, resourceVersion: 1 },
    traceId: request.traceId,
  });
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "repositories.onboard",
    resourceType: "repository_onboarding",
    resourceId: id,
    requestId: request.requestId,
    traceId: request.traceId,
    details: { repositoryId, jobId },
  });
  return id;
}

export async function startDefaultBranchCheck(
  transact: OnboardingTransact,
  dependencies: ConnectedRepositoryDependencies,
  target: {
    organizationId: string;
    repositoryId: string;
    signal: AbortSignal;
  },
): Promise<string> {
  const trace = crypto.randomUUID();
  const request: OnboardingRequest = {
    ...target,
    principalId: BAKERY_PRINCIPAL_ID,
    requestedBranch: undefined,
    requestId: trace,
    traceId: trace,
  };
  return await runOnboardingStages(transact, {
    plan: async (transaction) => {
      await ensureBakeryPrincipal(transaction);
      return await planInspection(transaction, dependencies, request);
    },
    inspect: (planned) =>
      inspectPlannedSource(dependencies, planned, request.signal),
    record: (transaction, planned, inspected) =>
      recordOnboarding(transaction, planned.plan, inspected, request),
  });
}

async function onboardRepository(
  context: ActionContext,
  requestedBranch: string | undefined,
) {
  const { transaction } = requireWorkTransaction(context);
  const { planned, inspected } = fetchedByNetworkStage<InspectedPlan>(context);
  const id = await recordOnboarding(
    transaction,
    planned.plan,
    inspected,
    actionOnboardingRequest(context, requestedBranch),
  );
  return await getRepositoryOnboarding({
    ...context,
    params: { ...context.params, id },
  });
}

async function inspectConnectedRepository(
  prepared: PreparedConnectedSource,
  dependencies: ConnectedRepositoryDependencies,
  scope: {
    organizationId: string;
    applicationId: string;
    repositoryId: string;
  },
  signal: AbortSignal,
  branch: string | undefined,
  registryFiles: PackageFile[],
) {
  const source = await openConnectedSource(prepared, signal);
  const snapshot = await fetchConnectedSnapshot(
    source,
    dependencies,
    scope,
    signal,
    branch,
  );
  try {
    return await inspectTrustedRepositorySource(
      scope,
      snapshot,
      signal,
      "snapshot",
      registryFiles,
    );
  } catch (error) {
    if (error instanceof RepositoryInspectionError) inspectionRefusal(error);
    throw error;
  } finally {
    await snapshot.cleanup();
  }
}

export async function getRepositoryOnboarding(context: ActionContext) {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const result = await transaction.query<{
    id: string;
    repository_id: string;
    job_id: string;
    status: string;
    published_profile_id: string | null;
    observation_id: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `select o.id, o.repository_id, o.job_id, j.status,
            o.published_profile_id, o.observation_id, o.created_at,
            greatest(o.updated_at, j.updated_at) as updated_at
       from bakery.repository_onboardings o
       join bakery.jobs j on j.organization_id = o.organization_id and j.id = o.job_id
      where o.organization_id = $1 and o.id = $2`,
    [organizationId, pathId(context)],
  );
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (
    ![
      "queued",
      "leased",
      "running",
      "awaiting_reconciliation",
      "canceling",
      "completed",
      "failed",
      "canceled",
    ].includes(row.status) ||
    (row.published_profile_id === null) !== (row.observation_id === null) ||
    (row.status === "completed") !== (row.published_profile_id !== null)
  ) {
    throw new StandardError({ code: "STATE_CONFLICT" });
  }
  return contractSchemas.RepositoryOnboarding.parse({
    id: row.id,
    repositoryId: row.repository_id,
    jobId: row.job_id,
    status: row.status === "queued"
      ? "queued"
      : ["completed", "failed", "canceled"].includes(row.status)
      ? row.status
      : "running",
    profileId: row.published_profile_id,
    observationId: row.observation_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

export async function getRepositoryObservation(context: ActionContext) {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const result = await transaction.query<{
    id: string;
    application_id: string;
    repository_id: string;
    profile_id: string;
    profile_revision: number;
    profile_digest: string;
    observation_digest: string;
    base_sha: string;
    payload: unknown;
  }>(
    `select id, application_id, repository_id, profile_id, profile_revision, profile_digest,
            observation_digest, base_sha, payload
       from bakery.repository_profile_observations
      where organization_id = $1 and id = $2`,
    [organizationId, pathId(context)],
  );
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const parsed = RepositoryProfileObservationPayloadSchema.safeParse(
    row.payload,
  );
  if (
    !parsed.success || parsed.data.organizationId !== organizationId ||
    parsed.data.applicationId !== row.application_id ||
    parsed.data.repositoryId !== row.repository_id ||
    parsed.data.profileId !== row.profile_id ||
    parsed.data.profileRevision !== row.profile_revision ||
    parsed.data.profileDigest !== row.profile_digest ||
    parsed.data.source.baseSha !== row.base_sha ||
    await sha256Hex(canonicalJson(parsed.data)) !== row.observation_digest
  ) {
    throw new StandardError({ code: "STATE_CONFLICT" });
  }
  return contractSchemas.RepositoryProfileObservation.parse({
    id: row.id,
    repositoryId: row.repository_id,
    profileId: row.profile_id,
    profileRevision: row.profile_revision,
    profileDigest: row.profile_digest,
    observationDigest: row.observation_digest,
    baseSha: row.base_sha,
    payload: parsed.data,
  });
}
