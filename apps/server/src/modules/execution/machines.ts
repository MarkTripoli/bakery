import { escapeIlikePattern } from "../../platform/like-pattern.ts";
import { type Context } from "hono";
import { paymentMethodsOf } from "./coding-agent-payment.ts";
import { parseStrongIfMatch, StandardError } from "@bakery/contracts/http";
import {
  connectivityState,
  createMachineReadinessWorkflows,
  derivedEnrollmentState,
  dispatchGate,
  evaluateReadiness,
  isFreshCheck,
  loadHostAgentStates,
  workerHostStatus,
} from "@bakery/persistence/machine-readiness";
import {
  IDEMPOTENCY_REPLAY_TTL_SECONDS,
  WORKER_ENROLLMENT_LISTED_AFTER_END_SECONDS,
} from "@bakery/persistence";
import { appendDomainEvent } from "@bakery/persistence/event-audit";
import {
  loadReportedToolVersions,
  loadRepositoryToolRequirements,
  toolVersionBlockers,
} from "@bakery/persistence/tool-versions";
import {
  ACTIVE_ATTEMPT_STATUSES,
  cancelOpenMaintenanceOnRevoke,
} from "./maintenance.ts";
import { jsonResponse, parseContract } from "./http.ts";
import { replayedJsonCommand } from "./replayed-command.ts";
import type { AuthVariables } from "../auth/middleware.ts";
import { authorize } from "../auth/application/authorize.ts";
import { resolveOrganizationActor } from "../auth/adapters/authority-postgres.ts";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import {
  type CatalogActionName,
  contractSchemas,
  type OrganizationId,
  organizationId as asOrganizationId,
} from "@bakery/contracts/contracts";
import {
  ENROLLMENT_TTL_MS,
  type ExecutionRouteOptions,
  iso,
  parseIdempotencyKey,
  protect,
  randomSecret,
  requestMetadata,
  sha256Hex,
  unprotect,
  withPgTransaction,
  workerTransaction,
} from "./shared.ts";
import { linkCodeHash, mintShortCode, withLinkCommand } from "./link-codes.ts";
import {
  STARTUP_FAILURE_COLUMNS,
  type StartupFailureColumns,
  startupFailureProjection,
} from "./startup-failure-fields.ts";
import { readWorkerRelease } from "./worker-release.ts";
import { currentWorkerBuild } from "./worker-build.ts";
import { hasAsciiControlCharacter } from "../../platform/control-characters.ts";
import {
  hostHoldsModelKey,
  meteredModelWorkOnly,
} from "@bakery/persistence/model-key-coverage";

const WORKER_UPDATE_STATUS_DESIRED_MODE: Record<string, string> = {
  online: "accepting",
  offline: "paused",
  draining: "draining",
  revoked: "revoked",
};
type CursorQueryInput = { cursor?: string; limit: number };

const DEFAULT_PAGE_LIMIT = 25;

export function parsePageLimit(rawLimit: string | undefined): number {
  if (rawLimit === undefined) return DEFAULT_PAGE_LIMIT;
  const parsed = /^[1-9][0-9]*$/u.test(rawLimit)
    ? contractSchemas.CursorQuery.safeParse({ limit: Number(rawLimit) })
    : undefined;
  if (!parsed?.success || parsed.data.limit === undefined) {
    throw new StandardError({
      code: "MALFORMED_REQUEST",
      ...(parsed === undefined ? {} : { cause: parsed.error }),
    });
  }
  return parsed.data.limit;
}

export function parseCursorQuery(
  context: Context<{ Variables: AuthVariables }>,
): CursorQueryInput {
  const search = new URL(context.req.url).searchParams;
  const keys = [...search.keys()];
  const cursors = search.getAll("cursor");
  const limits = search.getAll("limit");
  if (
    cursors.length > 1 ||
    limits.length > 1 ||
    keys.some((key) => key !== "cursor" && key !== "limit")
  ) {
    throw new StandardError({ code: "MALFORMED_REQUEST" });
  }
  const limit = parsePageLimit(limits[0]);
  const parsed = contractSchemas.CursorQuery.safeParse({
    ...(cursors[0] === undefined ? {} : { cursor: cursors[0] }),
    limit,
  });
  if (!parsed.success) {
    throw new StandardError({ code: "MALFORMED_REQUEST", cause: parsed.error });
  }
  return {
    ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
    limit,
  };
}

type AuthVariables0 = AuthVariables["principal"];
type AuthenticatedSubject = NonNullable<AuthVariables0>;

export type MachineTransactionClient = Parameters<
  Parameters<typeof withPgTransaction>[1]
>[0];

type MachinePermission =
  | "worker:read"
  | "worker:manage"
  | "providerAccount:manageOwn";

type OrganizationActor = Awaited<ReturnType<typeof resolveOrganizationActor>>;

export function actorAllows(
  actor: OrganizationActor,
  permission: MachinePermission,
): boolean {
  try {
    authorize(actor, permission);
    return true;
  } catch (cause) {
    if (cause instanceof StandardError) return false;
    throw cause;
  }
}

