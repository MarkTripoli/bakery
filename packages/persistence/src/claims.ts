import {
  hostAllowedCapabilities,
  isHarnessCapability,
  WORKFLOW_ACTION_METADATA,
} from "@bakery/contracts/workflow-action-registry";
import type { PgTransactionClient } from "./postgres.ts";
import { StandardError } from "@bakery/contracts/http";
import {
  jobAssignmentPayloadSchema,
  unfundedJobAssignmentPayloadSchema,
} from "@bakery/contracts/contracts";
import { spendLimitsEnforced } from "./spend-limits.ts";
import { admitRepositoryExecutionJob } from "./repository-admission.ts";
import { hostMeetsJobRequirements } from "./job-platform.ts";
import {
  admitCoordinatorTurnJob,
  hasHeldCoordinatorTurnReservation,
} from "./coordinator-jobs.ts";
import { COORDINATOR_TURN_ACTION } from "@bakery/contracts/coordinator-turn";
import { hostSatisfiedCapabilities } from "@bakery/contracts/workflow-action-registry";
import {
  connectivityState,
  type DispatchGate,
  dispatchGate,
  harnessBlocked,
  loadHostAgentStates,
  machineHeardSql,
  openMutatingMaintenance,
} from "./machine-readiness.ts";
import { appendAudit, appendDomainEvent } from "./event-audit.ts";
import {
  jobToolShortfalls,
  loadReportedToolVersions,
} from "./tool-versions.ts";
import { executionActionCapabilities } from "./action-admission.ts";
import { PREVIEW_RUN_ACTION } from "./preview-starts.ts";
import {
  otherLiveFolderWriterSql,
  takeFilesFolder,
  writtenFolderSql,
} from "./files-workspace-holds.ts";
import { hasHeldJobBudgetReservation } from "./budget-admission.ts";
import {
  markJobAssignmentPayloadInvalid,
  markJobAttemptBudgetExhausted,
  PLACEMENT_FAULT_CODES,
  rebindLiveClaimAttempt,
  reclaimExpiredAttempts,
} from "./attempts.ts";
import {
  type RequestMetadata,
  sessionGeneration,
  type WorkerIdentity,
} from "./types.ts";

import {
  DEFAULT_LEASE_SECONDS,
  IDEMPOTENCY_REPLAY_TTL_SECONDS,
  RECLAIM_CLAIM_BATCH_SIZE,
} from "./constants.ts";
import {
  prepareIdentityOperation as prepareIdentityOperationInternal,
  type PrepareIdentityOperationInput,
  rebindPreparedIdentityOperation as rebindPreparedIdentityOperationInternal,
} from "./secret-identity.ts";
import type { SealedCredentialOperation } from "@bakery/contracts/secret-identity";
import {
  coveringModelKey,
  hostHoldsModelKey,
  permittedAccountPlacement,
  readJobKeyScope,
} from "./model-key-coverage.ts";

/**
 * The agent session a claim hands an attempt of a job (the `agentSessionId`
 * of its assignment), as a scalar subquery over the job row aliased
 * `jobAlias`. Run admission creates exactly one session per step (the insert
 * is guarded by "not exists" under a per-step advisory lock), and the
 * application role cannot change a session afterwards, so the step's first
 * session is the one every attempt of the step was told to run under and the
 * one its worker results must name. A later session on the same step (a
 * coordinator or continuation session) is never the attempt's. Callers that
 * record which session an attempt acted in use this so they agree with the
 * claim.
 */
export function assignedAgentSessionSql(jobAlias: string): string {
  return `(select assigned_session.id
     from bakery.agent_sessions assigned_session
    where assigned_session.organization_id = ${jobAlias}.organization_id
      and assigned_session.run_step_id = ${jobAlias}.run_step_id
    order by assigned_session.created_at asc, assigned_session.id asc
    limit 1)`;
}

export function claimableRunStepSql(jobAlias: string): string {
  return `exists (
    select 1
      from bakery.run_steps candidate_step
      join bakery.workflow_runs candidate_run
        on candidate_run.organization_id = candidate_step.organization_id
       and candidate_run.id = candidate_step.run_id
      join bakery.tasks candidate_task
        on candidate_task.organization_id = candidate_run.organization_id
       and candidate_task.id = candidate_run.task_id
     where candidate_step.organization_id = ${jobAlias}.organization_id
       and candidate_step.id = ${jobAlias}.run_step_id
       and candidate_run.status not in
         ('completed', 'failed', 'canceled', 'blocked', 'needs_human', 'paused')
       and candidate_step.status not in
         ('completed', 'failed', 'canceled', 'blocked', 'needs_human')
       and candidate_task.status not in ('completed', 'failed', 'canceled')
       and candidate_task.current_run_id = candidate_run.id
  )`;
}
export const RUN_HOLDER_WAIT_SECONDS = 600;

export const COMMIT_BOUND_HOLDER_WAIT_SECONDS = 6 * 60 * 60;
export const COMMIT_BOUND_ACTION = "quality.check";

export const COMMIT_WRITING_ACTIONS: readonly string[] = Object.freeze(
  [
    ...Object.entries(WORKFLOW_ACTION_METADATA)
      .filter(([, metadata]) => metadata.effectPolicy === "workspace_revision")
      .map(([action]) => action),
    "agent.freeform",
  ].sort(),
);

export function providerQuotaBlockedSql(jobAlias: string): string {
  return `exists (
           select 1
             from bakery.provider_routes quota_route
             join bakery.model_provider_accounts quota_account
               on quota_account.organization_id = quota_route.organization_id
              and quota_account.id = quota_route.provider_account_id
            where quota_route.organization_id = ${jobAlias}.organization_id
              and quota_route.quota_blocked_until > clock_timestamp()
              and jsonb_typeof(${jobAlias}.agent_config) = 'object'
              and jsonb_typeof(${jobAlias}.billing) = 'object'
              and quota_route.harness = ${jobAlias}.agent_config->>'harness'
              and quota_account.billing_identity = ${jobAlias}.billing->>'billingAccountId'
         )`;
}