export async function machineTransaction<T>(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
  permission: MachinePermission,
  action: CatalogActionName,
  work: (
    transaction: MachineTransactionClient,
    organization: OrganizationId,
    principal: AuthenticatedSubject,
    actor: OrganizationActor,
  ) => Promise<T>,
): Promise<T> {
  const principal = context.get("principal");
  if (!principal) throw new StandardError({ code: "AUTH_REQUIRED" });
  const organizationHeader = context.req.header("Bakery-Organization-Id");
  if (!organizationHeader) throw new StandardError({ code: "AUTH_FORBIDDEN" });
  let organization: OrganizationId;
  try {
    organization = asOrganizationId(organizationHeader);
  } catch (cause) {
    throw new StandardError({ code: "AUTH_FORBIDDEN", cause });
  }
  return await withPgTransaction(options.database, async (transaction) => {
    const actor = await resolveOrganizationActor(
      transaction,
      principal.principalId,
      organization,
    );
    authorize(actor, permission, { action });
    return await work(transaction, organization, principal, actor);
  }, context.req.raw.signal);
}

export function readinessWorkflows(
  transaction: MachineTransactionClient,
  options: ExecutionRouteOptions,
) {
  return createMachineReadinessWorkflows(transaction, {
    replayTtlSeconds: IDEMPOTENCY_REPLAY_TTL_SECONDS,
    enrollmentTtlSeconds: ENROLLMENT_TTL_MS / 1000,
    randomSecret,
    hash: sha256Hex,
    mintLinkCode: mintShortCode,
    hashLinkCode: linkCodeHash,
    protect: (value) => protect(options.secret, value),
    unprotect: (value) => unprotect(options.secret, value),
  });
}

export function noStoreJsonResponse(
  value: unknown,
  status: 200 | 201,
): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export async function signedOutAgentKeysOf(
  transaction: MachineTransactionClient,
  hostId: string,
): Promise<string[]> {
  const signedOut = await transaction.query<{ agent_key: string }>(
    `select distinct agent_key
       from bakery.worker_components
      where worker_host_id = $1
        and agent_key is not null
        and sign_in_state = 'signed_out'
      order by agent_key`,
    [hostId],
  );
  return signedOut.rows.map((row) => row.agent_key);
}

const RENEWAL_DEADLINE_WINDOW_MS = 24 * 60 * 60 * 1000;
const REPEATED_RENEWAL_DEADLINES = 3;

type RenewalDeadlineRow = { count: number; lastAt: Date };

export function repeatedRenewalDeadlines(
  rows: readonly RenewalDeadlineRow[],
  now: Date,
): { count: number; lastAt: string } | null {
  const recent = rows.filter((row) =>
    now.getTime() - row.lastAt.getTime() < RENEWAL_DEADLINE_WINDOW_MS
  );
  const count = recent.reduce((total, row) => total + row.count, 0);
  if (count < REPEATED_RENEWAL_DEADLINES) return null;
  const lastAt = Math.max(...recent.map((row) => row.lastAt.getTime()));
  return { count, lastAt: new Date(lastAt).toISOString() };
}

export async function safeWorkerProjection(
  transaction: MachineTransactionClient,
  hostId: string,
): Promise<Record<string, unknown> | null> {
  const result = await transaction.query<{
    id: string;
    organization_id: string;
    principal_id: string;
    name: string;
    os: string;
    architecture: string;
    capabilities: unknown;
    toolchain_versions: unknown;
    slots: number;
    status: string;
    desired_mode: string;
    last_heartbeat_at: Date | null;
    credential_generation: number;
    inventory_revision: number;
    archived_at: Date | null;
    cleanup_state: string;
    cleanup_requested_at: Date | null;
    cleanup_confirmed_at: Date | null;
    created_at: Date;
    updated_at: Date;
    version: number;
    now: Date;
    active_attempt_count: number;
    worker_version: string | null;
    worker_update_state: string | null;
    worker_update_target: string | null;
    worker_update_detail: string | null;
    worker_update_reason: string | null;
    worker_update_at: Date | null;
  }>(
    `select id, organization_id, principal_id, name, os, architecture,
            capabilities, toolchain_versions, slots, status, desired_mode,
            last_heartbeat_at, credential_generation, inventory_revision,
            archived_at, cleanup_state, cleanup_requested_at,
            cleanup_confirmed_at, worker_version, worker_update_state,
            worker_update_target, worker_update_detail, worker_update_reason,
            worker_update_at,
            created_at, updated_at, version, clock_timestamp() as now,
            (select count(*)::int from bakery.job_attempts attempt
              where attempt.organization_id = host.organization_id
                and attempt.worker_host_id = host.id
                and attempt.status in ('leased', 'running', 'canceling')
                and attempt.lease_expires_at > clock_timestamp())
              as active_attempt_count
     from bakery.worker_hosts host
     where id = $1`,
    [hostId],
  );
  const host = result.rows[0];
  if (!host) return null;
  const checks = await transaction.query<{
    check_id: string;
    component_key: string | null;
    status: string;
    reason: string | null;
    host_generation: number;
    inventory_revision: number;
    expires_at: Date;
    observed_at: Date;
  }>(
    `select check_id, component_key, status, reason, host_generation,
            inventory_revision, expires_at, observed_at
     from bakery.worker_checks
     where worker_host_id = $1
     order by check_id asc, component_key asc nulls first, id asc`,
    [host.id],
  );
  const retirement = host.status === "revoked"
    ? (await transaction.query<{
      principal_id: string | null;
      name: string | null;
      created_at: Date;
    }>(
      `select audit.principal_id, principal.display_name as name,
              audit.created_at
         from bakery.audit_events audit
         left join bakery.principals principal on principal.id = audit.principal_id
        where audit.organization_id = $1 and audit.resource_type = 'worker_host'
          and audit.resource_id = $2::text and audit.outcome = 'succeeded'
          and audit.operation = 'workers.revoke'
        order by audit.created_at desc, audit.id desc
        limit 1`,
      [host.organization_id, host.id],
    )).rows[0] ?? null
    : null;
  // Work this machine has not finished with: running, being stopped, or of
  // unknown outcome. A machine finishing its work is done when this is zero.
  const unsettled = await transaction.query<{ count: number }>(
    `select count(*)::int as count from bakery.job_attempts
      where organization_id = $1 and worker_host_id = $2
        and status in ('leased', 'running', 'canceling', 'quarantined')`,
    [host.organization_id, host.id],
  );
  const waitingRuns = await transaction.query<{ title: string }>(
    `select task.title
       from bakery.job_attempts attempt
       join bakery.jobs job
         on job.organization_id = attempt.organization_id
        and job.id = attempt.job_id
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id
        and run.id = step.run_id
       join bakery.tasks task
         on task.organization_id = run.organization_id
        and task.id = run.task_id
      where attempt.organization_id = $1 and attempt.worker_host_id = $2
        and attempt.status = any($3::text[])
      group by task.id, task.title
      order by min(attempt.created_at), task.id
      limit 5`,
    [host.organization_id, host.id, ACTIVE_ATTEMPT_STATUSES],
  );
  const renewalDeadlines = await transaction.query<RenewalDeadlineRow>(
    `select renewal_deadline_count as count, last_renewal_deadline_at as "lastAt"
       from bakery.job_attempts
      where organization_id = $1 and worker_host_id = $2
        and renewal_deadline_count > 0
        and last_renewal_deadline_at > $3`,
    [
      host.organization_id,
      host.id,
      new Date(host.now.getTime() - RENEWAL_DEADLINE_WINDOW_MS),
    ],
  );
  const repeatedDeadlines = repeatedRenewalDeadlines(
    renewalDeadlines.rows,
    host.now,
  );
  const now = host.now;
  const connectivity = connectivityState(host.last_heartbeat_at, now);
  const readiness = evaluateReadiness({
    now,
    agents: await loadHostAgentStates(transaction, host.id),
    connectivity,
    status: host.status,
    desiredMode: host.desired_mode,
    credentialGeneration: host.credential_generation,
    inventoryRevision: host.inventory_revision,
    checks: checks.rows.map((row) => ({
      checkId: row.check_id,
      componentKey: null,
      status: row.status,
      hostGeneration: row.host_generation,
      inventoryRevision: row.inventory_revision,
      expiresAt: row.expires_at,
    })),
  });
  return contractSchemas.WorkerHost.parse({
    id: host.id,
    principalId: host.principal_id,
    name: host.name,
    os: host.os,
    architecture: host.architecture,
    capabilities: host.capabilities ?? [],
    toolchainVersions: host.toolchain_versions ?? {},
    slots: host.slots,
    status: workerHostStatus({
      status: host.status,
      desiredMode: host.desired_mode,
      connectivity,
    }),
    desiredMode: host.desired_mode,
    connectivity,
    readiness: readiness.state,
    readinessReason: readiness.reason,
    failedCheckIds: readiness.failedCheckIds,
    unsettledAttemptCount: unsettled.rows[0]?.count ?? 0,
    activeAttemptCount: host.active_attempt_count,
    lastHeartbeatAt: host.last_heartbeat_at
      ? iso(host.last_heartbeat_at)
      : null,
    credentialGeneration: host.credential_generation,
    archivedAt: host.archived_at ? iso(host.archived_at) : null,
    checks: checks.rows.map((row) => ({
      checkId: row.check_id,
      componentKey: row.component_key,
      result: isFreshCheck({
          checkId: row.check_id,
          componentKey: row.component_key,
          status: row.status,
          hostGeneration: row.host_generation,
          inventoryRevision: row.inventory_revision,
          expiresAt: row.expires_at,
        }, {
          now,
          credentialGeneration: host.credential_generation,
          inventoryRevision: host.inventory_revision,
        })
        ? row.status
        : "unknown",
      reason: row.reason,
      observedAt: iso(row.observed_at),
    })),
    retirement: retirement === null ? null : {
      principalId: retirement.principal_id,
      name: retirement.name,
      at: iso(retirement.created_at),
    },
    cleanup: {
      state: host.cleanup_state,
      requestedAt: host.cleanup_requested_at
        ? iso(host.cleanup_requested_at)
        : null,
      confirmedAt: host.cleanup_confirmed_at
        ? iso(host.cleanup_confirmed_at)
        : null,
    },
    workerVersion: host.worker_version,
    serverWorkerVersion: (await currentWorkerBuild())?.version ?? null,
    workerUpdate: host.worker_update_state && host.worker_update_at
      ? {
        state: host.worker_update_state,
        targetVersion: host.worker_update_target,
        detail: host.worker_update_detail,
        reason: host.worker_update_reason,
        reportedAt: iso(host.worker_update_at),
      }
      : null,
    waitingRunNames: waitingRuns.rows.map((row) => row.title),
    signedOutAgentKeys: await signedOutAgentKeysOf(transaction, host.id),
    createdAt: iso(host.created_at),
    updatedAt: iso(host.updated_at),
    version: host.version,
    ...(repeatedDeadlines === null
      ? {}
      : { renewalDeadlines: repeatedDeadlines }),
  }) as unknown as Record<string, unknown>;
}