export function placementFaultedOnHostSql(
  jobAlias: string,
  hostExpression: string,
  placementFaultCodesParam: string,
): string {
  return `exists (
    select 1
      from bakery.job_attempts faulted_attempt
     where faulted_attempt.organization_id = ${jobAlias}.organization_id
       and faulted_attempt.job_id = ${jobAlias}.id
       and faulted_attempt.worker_host_id = ${hostExpression}
       and faulted_attempt.status = 'failed'
       and faulted_attempt.result->'fault'->>'code' = any(${placementFaultCodesParam})
       and faulted_attempt.ended_at >
         clock_timestamp() - make_interval(secs => ${RUN_HOLDER_WAIT_SECONDS})
  )`;
}

export function runHolderHostSql(
  jobAlias: string,
  hostParam: string,
  commitWritingActionsParam: string,
  placementFaultCodesParam: string,
): string {
  return `(
    select holder_host.id
      from bakery.worker_hosts holder_host
     where holder_host.organization_id = ${jobAlias}.organization_id
       and holder_host.id = (
         select holder_attempt.worker_host_id
           from bakery.run_steps held_step
           join bakery.run_steps earlier_step
             on earlier_step.organization_id = held_step.organization_id
            and earlier_step.run_id = held_step.run_id
           join bakery.jobs earlier_job
             on earlier_job.organization_id = earlier_step.organization_id
            and earlier_job.run_step_id = earlier_step.id
           join bakery.job_attempts holder_attempt
             on holder_attempt.organization_id = earlier_job.organization_id
            and holder_attempt.job_id = earlier_job.id
          where held_step.organization_id = ${jobAlias}.organization_id
            and held_step.id = ${jobAlias}.run_step_id
            and earlier_job.id <> ${jobAlias}.id
            and earlier_job.repository_id is not null
            and earlier_job.action = any(${commitWritingActionsParam})
            and holder_attempt.status = 'completed'
          order by holder_attempt.ended_at desc nulls last,
                   holder_attempt.created_at desc,
                   holder_attempt.id desc
          limit 1
       )
       and ${jobAlias}.repository_id is not null
       and ${jobAlias}.requirements->>'workerHostId' is null
       and holder_host.id <> ${hostParam}
       and not ${
    placementFaultedOnHostSql(
      jobAlias,
      "holder_host.id",
      placementFaultCodesParam,
    )
  }
       and holder_host.archived_at is null
       and (
         (
           ${jobAlias}.action = '${COMMIT_BOUND_ACTION}'
           and holder_host.desired_mode = 'accepting'
           and ${jobAlias}.available_at >
             clock_timestamp() - make_interval(secs => ${COMMIT_BOUND_HOLDER_WAIT_SECONDS})
         )
         or (
           ${jobAlias}.action <> '${COMMIT_BOUND_ACTION}'
           and holder_host.desired_mode = 'accepting'
           and ${machineHeardSql("holder_host")}
           and ${jobAlias}.available_at >
             clock_timestamp() - make_interval(secs => ${RUN_HOLDER_WAIT_SECONDS})
         )
       )
  )`;
}

type HolderCandidate = {
  readonly action: string;
  readonly requirements: unknown;
  readonly agentConfig: unknown;
  readonly input: unknown;
};

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function jobRequirementsOf(requirements: unknown): {
  capabilities: string[];
  platform?: string;
} {
  if (Array.isArray(requirements)) {
    return { capabilities: stringsOf(requirements) };
  }
  if (requirements === null || typeof requirements !== "object") {
    return { capabilities: [] };
  }
  const { capabilities, platform } = requirements as {
    capabilities?: unknown;
    platform?: unknown;
  };
  return typeof platform === "string"
    ? { capabilities: stringsOf(capabilities), platform }
    : { capabilities: stringsOf(capabilities) };
}

function harnessOf(agentConfig: unknown): string | null {
  if (agentConfig === null || typeof agentConfig !== "object") return null;
  const harness = (agentConfig as { harness?: unknown }).harness;
  return typeof harness === "string" ? harness : null;
}

function heardConnectivity(
  connectivity: "online" | "stale" | "offline",
  lateHeartbeatCounts: boolean,
): "online" | "stale" | "offline" {
  return lateHeartbeatCounts && connectivity === "stale"
    ? "online"
    : connectivity;
}

async function storedDispatchGate(
  transaction: Pick<PgTransactionClient, "query">,
  host: {
    id: string;
    status: string;
    desiredMode: string;
    credentialGeneration: number;
    inventoryRevision: number;
    lastHeartbeatAt: Date | string | null;
    lateHeartbeatCounts?: boolean;
  },
): Promise<DispatchGate> {
  const clock = await transaction.query<{ now: Date }>(
    "select clock_timestamp() as now",
  );
  const now = clock.rows[0]?.now;
  if (!now) throw new Error("WORKER_CLAIM_TIME_MISSING");
  const rows = await transaction.query<{
    check_id: string;
    status: string;
    reason: string | null;
    host_generation: number;
    inventory_revision: number;
    expires_at: Date | string;
  }>(
    `select check_id, status, reason, host_generation, inventory_revision,
            expires_at
     from bakery.worker_checks
     where worker_host_id = $1
     order by check_id asc, id asc`,
    [host.id],
  );
  const agents = await loadHostAgentStates(transaction, host.id);
  const gate = dispatchGate({
    now,
    agents,
    connectivity: heardConnectivity(
      connectivityState(host.lastHeartbeatAt, now),
      host.lateHeartbeatCounts === true,
    ),
    status: host.status,
    desiredMode: host.desiredMode,
    credentialGeneration: host.credentialGeneration,
    inventoryRevision: host.inventoryRevision,
    checks: rows.rows.map((row) => ({
      checkId: row.check_id,
      componentKey: null,
      status: row.status,
      reason: row.reason,
      hostGeneration: row.host_generation,
      inventoryRevision: row.inventory_revision,
      expiresAt: row.expires_at,
    })),
  });
  if (
    await openMutatingMaintenance(transaction, host.id, { forClaims: true })
  ) {
    return { ...gate, allBlocked: true };
  }
  return gate;
}