async function appendWorkerEvent(
  transaction: MachineTransactionClient,
  organizationId: string,
  eventType: string,
  workerHostId: string,
  resourceVersion: number,
  traceId: string,
): Promise<void> {
  await appendDomainEvent(transaction, {
    organizationId,
    eventType,
    aggregateId: workerHostId,
    aggregateVersion: resourceVersion,
    workerHostId,
    payload: { resourceId: workerHostId, resourceVersion },
    traceId,
  });
}

export async function inspectEnrollment(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const input = await parseContract(
    context,
    contractSchemas.WorkerEnrollmentInspect,
  );
  const enrollmentHash = await sha256Hex(input.enrollmentToken);
  return await withPgTransaction(options.database, async (transaction) => {
    const workflows = readinessWorkflows(transaction, options);
    const inspection = await workflows.inspectEnrollment({ enrollmentHash });
    if (inspection.state === "consumed") {
      throw new StandardError({ code: "STATE_CONFLICT" });
    }
    const projection = contractSchemas.WorkerEnrollmentInspection.parse(
      inspection as unknown as Record<string, unknown>,
    );
    return noStoreJsonResponse(projection, 200);
  }, context.req.raw.signal);
}

export async function workerEnrollmentStatus(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const enrollmentId = context.req.param("id") ?? "";
  return await machineTransaction(
    context,
    options,
    "worker:manage",
    "workerEnrollments.get",
    async (transaction, organization) => {
      const workflows = readinessWorkflows(transaction, options);
      const status = await workflows.enrollmentStatus({
        organizationId: organization,
        enrollmentId,
        now: new Date(),
      });
      let worker: Record<string, unknown> | null = null;
      const workerHostId = status.response.workerHostId as string | null;
      if (workerHostId) {
        worker = await safeWorkerProjection(transaction, workerHostId);
      }
      const failure = await transaction.query<StartupFailureColumns>(
        `select ${STARTUP_FAILURE_COLUMNS}
         from bakery.worker_enrollments
         where organization_id = $1 and id = $2`,
        [organization, enrollmentId],
      );
      const response = contractSchemas.EnrollmentStatus.parse({
        ...status.response,
        worker,
        startupFailure: failure.rows[0]
          ? startupFailureProjection(failure.rows[0])
          : null,
      });
      return jsonResponse(response, 200, false);
    },
  );
}
export async function listWorkerEnrollments(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  return await machineTransaction(
    context,
    options,
    "worker:read",
    "workerEnrollments.list",
    async (transaction, organization, principal) => {
      const binding: CursorBinding = {
        action: "workerEnrollments.list",
        organizationId: organization,
        principalId: principal.principalId,
        ordering: "createdAt:desc,id:desc",
        filters: JSON.stringify({}),
        schemaVersion: 1,
      };
      const query = parseCursorQuery(context);
      const limit = query.limit;
      const position = await decodeCursor(
        options.secret,
        query.cursor,
        binding,
      );
      const rows = await transaction.query<
        {
          id: string;
          name: string;
          os: string;
          architecture: string;
          allowed_capabilities: unknown;
          slots: number;
          expires_at: Date | string;
          consumed_at: Date | string | null;
          canceled_at: Date | string | null;
          worker_host_id: string | null;
          replacement_of_id: string | null;
          target_worker_host_id: string | null;
          version: number;
          created_at: string;
        } & StartupFailureColumns
      >(
        `select id, name, os, architecture, allowed_capabilities, slots,
                expires_at, consumed_at, canceled_at, worker_host_id,
                replacement_of_id, target_worker_host_id, version,
                ${STARTUP_FAILURE_COLUMNS},
                to_char(
                  created_at at time zone 'UTC',
                  'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
                ) as created_at
         from bakery.worker_enrollments
         where organization_id = $1
           and ($2::timestamptz is null or (created_at, id) < ($2, $3::uuid))
           and (consumed_at is not null
             or least(coalesce(canceled_at, expires_at), expires_at)
               > clock_timestamp() - ($5::integer * interval '1 second'))
         order by created_at desc, id desc
         limit $4`,
        [
          organization,
          position?.createdAt ?? null,
          position?.id ?? null,
          limit + 1,
          WORKER_ENROLLMENT_LISTED_AFTER_END_SECONDS,
        ],
      );
      const visible = rows.rows.slice(0, limit);
      const now = new Date();
      const items = visible.map((row) => ({
        enrollmentId: row.id,
        state: derivedEnrollmentState({
          consumedAt: row.consumed_at,
          canceledAt: row.canceled_at,
          expiresAt: row.expires_at,
          now,
        }),
        name: row.name,
        os: row.os,
        architecture: row.architecture,
        capabilities: Array.isArray(row.allowed_capabilities) &&
            row.allowed_capabilities.every((entry) => typeof entry === "string")
          ? row.allowed_capabilities
          : [],
        slots: row.slots,
        expiresAt: iso(row.expires_at),
        consumedAt: row.consumed_at ? iso(row.consumed_at) : null,
        canceledAt: row.canceled_at ? iso(row.canceled_at) : null,
        workerHostId: row.worker_host_id,
        replacementOfId: row.replacement_of_id,
        targetWorkerHostId: row.target_worker_host_id,
        version: row.version,
        startupFailure: startupFailureProjection(row),
      }));
      const last = visible.at(-1);
      const nextCursor = rows.rows.length > limit && last
        ? await encodeCursor(options.secret, binding, {
          createdAt: last.created_at,
          id: last.id,
        })
        : null;
      const page = contractSchemas["Page<WorkerEnrollmentSummary>"].parse({
        items,
        nextCursor,
      });
      return jsonResponse(page, 200, false);
    },
  );
}

export async function cancelWorkerEnrollment(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const enrollmentId = context.req.param("id") ?? "";
  await parseContract(context, contractSchemas.WorkerEnrollmentCancel);
  const idempotencyKey = parseIdempotencyKey(
    context.req.header("Idempotency-Key"),
  );
  const metadata = requestMetadata(context);
  return await machineTransaction(
    context,
    options,
    "worker:manage",
    "workerEnrollments.cancel",
    async (transaction, organization, principal) => {
      const workflows = readinessWorkflows(transaction, options);
      const result = await workflows.cancelEnrollment({
        organizationId: organization,
        principalId: principal.principalId,
        enrollmentId,
        idempotencyKey,
        requestDigest: enrollmentId,
        metadata,
        now: new Date(),
      });
      const response = contractSchemas.EnrollmentStatus.parse({
        ...result.response,
        worker: null,
      });
      return jsonResponse(response, 200, result.replayed);
    },
  );
}

export async function replaceWorkerEnrollment(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const enrollmentId = context.req.param("id") ?? "";
  await parseContract(context, contractSchemas.WorkerEnrollmentReplace);
  const idempotencyKey = parseIdempotencyKey(
    context.req.header("Idempotency-Key"),
  );
  const metadata = requestMetadata(context);
  const result = await machineTransaction(
    context,
    options,
    "worker:manage",
    "workerEnrollments.replace",
    async (transaction, organization, principal) => {
      const workflows = readinessWorkflows(transaction, options);
      return await workflows.replaceEnrollment({
        organizationId: organization,
        principalId: principal.principalId,
        enrollmentId,
        idempotencyKey,
        requestDigest: enrollmentId,
        metadata,
        now: new Date(),
      });
    },
  );
  const response = withLinkCommand(
    options,
    result.response,
    await readWorkerRelease(options),
  );
  return jsonResponse(response, 201, result.replayed);
}

export async function repairWorkerEnrollment(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const idempotencyKey = parseIdempotencyKey(
    context.req.header("Idempotency-Key"),
  );
  const metadata = requestMetadata(context);
  const result = await machineTransaction(
    context,
    options,
    "worker:manage",
    "workers.repairEnrollment",
    async (transaction, organization, principal) => {
      const workflows = readinessWorkflows(transaction, options);
      return await workflows.repairEnrollment({
        organizationId: organization,
        principalId: principal.principalId,
        workerHostId,
        idempotencyKey,
        requestDigest: workerHostId,
        metadata,
        now: new Date(),
      });
    },
  );
  const response = withLinkCommand(
    options,
    result.response,
    await readWorkerRelease(options),
  );
  return jsonResponse(response, 201, result.replayed);
}