export async function runHolderCanTake(
  transaction: Pick<PgTransactionClient, "query">,
  organizationId: string,
  holderHostId: string,
  job: HolderCandidate,
): Promise<boolean> {
  const found = await transaction.query<{
    os: string;
    capabilities: unknown;
    status: string;
    desired_mode: string;
    credential_generation: number;
    inventory_revision: number;
    last_heartbeat_at: Date | null;
    claim_capabilities: unknown;
    takes_action: boolean;
    agent_turned_off: boolean;
    has_installed_agent: boolean;
    has_enabled_agent: boolean;
  }>(
    `select host.os, host.capabilities, host.status, host.desired_mode,
            host.credential_generation, host.inventory_revision,
            host.last_heartbeat_at,
            latest.claim_capabilities,
            (
              latest.claim_actions is null
              or exists (
                select 1
                  from bakery.job_attempts session_attempt
                 where session_attempt.organization_id = host.organization_id
                   and session_attempt.worker_host_id = host.id
                   and session_attempt.worker_session_id
                     is not distinct from latest.worker_session_id
                   and (
                     session_attempt.claim_actions is null
                     or session_attempt.claim_actions ? $4
                   )
              )
            ) as takes_action,
            exists (
              select 1 from bakery.worker_agent_settings turned_off_agent
               where turned_off_agent.organization_id = host.organization_id
                 and turned_off_agent.worker_host_id = host.id
                 and turned_off_agent.enabled = false
                 and turned_off_agent.agent_key = $3
            ) as agent_turned_off,
            exists (
              select 1
                from bakery.worker_agent_settings host_agent
                join bakery.worker_components installed
                  on installed.organization_id = host_agent.organization_id
                 and installed.worker_host_id = host_agent.worker_host_id
                 and installed.agent_key = host_agent.agent_key
               where host_agent.organization_id = host.organization_id
                 and host_agent.worker_host_id = host.id
                 and host_agent.agent_key not like 'acp:%'
            ) as has_installed_agent,
            exists (
              select 1
                from bakery.worker_agent_settings host_agent
                join bakery.worker_components installed
                  on installed.organization_id = host_agent.organization_id
                 and installed.worker_host_id = host_agent.worker_host_id
                 and installed.agent_key = host_agent.agent_key
               where host_agent.organization_id = host.organization_id
                 and host_agent.worker_host_id = host.id
                 and host_agent.agent_key not like 'acp:%'
                 and host_agent.enabled
            ) as has_enabled_agent
       from bakery.worker_hosts host
       left join lateral (
         select attempt.claim_capabilities, attempt.claim_actions,
                attempt.worker_session_id
           from bakery.job_attempts attempt
          where attempt.organization_id = host.organization_id
            and attempt.worker_host_id = host.id
          order by attempt.created_at desc, attempt.id desc
          limit 1
       ) latest on true
      where host.organization_id = $1 and host.id = $2`,
    [organizationId, holderHostId, harnessOf(job.agentConfig), job.action],
  );
  const holder = found.rows[0];
  if (!holder) return false;
  const requested = stringsOf(holder.claim_capabilities);
  const enrolled = hostAllowedCapabilities(
    stringsOf(holder.capabilities).map((entry) => entry.toLowerCase()),
    requested,
  );
  const capabilities = requested.filter((capability) =>
    enrolled.includes(capability)
  );
  if (!holder.takes_action) return false;
  const requirements = jobRequirementsOf(job.requirements);
  if (
    !hostMeetsJobRequirements(requirements, {
      id: holderHostId,
      os: holder.os,
      capabilities,
    })
  ) return false;
  const harness = harnessOf(job.agentConfig);
  const harnesses = capabilities.filter(isHarnessCapability);
  if (
    harness !== null && harnesses.length > 0 &&
    !harnesses.includes(`harness:${harness}`)
  ) return false;
  if (harness !== null && holder.agent_turned_off) return false;
  if (holder.has_installed_agent && !holder.has_enabled_agent) return false;
  if (
    jobToolShortfalls(
      job.input,
      await loadReportedToolVersions(transaction, holderHostId),
    ).length > 0
  ) return false;
  const gate = await storedDispatchGate(transaction, {
    lateHeartbeatCounts: true,
    id: holderHostId,
    status: holder.status,
    desiredMode: holder.desired_mode,
    credentialGeneration: holder.credential_generation,
    inventoryRevision: holder.inventory_revision,
    lastHeartbeatAt: holder.last_heartbeat_at,
  });
  return !gate.allBlocked &&
    !harnessBlocked(gate, harness) &&
    !requirements.capabilities.some((capability) =>
      gate.blockedCapabilities.includes(capability)
    );
}

export {
  DEFAULT_LEASE_SECONDS,
  IDEMPOTENCY_REPLAY_TTL_SECONDS,
  RECLAIM_CLAIM_BATCH_SIZE,
} from "./constants.ts";

export type ClaimHost = {
  readonly id: string;
  readonly organizationId: string;
  readonly principalId: string;
  readonly capabilities: unknown;
  readonly slots: number;
  readonly status: string;
  readonly desiredMode: string;
  readonly protocolVersion: number;
  readonly credentialGeneration: number;
  readonly inventoryRevision: number;
  readonly workerSessionId: string | null;
  readonly workerSessionGeneration: string | number;
};

export type ClaimIdentity = { readonly host: ClaimHost };

const MAX_INVALID_ASSIGNMENTS_PER_CLAIM = 64;

const assignmentPayloadFields = new Set([
  "action",
  "requirements",
  "input",
  "currentCheckpoints",
  "agentConfig",
  "skillRefs",
  "agentVersionId",
  "billing",
  "installationReservationId",
]);

export type ClaimableJob = {
  id: string;
  action: string;
  requirements: unknown;
  input: unknown;
  currentCheckpoints: unknown;
  agentConfig: unknown;
  skillRefs: unknown;
  /** Input slots pinned when the job was admitted; `[]` for a step with none. */
  contextInputs: unknown;
  agentVersionId: string | null;
  billing: unknown;
  installationReservationId: string | null;
  /** Oldest server-created harness session for the job's run step, if any. */
  agentSessionId: string | null;
  /**
   * The person this work is done for: the run's `requested_by`.
   *
   * The session credential's `actsForPrincipalId` comes from here, never from
   * the worker's own identity. A worker acts for the person who started the
   * run, and O50 requires the audit to name that person rather than the host
   * that happened to pick the job up. Null when the job has no run - a
   * coordinator turn or an onboarding job - and the caller decides then.
   */
  actsForPrincipalId: string | null;
  /**
   * The type of that principal, from `bakery.principals`.
   *
   * Carried because a session call runs the called action's own authority
   * guard as the person the run is for, and that guard needs a typed subject -
   * a principal id alone cannot tell it whether it is looking at a human.
   */
  actsForPrincipalType: string | null;
  /**
   * The W3C context of the request that created the run, from its
   * `run.requested` event, or null when there is none (a coordinator turn or an
   * onboarding job starts no run). The claim request comes from the worker and
   * carries no trace of its own, so this is the only way the originating
   * request's trace survives into the worker's envelope.
   */
  originalTraceparent: string | null;
  currentFence: string | number;
};

export type ClaimReplay = {
  requestDigest: string;
  responseStatus: number;
  responseCiphertext: string | null;
  attemptId: string | null;
};

export type ClaimFailureReason =
  | "job_version_missing"
  | "attempt_insert_failed"
  | "attempt_budget_exhausted";
export type ClaimLease =
  | {
    ok: true;
    expiresAt: Date;
    serverTime: Date;
    attemptId: string;
    jobVersion: number;
  }
  | { ok: false; reason: ClaimFailureReason };

export type ClaimsRepository = {
  acquireClaimLock(workerHostId: string, claimKey: string): Promise<void>;
  readinessGate(): Promise<DispatchGate>;
  holdsModelKey(): Promise<boolean>;
  loadReplay(
    workerHostId: string,
    claimKey: string,
  ): Promise<ClaimReplay | null>;
  discardReplay(workerHostId: string, claimKey: string): Promise<void>;
  rebindLiveAttempt(attemptId: string | null | undefined): Promise<boolean>;
  rebindPreparedIdentityOperation(
    attemptId: string,
    authorityTime?: Date,
  ): Promise<void>;
  reclaimAndCountCapacity(options: {
    organizationId: string;
    workerHostId: string;
    principalId: string | null;
    metadata: RequestMetadata;
  }): Promise<bigint>;
  findClaimableJob(options: {
    organizationId: string;
    requestedCapabilities: readonly string[];
    supportedActions: readonly string[] | undefined;
    metadata: RequestMetadata;
    principalId: string | null;
    meteredModelOnly?: boolean;
    blockedHarnesses?: readonly string[];
    reservedForInspect?: boolean;
  }): Promise<ClaimableJob | null>;
  nextAttemptNumber(jobId: string): Promise<number | undefined>;
  createLeasedAttempt(options: {
    organizationId: string;
    jobId: string;
    workerHostId: string;
    workerSessionId: string | null;
    workerSessionGeneration: string | number;
    attemptNo: number;
    fence: bigint;
    leaseToken: string;
    claimCapabilities: readonly string[];
    claimActions?: readonly string[] | undefined;
    metadata: RequestMetadata;
  }): Promise<ClaimLease>;
  prepareIdentityOperation(
    input: PrepareIdentityOperationInput,
  ): Promise<SealedCredentialOperation>;
  recordAssignment(options: {
    organizationId: string;
    workerHostId: string;
    claimKey: string;
    requestDigest: string;
    jobId: string;
    attemptId: string;
    jobVersion: number;
    principalId: string | null;
    requestId: string;
    traceId: string;
    /** The attempt's W3C span context, kept so later events can join its trace. */
    traceparent: string;
    fence: bigint;
    encryptReplay: () => Promise<string>;
  }): Promise<void>;
  saveNoAssignmentReplay(options: {
    organizationId: string;
    workerHostId: string;
    claimKey: string;
    requestDigest: string;
  }): Promise<void>;
};

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)].map((byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function claimHostFromRow(host: WorkerIdentity["host"]): ClaimHost {
  return {
    id: host.id,
    organizationId: host.organizationId,
    principalId: host.principalId,
    capabilities: host.capabilities,
    slots: host.slots,
    status: host.status,
    desiredMode: host.desiredMode,
    protocolVersion: host.protocolVersion,
    credentialGeneration: host.credentialGeneration,
    inventoryRevision: host.inventoryRevision,
    workerSessionId: host.workerSessionId,
    workerSessionGeneration: host.workerSessionGeneration,
  };
}

export function requiresModel(requirements: unknown): boolean {
  const capabilities = Array.isArray(requirements)
    ? requirements
    : requirements !== null && typeof requirements === "object"
    ? (requirements as { capabilities?: unknown }).capabilities
    : [];
  return Array.isArray(capabilities) && capabilities.includes("model");
}

export function createClaimsRepository(
  transaction: PgTransactionClient,
  identity: WorkerIdentity,
): ClaimsRepository {
  return {
    async readinessGate() {
      return await storedDispatchGate(transaction, identity.host);
    },
    async holdsModelKey() {
      return await hostHoldsModelKey(
        transaction,
        identity.host.organizationId,
        identity.host.id,
      );
    },
    async acquireClaimLock(workerHostId, claimKey) {
      await transaction.query(
        `select pg_advisory_xact_lock(hashtextextended($1::text, 0))`,
        [`worker-claim:${workerHostId}:${claimKey}`],
      );
    },
    async loadReplay(workerHostId, claimKey) {
      await transaction.query(
        `delete from bakery.worker_claim_replays
         where worker_host_id = $1 and claim_key = $2
           and expires_at <= clock_timestamp()`,
        [workerHostId, claimKey],
      );
      const replay = await transaction.query<{
        request_digest: string;
        response_status: number;
        response_ciphertext: string | null;
        attempt_id: string | null;
      }>(
        `select request_digest, response_status, response_ciphertext, attempt_id
       from bakery.worker_claim_replays
       where worker_host_id = $1 and claim_key = $2
         and expires_at > clock_timestamp()`,
        [workerHostId, claimKey],
      );
      const row = replay.rows[0];
      if (!row) return null;
      return {
        requestDigest: row.request_digest,
        responseStatus: row.response_status,
        responseCiphertext: row.response_ciphertext,
        attemptId: row.attempt_id,
      };
    },
    async discardReplay(workerHostId, claimKey) {
      await transaction.query(
        `delete from bakery.worker_claim_replays
         where worker_host_id = $1 and claim_key = $2`,
        [workerHostId, claimKey],
      );
    },
    async rebindLiveAttempt(attemptId) {
      return await rebindLiveClaimAttempt(transaction, identity, attemptId);
    },
    async rebindPreparedIdentityOperation(attemptId, authorityTime) {
      await rebindPreparedIdentityOperationInternal(
        transaction,
        identity,
        attemptId,
        authorityTime,
      );
    },
    async reclaimAndCountCapacity({
      organizationId,
      workerHostId,
      principalId,
      metadata,
    }) {
      await reclaimExpiredAttempts(
        transaction,
        organizationId,
        metadata,
        principalId,
        RECLAIM_CLAIM_BATCH_SIZE,
      );
      const capacity = await transaction.query<{ active: string }>(
        `select count(*)::text as active
       from bakery.job_attempts
       where organization_id = $1 and worker_host_id = $2
         and status in ('leased', 'running', 'canceling')
         and lease_expires_at > clock_timestamp()`,
        [organizationId, workerHostId],
      );
      return BigInt(capacity.rows[0]?.active ?? "0");
    },
    async findClaimableJob({
      organizationId,
      requestedCapabilities,
      supportedActions,
      metadata,
      principalId,
      meteredModelOnly,
      blockedHarnesses = [],
      reservedForInspect = false,
    }) {
      const enrolled = hostAllowedCapabilities(
        Array.isArray(identity.host.capabilities)
          ? identity.host.capabilities.filter((value): value is string =>
            typeof value === "string"
          )
          : [],
        requestedCapabilities,
      );
      const authenticatedCapabilities = requestedCapabilities.filter((
        capability,
      ) => enrolled.includes(capability));
      const advertisedHarnesses = authenticatedCapabilities.filter(
        isHarnessCapability,
      );
      const reportedTools = await loadReportedToolVersions(
        transaction,
        identity.host.id,
      );
      // A forward-only cursor keeps one finite queue snapshot. Each row gets
      // its own savepoint so a durable rejection is never batch-rolled back.
      await transaction.query(
        `declare claim_candidates no scroll cursor for
       select id, action, requirements, input,
          current_checkpoints, agent_config, skill_refs, context_inputs,
          agent_version_id, billing, installation_reservation_id, current_fence,
          ${assignedAgentSessionSql("jobs")} as agent_session_id,
          (
            select candidate_run.requested_by
              from bakery.run_steps claim_step
              join bakery.workflow_runs candidate_run
                on candidate_run.organization_id = claim_step.organization_id
               and candidate_run.id = claim_step.run_id
             where claim_step.organization_id = jobs.organization_id
               and claim_step.id = jobs.run_step_id
             limit 1
          ) as acts_for_principal_id,
          (
            select candidate_principal.principal_type
              from bakery.run_steps claim_step
              join bakery.workflow_runs candidate_run
                on candidate_run.organization_id = claim_step.organization_id
               and candidate_run.id = claim_step.run_id
              join bakery.principals candidate_principal
                on candidate_principal.id = candidate_run.requested_by
             where claim_step.organization_id = jobs.organization_id
               and claim_step.id = jobs.run_step_id
             limit 1
          ) as acts_for_principal_type,
          run_step_id,
          ${
          runHolderHostSql("jobs", "$6::uuid", "$7::text[]", "$8::text[]")
        } as run_holder_host_id,
          (
            select ${
          writtenFolderSql("claim_step.step_key", "candidate_run.snapshot")
        }
              from bakery.run_steps claim_step
              join bakery.workflow_runs candidate_run
                on candidate_run.organization_id = claim_step.organization_id
               and candidate_run.id = claim_step.run_id
             where claim_step.organization_id = jobs.organization_id
               and claim_step.id = jobs.run_step_id
          ) as written_folder_id,
          (
            select event.traceparent
              from bakery.run_steps claim_step
              join bakery.domain_events event
                on event.organization_id = claim_step.organization_id
               and event.aggregate_id = claim_step.run_id
               and event.event_type = 'run.requested'
             where claim_step.organization_id = jobs.organization_id
               and claim_step.id = jobs.run_step_id
             order by event.organization_sequence asc
             limit 1
          ) as original_traceparent
       from bakery.jobs as jobs
       where organization_id = $1 and status = 'queued'
         and available_at <= clock_timestamp()
         and (
           (jobs.run_step_id is not null and jobs.action <> 'repository.inspect')
           or (
             jobs.run_step_id is null and jobs.action = 'coordinator.turn'
             and jobs.conversation_turn_id is not null
             and exists (
               select 1 from bakery.conversation_turns candidate_turn
                where candidate_turn.organization_id = jobs.organization_id
                  and candidate_turn.id = jobs.conversation_turn_id
                  and candidate_turn.status = 'active'
             )
           )
           or (
             jobs.run_step_id is null and jobs.action = 'preview.run'
             and exists (
               select 1 from bakery.preview_starts queued_start
                where queued_start.organization_id = jobs.organization_id
                  and queued_start.job_id = jobs.id
                  and queued_start.status = 'queued'
             )
           )
           or (
             jobs.run_step_id is null and jobs.action = 'repository.inspect'
             and exists (
               select 1 from bakery.repository_onboardings onboarding
                where onboarding.organization_id = jobs.organization_id
                  and onboarding.application_id = jobs.application_id
                  and onboarding.repository_id = jobs.repository_id
                  and onboarding.job_id = jobs.id
                  and onboarding.input = jobs.input
             )
           )
         )
         and (
           select count(*)
             from bakery.job_attempts attempt
            where attempt.organization_id = jobs.organization_id
              and attempt.job_id = jobs.id
              and attempt.status not in ('leased', 'running', 'canceling')
         ) < jobs.max_attempts
         and not exists (
           select 1
             from bakery.job_attempts live_attempt
            where live_attempt.organization_id = jobs.organization_id
              and live_attempt.job_id = jobs.id
              and live_attempt.status in ('leased', 'running', 'canceling')
              and live_attempt.lease_expires_at > clock_timestamp()
         )
         and (
           jobs.run_step_id is null
           or ${claimableRunStepSql("jobs")}
         )
         and not exists (
           select 1
             from bakery.run_steps writing_step
             join bakery.workflow_runs writing_run
               on writing_run.organization_id = writing_step.organization_id
              and writing_run.id = writing_step.run_id
            where writing_step.organization_id = jobs.organization_id
              and writing_step.id = jobs.run_step_id
              and case
                when ${
          writtenFolderSql("writing_step.step_key", "writing_run.snapshot")
        } is null then false
                else ${
          otherLiveFolderWriterSql(
            "jobs.organization_id",
            `array[${
              writtenFolderSql("writing_step.step_key", "writing_run.snapshot")
            }]`,
            "writing_step.id",
          )
        }
              end
         )
         and not (
           ${placementFaultedOnHostSql("jobs", "$6::uuid", "$8::text[]")}
           and exists (
             select 1
               from bakery.worker_hosts other_host
              where other_host.organization_id = jobs.organization_id
                and other_host.id <> $6::uuid
                and other_host.archived_at is null
                and other_host.desired_mode = 'accepting'
                and ${machineHeardSql("other_host")}
           )
         )
         and ($3::text[] is null or action = any($3::text[]))
         and (
           not $10::boolean
           or not exists (
             select 1
               from bakery.job_attempts inspect_attempt
               join bakery.jobs inspect_job
                 on inspect_job.organization_id = inspect_attempt.organization_id
                and inspect_job.id = inspect_attempt.job_id
              where inspect_attempt.organization_id = jobs.organization_id
                and inspect_attempt.worker_host_id = $6::uuid
                and inspect_job.action = 'repository.inspect'
                and inspect_attempt.status in ('leased', 'running', 'canceling')
                and inspect_attempt.lease_expires_at > clock_timestamp()
           )
         )
         and (
           case
             when jsonb_typeof(requirements) = 'array' then requirements
             when jsonb_typeof(requirements) = 'object' then
               coalesce(requirements->'capabilities', '[]'::jsonb)
             else '[]'::jsonb
           end
         ) <@ $2::jsonb
         and (requirements->>'platform' is null or requirements->>'platform' = $4::text)
         and (
           requirements->>'workerHostId' is null
           or requirements->>'workerHostId' = $6::uuid::text
         )
         and (
           cardinality($5::text[]) = 0
           or jsonb_typeof(agent_config) is distinct from 'object'
           or agent_config->>'harness' is null
           or ('harness:' || (agent_config->>'harness')) = any($5::text[])
         )
         and not (
           jsonb_typeof(agent_config) = 'object'
           and coalesce(agent_config->>'harness' = any($9::text[]), false)
         )
         and not ${providerQuotaBlockedSql("jobs")}
         and not exists (
           select 1
             from bakery.worker_agent_settings turned_off_agent
            where turned_off_agent.organization_id = jobs.organization_id
              and turned_off_agent.worker_host_id = $6::uuid
              and turned_off_agent.enabled = false
              and jsonb_typeof(jobs.agent_config) = 'object'
              and turned_off_agent.agent_key = jobs.agent_config->>'harness'
         )
         and (
           not exists (
             select 1
               from bakery.worker_agent_settings host_agent
               join bakery.worker_components installed
                 on installed.organization_id = host_agent.organization_id
                and installed.worker_host_id = host_agent.worker_host_id
                and installed.agent_key = host_agent.agent_key
              where host_agent.organization_id = jobs.organization_id
                and host_agent.worker_host_id = $6::uuid
                and host_agent.agent_key not like 'acp:%'
           )
           or exists (
             select 1
               from bakery.worker_agent_settings host_agent
               join bakery.worker_components installed
                 on installed.organization_id = host_agent.organization_id
                and installed.worker_host_id = host_agent.worker_host_id
                and installed.agent_key = host_agent.agent_key
              where host_agent.organization_id = jobs.organization_id
                and host_agent.worker_host_id = $6::uuid
                and host_agent.agent_key not like 'acp:%'
                and host_agent.enabled
           )
         )
       order by priority desc, available_at asc, id asc
       for update skip locked`,
        [
          organizationId,
          // The SQL subset test sees the same capabilities the recheck below
          // does: a substitute (tool-gateway) meets what it stands for (paper).
          JSON.stringify(hostSatisfiedCapabilities(authenticatedCapabilities)),
          supportedActions,
          identity.host.os,
          advertisedHarnesses,
          identity.host.id,
          COMMIT_WRITING_ACTIONS,
          PLACEMENT_FAULT_CODES,
          [...blockedHarnesses],
          reservedForInspect,
        ],
      );
      // Bound durable writes and retained locks without starving valid work
      // behind temporarily ineligible rows, whose savepoints are rolled back.
      let invalidCandidates = 0;
      const enforced = await spendLimitsEnforced(transaction, organizationId);
      const payloadSchema = enforced
        ? jobAssignmentPayloadSchema
        : unfundedJobAssignmentPayloadSchema;
      while (invalidCandidates < MAX_INVALID_ASSIGNMENTS_PER_CLAIM) {
        await transaction.query("savepoint claim_candidate");
        const jobs = await transaction.query<{
          id: string;
          action: string;
          requirements: unknown;
          input: unknown;
          current_checkpoints: unknown;
          agent_config: unknown;
          skill_refs: unknown;
          context_inputs: unknown;
          agent_version_id: string | null;
          billing: unknown;
          installation_reservation_id: string | null;
          current_fence: string | number;
          agent_session_id: string | null;
          acts_for_principal_id: string | null;
          acts_for_principal_type: string | null;
          original_traceparent: string | null;
          run_step_id: string | null;
          written_folder_id: string | null;
          run_holder_host_id: string | null;
        }>("fetch forward 1 from claim_candidates");
        const row = jobs.rows[0];
        if (!row) {
          await transaction.query("rollback to savepoint claim_candidate");
          await transaction.query("release savepoint claim_candidate");
          break;
        }
        if (jobToolShortfalls(row.input, reportedTools).length > 0) {
          await transaction.query("rollback to savepoint claim_candidate");
          await transaction.query("release savepoint claim_candidate");
          continue;
        }
        if (
          row.run_holder_host_id !== null &&
          (row.action === COMMIT_BOUND_ACTION ||
            await runHolderCanTake(
              transaction,
              organizationId,
              row.run_holder_host_id,
              {
                action: row.action,
                requirements: row.requirements,
                agentConfig: row.agent_config,
                input: row.input,
              },
            ))
        ) {
          await transaction.query("rollback to savepoint claim_candidate");
          await transaction.query("release savepoint claim_candidate");
          continue;
        }
        const keyScope = requiresModel(row.requirements)
          ? await readJobKeyScope(transaction, organizationId, row.id)
          : undefined;
        if (
          keyScope !== undefined &&
          (
            (meteredModelOnly &&
              !(await coveringModelKey(
                transaction,
                organizationId,
                identity.host.id,
                keyScope,
              )).ok) ||
            !(await permittedAccountPlacement(
              transaction,
              organizationId,
              identity.host.id,
              keyScope,
            )).ok
          )
        ) {
          await transaction.query("rollback to savepoint claim_candidate");
          await transaction.query("release savepoint claim_candidate");
          continue;
        }
        if (
          row.action !== "repository.inspect" &&
          row.action !== PREVIEW_RUN_ACTION
        ) {
          try {
            const requirements = row.action === COORDINATOR_TURN_ACTION
              ? await admitCoordinatorTurnJob(
                transaction,
                organizationId,
                row.id,
              )
              : await admitRepositoryExecutionJob(
                transaction,
                organizationId,
                row.id,
              );
            if (
              !hostMeetsJobRequirements(requirements, {
                id: identity.host.id,
                os: identity.host.os,
                capabilities: authenticatedCapabilities,
              })
            ) {
              await transaction.query("rollback to savepoint claim_candidate");
              await transaction.query("release savepoint claim_candidate");
              continue;
            }
          } catch (error) {
            if (
              error instanceof StandardError && error.code === "STATE_CONFLICT"
            ) {
              if (
                error.params?.reason === "agent_action_capability_denied" ||
                error.params?.reason === "model_agent_required" ||
                error.params?.reason === "model_billing_required"
              ) {
                const rejected = await markJobAssignmentPayloadInvalid(
                  transaction,
                  {
                    organizationId,
                    jobId: row.id,
                    currentFence: row.current_fence,
                    metadata,
                    principalId,
                    invalidFields: [
                      error.params.reason === "model_agent_required"
                        ? "agentVersionId"
                        : error.params.reason === "model_billing_required"
                        ? "billing"
                        : "agentConfig",
                    ],
                  },
                );
                if (rejected) {
                  invalidCandidates++;
                } else {
                  await transaction.query(
                    "rollback to savepoint claim_candidate",
                  );
                }
                await transaction.query("release savepoint claim_candidate");
                continue;
              }
              await transaction.query("rollback to savepoint claim_candidate");
              await transaction.query("release savepoint claim_candidate");
              continue;
            }
            throw error;
          }
        }
        const payload = {
          action: row.action,
          requirements: row.requirements,
          input: row.input,
          currentCheckpoints: row.current_checkpoints,
          agentConfig: row.agent_config,
          skillRefs: row.skill_refs,
          agentVersionId: row.agent_version_id,
          billing: row.billing,
          installationReservationId: row.installation_reservation_id,
        };
        const parsed = payloadSchema.safeParse(payload);
        const unfunded = enforced && parsed.success &&
          executionActionCapabilities(row.action).includes("model") &&
          !await (row.action === COORDINATOR_TURN_ACTION
            ? hasHeldCoordinatorTurnReservation(transaction, {
              organizationId,
              jobId: row.id,
            })
            : hasHeldJobBudgetReservation(transaction, organizationId, row.id));
        if (!parsed.success || unfunded) {
          const invalidFields = parsed.success
            ? ["installationReservationId"]
            : parsed.error.issues
              .map((issue) => issue.path[0])
              .filter((field): field is string =>
                typeof field === "string" && assignmentPayloadFields.has(field)
              );
          const rejected = await markJobAssignmentPayloadInvalid(transaction, {
            organizationId,
            jobId: row.id,
            currentFence: row.current_fence,
            metadata,
            principalId,
            invalidFields,
          });
          if (rejected) {
            invalidCandidates++;
          } else {
            await transaction.query("rollback to savepoint claim_candidate");
          }
          await transaction.query("release savepoint claim_candidate");
          continue;
        }
        if (
          row.run_step_id !== null && row.written_folder_id !== null &&
          !await takeFilesFolder(transaction, {
            organizationId,
            folderId: row.written_folder_id,
            runStepId: row.run_step_id,
          })
        ) {
          await transaction.query("rollback to savepoint claim_candidate");
          await transaction.query("release savepoint claim_candidate");
          continue;
        }
        await transaction.query("release savepoint claim_candidate");
        await transaction.query("close claim_candidates");
        return {
          id: row.id,
          action: row.action,
          requirements: row.requirements,
          input: row.input,
          currentCheckpoints: row.current_checkpoints,
          agentConfig: row.agent_config,
          skillRefs: row.skill_refs,
          contextInputs: row.context_inputs,
          agentVersionId: row.agent_version_id,
          billing: row.billing,
          installationReservationId: row.installation_reservation_id,
          agentSessionId: row.agent_session_id,
          actsForPrincipalId: row.acts_for_principal_id,
          actsForPrincipalType: row.acts_for_principal_type,
          originalTraceparent: row.original_traceparent,
          currentFence: row.current_fence,
        };
      }
      await transaction.query("close claim_candidates");
      return null;
    },
    async nextAttemptNumber(jobId) {
      const result = await transaction.query<{ attempt_no: number }>(
        `select coalesce(max(attempt_no), 0) + 1 as attempt_no
       from bakery.job_attempts where job_id = $1`,
        [jobId],
      );
      return result.rows[0]?.attempt_no;
    },
    async createLeasedAttempt(options) {
      const budget = await transaction.query<{
        max_attempts: number;
        terminal_attempt_count: string;
        installation_reservation_id: string | null;
      }>(
        `select job.max_attempts,
                (
                  select count(*)::text
                    from bakery.job_attempts attempt
                   where attempt.organization_id = job.organization_id
                     and attempt.job_id = job.id
                     and attempt.status not in ('leased', 'running', 'canceling')
                ) as terminal_attempt_count,
                job.installation_reservation_id
           from bakery.jobs job
          where job.organization_id = $1 and job.id = $2
          for update`,
        [options.organizationId, options.jobId],
      );
      const budgetRow = budget.rows[0];
      if (!budgetRow) return { ok: false, reason: "job_version_missing" };
      if (Number(budgetRow.terminal_attempt_count) >= budgetRow.max_attempts) {
        await markJobAttemptBudgetExhausted(
          transaction,
          options.organizationId,
          options.jobId,
          null,
          options.metadata,
        );
        return { ok: false, reason: "attempt_budget_exhausted" };
      }
      const timing = await transaction.query<{
        expires_at: Date;
        server_time: Date;
      }>(
        `select clock_timestamp() as server_time,
           clock_timestamp() + ($1::integer * interval '1 second') as expires_at`,
        [DEFAULT_LEASE_SECONDS],
      );
      const timingRow = timing.rows[0];
      if (!timingRow) throw new Error("WORKER_LEASE_TIMING_MISSING");
      const attempt = await transaction.query<{ id: string }>(
        `insert into bakery.job_attempts (
         organization_id, job_id, worker_host_id,
         worker_session_id, worker_session_generation,
         attempt_no, fence, lease_token_hash, lease_expires_at, status,
         claim_capabilities, claim_actions
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'leased', $10::jsonb,
                 $11::jsonb)
       returning id`,
        [
          options.organizationId,
          options.jobId,
          options.workerHostId,
          options.workerSessionId,
          sessionGeneration(options.workerSessionGeneration, 1n).toString(),
          options.attemptNo,
          options.fence.toString(),
          await sha256Hex(options.leaseToken),
          timingRow.expires_at,
          JSON.stringify(options.claimCapabilities),
          options.claimActions === undefined
            ? null
            : JSON.stringify(options.claimActions),
        ],
      );
      const jobUpdate = await transaction.query<{ version: number }>(
        `update bakery.jobs
       set status = 'leased', current_fence = $3,
           updated_at = current_timestamp, version = version + 1
       where organization_id = $1 and id = $2
       returning version`,
        [options.organizationId, options.jobId, options.fence.toString()],
      );
      const jobRow = jobUpdate.rows[0];
      if (!jobRow) return { ok: false, reason: "job_version_missing" };
      await transaction.query(
        `update bakery.agent_sessions session
            set status = 'active', updated_at = current_timestamp,
                version = session.version + 1
           from bakery.jobs job
          where job.organization_id = $1 and job.id = $2
            and session.organization_id = job.organization_id
            and session.run_step_id = job.run_step_id
            and session.status = 'starting'`,
        [options.organizationId, options.jobId],
      );
      const attemptRow = attempt.rows[0];
      if (!attemptRow) return { ok: false, reason: "attempt_insert_failed" };
      // Dispatch binding (16-recovery-and-failures.md): the claim stamps the
      // action intent's provider-call intent with the leased attempt's
      // durable attribution, so budget recovery can settle a bound
      // authoritative receipt even when terminal usage publication is lost.
      // Re-claiming a requeued job re-stamps the current authority.
      if (budgetRow.installation_reservation_id) {
        await transaction.query(
          `update bakery.provider_call_intents call
              set attempt_id = $2,
                  worker_host_id = $3,
                  worker_session_id = $4,
                  worker_session_generation = $5,
                  attempt_fence = $6,
                  updated_at = now(), version = version + 1
             where call.id = (
                 select intent.provider_call_intent_id
                   from bakery.budget_action_intents intent
                  where intent.installation_reservation_id = $1
               )
               and call.attempt_id is distinct from $2`,
          [
            budgetRow.installation_reservation_id,
            attemptRow.id,
            options.workerHostId,
            options.workerSessionId,
            sessionGeneration(options.workerSessionGeneration, 1n).toString(),
            options.fence.toString(),
          ],
        );
      }
      return {
        ok: true,
        expiresAt: timingRow.expires_at,
        serverTime: timingRow.server_time,
        attemptId: attemptRow.id,
        jobVersion: jobRow.version,
      };
    },
    async prepareIdentityOperation(input) {
      return await prepareIdentityOperationInternal(transaction, input);
    },
    async recordAssignment(options) {
      await transaction.query(
        `update bakery.job_attempts set traceparent = $3
          where organization_id = $1 and id = $2`,
        [options.organizationId, options.attemptId, options.traceparent],
      );
      const scope = await transaction.query<{
        applicationId: string;
        repositoryId: string | null;
        taskId: string;
        conversationId: string;
      }>(
        `select task.application_id as "applicationId",
                task.repository_id as "repositoryId",
                task.id as "taskId", task.conversation_id as "conversationId"
           from bakery.jobs job
           join bakery.run_steps step
             on step.organization_id = job.organization_id
            and step.id = job.run_step_id
           join bakery.workflow_runs run
             on run.organization_id = step.organization_id
            and run.id = step.run_id
           join bakery.tasks task
             on task.organization_id = run.organization_id
            and task.id = run.task_id
          where job.organization_id = $1 and job.id = $2`,
        [options.organizationId, options.jobId],
      );
      const scopeRow = scope.rows[0];
      await appendDomainEvent(transaction, {
        organizationId: options.organizationId,
        ...(scopeRow
          ? {
            applicationId: scopeRow.applicationId,
            repositoryId: scopeRow.repositoryId,
            taskId: scopeRow.taskId,
            conversationId: scopeRow.conversationId,
          }
          : {}),
        eventType: "job.updated",
        aggregateId: options.jobId,
        aggregateVersion: options.jobVersion,
        payload: {
          jobId: options.jobId,
          attemptId: options.attemptId,
          version: options.jobVersion,
        },
        traceId: options.traceId,
      });
      await appendAudit(transaction, {
        organizationId: options.organizationId,
        principalId: options.principalId,
        operation: "workers.claim",
        resourceType: "job_attempt",
        resourceId: options.attemptId,
        requestId: options.requestId,
        traceId: options.traceId,
        details: { jobId: options.jobId, fence: options.fence.toString() },
      });
      const responseCiphertext = await options.encryptReplay();
      await transaction.query(
        `insert into bakery.worker_claim_replays (
         organization_id, worker_host_id, claim_key, request_digest,
         response_status, response_ciphertext, attempt_id, expires_at
       ) values ($1, $2, $3, $4, 200, $5, $6,
         clock_timestamp() + ($7::integer * interval '1 second'))`,
        [
          options.organizationId,
          options.workerHostId,
          options.claimKey,
          options.requestDigest,
          responseCiphertext,
          options.attemptId,
          IDEMPOTENCY_REPLAY_TTL_SECONDS,
        ],
      );
    },
    async saveNoAssignmentReplay(options) {
      await transaction.query(
        `insert into bakery.worker_claim_replays (
           organization_id, worker_host_id, claim_key, request_digest,
           response_status, expires_at
         ) values ($1, $2, $3, $4, 204,
           clock_timestamp() + ($5::integer * interval '1 second'))`,
        [
          options.organizationId,
          options.workerHostId,
          options.claimKey,
          options.requestDigest,
          IDEMPOTENCY_REPLAY_TTL_SECONDS,
        ],
      );
    },
  };
}

export function claimIdentity(identity: WorkerIdentity): ClaimIdentity {
  return { host: claimHostFromRow(identity.host) };
}