export async function revokeWorker(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  parseIdempotencyKey(context.req.header("Idempotency-Key"));
  const metadata = requestMetadata(context);
  return await machineTransaction(
    context,
    options,
    "worker:manage",
    "workers.revoke",
    async (transaction, organization, principal) => {
      const hosts = await transaction.query<{ id: string; status: string }>(
        `select id, status from bakery.worker_hosts
         where organization_id = $1 and id = $2
         for update`,
        [organization, workerHostId],
      );
      const host = hosts.rows[0];
      if (!host) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      if (host.status === "revoked") {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      // Terminal for the credential generation: claims and heartbeats deny
      // immediately. The host can no longer report, online or not, so its
      // local cleanup is requested and stays unconfirmed: only host evidence
      // may ever mark it confirmed, never the act of revoking.
      const updated = await transaction.query<{ version: number }>(
        `update bakery.worker_hosts
         set status = 'revoked', desired_mode = 'revoked',
             credential_generation = credential_generation + 1,
             cleanup_state = 'unconfirmed',
             cleanup_requested_at = clock_timestamp(),
             updated_at = current_timestamp, version = version + 1
         where organization_id = $1 and id = $2
         returning version`,
        [organization, workerHostId],
      );
      const version = updated.rows[0]?.version ?? 1;
      await cancelOpenMaintenanceOnRevoke(
        transaction,
        organization,
        principal.principalId,
        workerHostId,
        metadata,
      );
      await appendWorkerEvent(
        transaction,
        organization,
        "worker.updated",
        workerHostId,
        version,
        metadata.traceId,
      );
      await transaction.query(
        `insert into bakery.audit_events (
           organization_id, principal_id, operation, resource_type,
           resource_id, outcome, request_id, trace_id, details
         ) values ($1, $2, 'workers.revoke', 'worker_host', $3,
           'succeeded', $4, $5, '{}'::jsonb)`,
        [
          organization,
          principal.principalId,
          workerHostId,
          metadata.requestId,
          metadata.traceId,
        ],
      );
      const projection = await safeWorkerProjection(transaction, workerHostId);
      const response = contractSchemas.WorkerHost.parse(projection);
      return jsonResponse(response, 200, false);
    },
  );
}

/**
 * Archives a revoked host: hides it from the default machine list while every
 * historical reference (attempts, billing, maintenance history) keeps pointing
 * at the same row. Archiving an archived host returns its archived state.
 */
export async function archiveWorker(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  parseIdempotencyKey(context.req.header("Idempotency-Key"));
  const metadata = requestMetadata(context);
  return await machineTransaction(
    context,
    options,
    "worker:manage",
    "workers.archive",
    async (transaction, organization, principal) => {
      const hosts = await transaction.query<{
        status: string;
        archived_at: Date | null;
      }>(
        `select status, archived_at from bakery.worker_hosts
         where organization_id = $1 and id = $2
         for update`,
        [organization, workerHostId],
      );
      const host = hosts.rows[0];
      if (!host) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      if (host.archived_at === null) {
        if (host.status !== "revoked") {
          throw new StandardError({
            code: "STATE_CONFLICT",
            params: { reason: "not_revoked" },
          });
        }
        const updated = await transaction.query<{ version: number }>(
          `update bakery.worker_hosts
           set archived_at = clock_timestamp(),
               updated_at = current_timestamp, version = version + 1
           where organization_id = $1 and id = $2
           returning version`,
          [organization, workerHostId],
        );
        await appendWorkerEvent(
          transaction,
          organization,
          "worker.updated",
          workerHostId,
          updated.rows[0]?.version ?? 1,
          metadata.traceId,
        );
        await transaction.query(
          `insert into bakery.audit_events (
             organization_id, principal_id, operation, resource_type,
             resource_id, outcome, request_id, trace_id, details
           ) values ($1, $2, 'workers.archive', 'worker_host', $3,
             'succeeded', $4, $5, '{}'::jsonb)`,
          [
            organization,
            principal.principalId,
            workerHostId,
            metadata.requestId,
            metadata.traceId,
          ],
        );
      }
      const projection = await safeWorkerProjection(transaction, workerHostId);
      const response = contractSchemas.WorkerHost.parse(projection);
      return jsonResponse(response, 200, host.archived_at !== null);
    },
  );
}

const WORKER_NAME_QUERY_MAX_BYTES = 200;

function parseWorkerListQuery(
  context: Context<{ Variables: AuthVariables }>,
): {
  cursor?: string;
  limit: number;
  includeArchived: boolean;
  query: string | null;
} {
  const search = new URL(context.req.url).searchParams;
  const flags = search.getAll("includeArchived");
  const flag = flags[0];
  if (
    flags.length > 1 ||
    (flag !== undefined && flag !== "true" && flag !== "false")
  ) {
    throw new StandardError({ code: "MALFORMED_REQUEST" });
  }
  const queries = search.getAll("query");
  const query = queries[0]?.trim() ?? "";
  if (
    queries.length > 1 ||
    new TextEncoder().encode(query).byteLength > WORKER_NAME_QUERY_MAX_BYTES ||
    hasAsciiControlCharacter(query)
  ) {
    throw new StandardError({ code: "MALFORMED_REQUEST" });
  }
  const cursor = search.get("cursor") ?? undefined;
  const limits = search.getAll("limit");
  if (limits.length > 1) throw new StandardError({ code: "MALFORMED_REQUEST" });
  const limit = parsePageLimit(limits[0]);
  return {
    ...(cursor === undefined ? {} : { cursor }),
    limit,
    includeArchived: flag === "true",
    query: query === "" ? null : query,
  };
}

export async function listWorkers(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  return await machineTransaction(
    context,
    options,
    "worker:read",
    "workers.list",
    async (transaction, organization, principal) => {
      const query = parseWorkerListQuery(context);
      const binding: CursorBinding = {
        action: "workers.list",
        organizationId: organization,
        principalId: principal.principalId,
        ordering: "createdAt:asc,id:asc",
        filters: JSON.stringify({
          includeArchived: query.includeArchived,
          query: query.query,
        }),
        schemaVersion: 1,
      };
      const limit = query.limit;
      const position = await decodeCursor(
        options.secret,
        query.cursor,
        binding,
      );
      // Archived hosts are hidden unless the caller asks for them; the
      // cursor is bound to that choice so a page cannot switch views.
      const rows = await transaction.query<{ id: string; created_at: Date }>(
        `select id, created_at from bakery.worker_hosts
         where organization_id = $1
           and ($5::boolean or archived_at is null)
           and ($6::text is null or name ilike $6 escape '\\')
           and ($2::timestamptz is null
             or (date_trunc('milliseconds', created_at), id) > ($2, $3::uuid))
         order by date_trunc('milliseconds', created_at) asc, id asc
         limit $4`,
        [
          organization,
          position?.createdAt ?? null,
          position?.id ?? null,
          limit + 1,
          query.includeArchived,
          query.query === null ? null : `%${escapeIlikePattern(query.query)}%`,
        ],
      );
      const visible = rows.rows.slice(0, limit);
      const items = [];
      for (const row of visible) {
        const projection = await safeWorkerProjection(transaction, row.id);
        if (projection) items.push(projection);
      }
      const last = visible.at(-1);
      const nextCursor = rows.rows.length > limit && last
        ? await encodeCursor(options.secret, binding, {
          createdAt: last.created_at.toISOString(),
          id: last.id,
        })
        : null;
      const page = contractSchemas["Page<WorkerHost>"].parse({
        items,
        nextCursor,
      });
      return jsonResponse(page, 200, false);
    },
  );
}
export async function dispatchBlockers(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  return await machineTransaction(
    context,
    options,
    "worker:read",
    "machines.dispatchBlockers",
    async (transaction, organization) => {
      const hosts = await transaction.query<{
        credential_generation: number;
        inventory_revision: number;
        status: string;
        desired_mode: string;
        last_heartbeat_at: Date | null;
        now: Date;
      }>(
        `select credential_generation, inventory_revision, status,
                desired_mode, last_heartbeat_at,
                clock_timestamp() as now
         from bakery.worker_hosts
         where organization_id = $1 and id = $2
         for update`,
        [organization, workerHostId],
      );
      const host = hosts.rows[0];
      if (!host) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      const checks = await transaction.query<{
        check_id: string;
        status: string;
        reason: string | null;
        host_generation: number;
        inventory_revision: number;
        expires_at: Date | string;
      }>(
        `select check_id, status, reason, host_generation,
                inventory_revision, expires_at
         from bakery.worker_checks
         where organization_id = $1 and worker_host_id = $2
         order by check_id asc, id asc`,
        [organization, workerHostId],
      );
      const connectivity = connectivityState(host.last_heartbeat_at, host.now);
      const projection = dispatchGate({
        now: host.now,
        agents: await loadHostAgentStates(transaction, workerHostId),
        connectivity,
        status: host.status,
        desiredMode: host.desired_mode,
        credentialGeneration: host.credential_generation,
        inventoryRevision: host.inventory_revision,
        checks: checks.rows.map((row) => ({
          checkId: row.check_id,
          componentKey: null,
          status: row.status,
          reason: row.reason,
          hostGeneration: row.host_generation,
          inventoryRevision: row.inventory_revision,
          expiresAt: row.expires_at,
        })),
      });
      const meteredModelReady = projection.blockedCapabilities.includes(
        "model",
      ) &&
        meteredModelWorkOnly(
          projection,
          await hostHoldsModelKey(transaction, organization, workerHostId),
        );
      const toolBlockers = toolVersionBlockers(
        await loadRepositoryToolRequirements(transaction, organization),
        await loadReportedToolVersions(transaction, workerHostId),
      );
      const response = contractSchemas.DispatchBlockers.parse({
        workerHostId,
        ...projection,
        failedChecks: [...projection.failedChecks, ...toolBlockers],
        connectivity,
        credentialGeneration: host.credential_generation,
        inventoryRevision: host.inventory_revision,
        meteredModelReady,
      });
      return jsonResponse(response, 200, false);
    },
  );
}

export async function getWorker(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  return await machineTransaction(
    context,
    options,
    "worker:read",
    "workers.get",
    async (transaction, organization) => {
      const hosts = await transaction.query<{ id: string }>(
        `select id from bakery.worker_hosts
         where organization_id = $1 and id = $2`,
        [organization, workerHostId],
      );
      if (hosts.rows.length === 0) {
        throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      }
      const projection = await safeWorkerProjection(transaction, workerHostId);
      const response = contractSchemas.WorkerHost.parse(projection);
      return jsonResponse(response, 200, false);
    },
  );
}

export function resolveWorkerDesiredMode(
  input: { status?: string | undefined; desiredMode?: string | undefined },
  hostStatus: string,
): string | undefined {
  if (input.status !== undefined && input.desiredMode !== undefined) {
    throw new StandardError({ code: "UNPROCESSABLE" });
  }
  const desiredMode = input.desiredMode ??
    (input.status === undefined
      ? undefined
      : WORKER_UPDATE_STATUS_DESIRED_MODE[input.status] ?? "accepting");
  if (
    desiredMode !== undefined && hostStatus === "revoked" &&
    desiredMode !== "revoked"
  ) {
    throw new StandardError({ code: "STATE_CONFLICT" });
  }
  return desiredMode;
}

export async function updateWorker(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const input = await parseContract(context, contractSchemas.WorkerUpdate);
  const idempotencyKey = parseIdempotencyKey(
    context.req.header("Idempotency-Key"),
  );
  const expectedVersion = parseStrongIfMatch(context.req.header("If-Match"));
  const metadata = requestMetadata(context);
  return await machineTransaction(
    context,
    options,
    "worker:manage",
    "workers.update",
    async (transaction, organization, principal) =>
      await replayedJsonCommand(context, {
        transaction,
        organizationId: organization,
        principalId: principal.principalId,
        operation: "workers.update",
        target: workerHostId,
        idempotencyKey,
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
        input,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
      }, async () => {
        const hosts = await transaction.query<{
          id: string;
          version: number;
          status: string;
        }>(
          `select id, version, status from bakery.worker_hosts
         where organization_id = $1 and id = $2
         for update`,
          [organization, workerHostId],
        );
        const host = hosts.rows[0];
        if (!host) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
        if (expectedVersion !== undefined && expectedVersion !== host.version) {
          throw new StandardError({ code: "PRECONDITION_FAILED" });
        }
        const desiredMode = resolveWorkerDesiredMode(input, host.status);
        if (desiredMode !== undefined) {
          await transaction.query(
            `update bakery.worker_hosts
           set desired_mode = $3, updated_at = current_timestamp,
               version = version + 1
           where organization_id = $1 and id = $2`,
            [organization, workerHostId, desiredMode],
          );
        }
        if (input.slots !== undefined) {
          if (input.slots < 1 || input.slots > 100) {
            throw new StandardError({ code: "UNPROCESSABLE" });
          }
          await transaction.query(
            `update bakery.worker_hosts
           set slots = $3, updated_at = current_timestamp,
               version = version + 1
           where organization_id = $1 and id = $2`,
            [organization, workerHostId, input.slots],
          );
        }
        const projection = await safeWorkerProjection(
          transaction,
          workerHostId,
        );
        const response = contractSchemas.WorkerHost.parse(projection);
        await appendWorkerEvent(
          transaction,
          organization,
          "worker.updated",
          workerHostId,
          response.version,
          metadata.traceId,
        );
        await transaction.query(
          `insert into bakery.audit_events (
           organization_id, principal_id, operation, resource_type,
           resource_id, outcome, request_id, trace_id, details
         ) values ($1, $2, 'workers.update', 'worker_host', $3,
           'succeeded', $4, $5, '{}'::jsonb)`,
          [
            organization,
            principal.principalId,
            workerHostId,
            metadata.requestId,
            metadata.traceId,
          ],
        );
        return response;
      }),
  );
}

export async function listWorkerComponents(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  return await machineTransaction(
    context,
    options,
    "worker:read",
    "workerComponents.list",
    async (transaction, organization, principal) => {
      const binding: CursorBinding = {
        action: "workerComponents.list",
        organizationId: organization,
        principalId: principal.principalId,
        ordering: "observedAt:asc,id:asc",
        filters: JSON.stringify({ workerHostId }),
        schemaVersion: 1,
      };
      const { cursor, limit } = parseCursorQuery(context);
      const hosts = await transaction.query<{ id: string }>(
        `select id from bakery.worker_hosts
         where organization_id = $1 and id = $2`,
        [organization, workerHostId],
      );
      if (hosts.rows.length === 0) {
        throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      }
      const position = await decodeCursor(options.secret, cursor, binding);
      const rows = await transaction.query<
        Record<string, unknown> & {
          observed_at: Date;
          id: string;
        }
      >(
        `select id, component_key as "componentKey", kind,
                actual_version as "actualVersion", actual_digest as "actualDigest",
                install_owner as "installOwner", adapter_version as "adapterVersion",
                available_version as "availableVersion", channel, observed_at,
                maintenance_support as "maintenanceSupport",
                agent_key as "agentKey", sign_in_state as "signIn", support,
                supported_range as "supportedRange",
                detection_trigger as "detectionTrigger", source,
                feature_steering as "featureSteering",
                feature_tool_gateway as "featureToolGateway",
                feature_usage as "featureUsage"
         from bakery.worker_components
         where organization_id = $1 and worker_host_id = $2
           and ($3::timestamptz is null or (observed_at, id) > ($3, $4::uuid))
         order by observed_at asc, id asc
         limit $5`,
        [
          organization,
          workerHostId,
          position?.createdAt ?? null,
          position?.id ?? null,
          limit + 1,
        ],
      );
      const visible = rows.rows.slice(0, limit);
      const items = visible.map(({ observed_at, ...component }) =>
        contractSchemas.WorkerComponent.parse({
          ...component,
          paymentMethods: paymentMethodsOf(String(component.componentKey)),
          observedAt: iso(observed_at),
        })
      );
      const last = visible.at(-1);
      const nextCursor = rows.rows.length > limit && last
        ? await encodeCursor(options.secret, binding, {
          createdAt: last.observed_at.toISOString(),
          id: last.id,
        })
        : null;
      const page = contractSchemas["Page<WorkerComponent>"].parse({
        items,
        nextCursor,
      });
      return jsonResponse(page, 200, false);
    },
  );
}

export async function reportInventory(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const input = await parseContract(
    context,
    contractSchemas.WorkerInventoryReport,
  );
  const metadata = requestMetadata(context);
  const result = await workerTransaction(
    options.database,
    context.req.raw.headers,
    async (transaction, identity) => {
      const workflows = readinessWorkflows(transaction, options);
      return await workflows.reportInventory({
        identity: {
          tokenHash: identity.tokenHash,
          host: {
            id: identity.host.id,
            organizationId: identity.host.organization_id,
            principalId: identity.host.principal_id,
            capabilities: identity.host.capabilities,
            slots: identity.host.slots,
            status: identity.host.status,
            desiredMode: identity.host.desired_mode,
            credentialGeneration: identity.host.credential_generation,
            inventoryRevision: identity.host.inventory_revision,
            readinessRevision: identity.host.readiness_revision,
          },
        },
        input: input as never,
        metadata,
        now: new Date(),
      });
    },
  );
  const response = contractSchemas.WorkerInventoryReceipt.parse(
    result.response,
  );
  return jsonResponse(response, 200, result.replayed);
}
