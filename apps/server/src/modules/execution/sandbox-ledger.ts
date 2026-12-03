import { randomUUID } from "node:crypto";
import type { Inngest } from "inngest";
import type { SecretsKeyConfig } from "@bakery/config";
import {
  type ExecutionEnvironmentDescriptor,
  type ExecutionEnvironmentFailure,
  type ExecutionEnvironmentSource,
  type SandboxEnvironmentRecord,
  SandboxEnvironmentRecordSchema,
  type SandboxStopReason,
} from "@bakery/contracts/execution-environments";
import { StandardError } from "@bakery/contracts/http";
import type { PgDatabase } from "../../platform/database.ts";
import {
  ExecutionEnvironmentError,
  executionEnvironmentError,
  type ExecutionEnvironmentPort,
  type ExecutionProviderIdentity,
} from "../../platform/execution-environments/port.ts";
import {
  type ExecutionProviderAudience,
  executionProviderForSlug,
} from "../../platform/execution-environments/registry.ts";
import {
  openInstallationSecret,
  type SecretQueryable,
} from "../secrets/installation-secrets.ts";

export type SandboxPortRequest = Readonly<{
  sandboxProviderId: string;
  credentialStamp: string | null;
  provider: string;
  region: string | null;
  apiKey: string | null;
}>;

export type SandboxPortResolver = (
  request: SandboxPortRequest,
) => ExecutionEnvironmentPort | undefined;

export type SandboxDependencies = Readonly<{
  audience: ExecutionProviderAudience;
  ports: SandboxPortResolver;
  secretsKey: SecretsKeyConfig | undefined;
  now?: () => Date;
  providerTimeoutMs?: number;
}>;

export const SANDBOX_REAP_BATCH = 100;
const SANDBOX_CREATE_TIMEOUT_MS = 120_000;
export const SANDBOX_DESTROY_TIMEOUT_MS = 30_000;
const SANDBOX_REAPER_FUNCTION_ID = "bakery-execution-sandbox-reaper";
const UNREACHED_ENVIRONMENT_CODES = new Set([
  "environment_not_found",
  "environment_destroyed",
]);

export function registrySandboxDependencies(
  secretsKey: SecretsKeyConfig | undefined,
  audience: ExecutionProviderAudience = "deployed",
): SandboxDependencies {
  return {
    audience,
    ports: createRegistrySandboxPortResolver(audience),
    secretsKey,
  };
}

export function createRegistrySandboxPortResolver(
  audience: ExecutionProviderAudience = "deployed",
): SandboxPortResolver {
  const ports = new Map<
    string,
    { savedAs: string; port: ExecutionEnvironmentPort }
  >();
  return (request) => {
    const savedAs = JSON.stringify([
      request.provider,
      request.region,
      request.credentialStamp,
    ]);
    const cached = ports.get(request.sandboxProviderId);
    if (cached?.savedAs === savedAs) return cached.port;
    const entry = executionProviderForSlug(request.provider, audience);
    if (entry === undefined) return undefined;
    const port = entry.createPort({
      apiKey: request.apiKey,
      region: request.region,
    });
    ports.set(request.sandboxProviderId, { savedAs, port });
    return port;
  };
}

export function sandboxProviderIdentity(
  slug: string,
): ExecutionProviderIdentity {
  return executionProviderForSlug(slug, "local_development")?.identity ??
    { slug, name: slug };
}

export type SandboxProviderSettingsRow = {
  id: string;
  organization_id: string;
  provider: string;
  region: string | null;
  time_limit_hours: number;
  spend_cap_usd_cents: number;
  status: string;
  secret_id: string | null;
  credential_stamp: string | null;
};

export async function readSandboxProviderSettings(
  query: SecretQueryable,
  organizationId: string,
  id: string,
): Promise<SandboxProviderSettingsRow | undefined> {
  const result = await query.query<SandboxProviderSettingsRow>(
    `select id, organization_id, provider, region, time_limit_hours,
            spend_cap_usd_cents, status, secret_id,
            credential_updated_at::text as credential_stamp
       from bakery.sandbox_providers
      where organization_id = $1 and id = $2`,
    [organizationId, id],
  );
  return result.rows[0];
}

export async function sandboxPortFor(
  query: SecretQueryable,
  dependencies: SandboxDependencies,
  settings: SandboxProviderSettingsRow,
): Promise<ExecutionEnvironmentPort> {
  const identity = sandboxProviderIdentity(settings.provider);
  let apiKey: string | null = null;
  if (settings.secret_id !== null) {
    try {
      apiKey = await openInstallationSecret(
        query,
        dependencies.secretsKey,
        settings.secret_id,
      );
    } catch {
      throw executionEnvironmentError(
        identity,
        "credentials_rejected",
        "Bakery could not read the saved API key.",
      );
    }
  }
  const port = dependencies.ports({
    sandboxProviderId: settings.id,
    credentialStamp: settings.credential_stamp,
    provider: settings.provider,
    region: settings.region,
    apiKey,
  });
  if (port === undefined) {
    throw executionEnvironmentError(
      identity,
      "provider_unavailable",
      "this server has no adapter for the provider.",
    );
  }
  return port;
}

export function executionFailureOf(
  error: unknown,
  identity: ExecutionProviderIdentity,
): ExecutionEnvironmentFailure {
  if (error instanceof ExecutionEnvironmentError) return error.failure;
  return executionEnvironmentError(
    identity,
    "provider_unavailable",
    "the provider failed without saying why.",
  ).failure;
}

export function sandboxFailureMessage(
  failure: ExecutionEnvironmentFailure,
): string {
  return `${failure.message} ${failure.fix}`;
}

export type SandboxStopCandidate = Readonly<{
  state: SandboxEnvironmentRecord["state"];
  deadlineAt: Date;
  spendUsdCents: number;
  spendCapUsdCents: number;
  stopReason: SandboxStopReason | null;
}>;

export function sandboxStopReason(
  candidate: SandboxStopCandidate,
  now: Date,
): SandboxStopReason | null {
  if (candidate.state === "destroyed") return null;
  if (candidate.stopReason !== null) return candidate.stopReason;
  if (candidate.spendUsdCents >= candidate.spendCapUsdCents) {
    return "spend_cap";
  }
  if (now.getTime() >= candidate.deadlineAt.getTime()) return "time_limit";
  return null;
}

export function sandboxStopMessage(
  providerName: string,
  reason: Exclude<SandboxStopReason, "start_failed">,
): string {
  switch (reason) {
    case "time_limit":
      return `Bakery stopped the ${providerName} sandbox: it reached its time limit.`;
    case "spend_cap":
      return `Bakery stopped the ${providerName} sandbox: it reached its spend cap.`;
    case "finished":
      return `Bakery stopped the ${providerName} sandbox: its work finished.`;
  }
}

const ISO = (column: string) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const RECORD_COLUMNS =
  `id, organization_id, owner_principal_id, task_id, run_id,
  sandbox_provider_id, provider, provider_environment_id,
  ${ISO("started_at")} as started_at, ${ISO("deadline_at")} as deadline_at,
  spend_cap_usd_cents, spend_usd_cents, state, stop_reason, stop_message`;

type RecordRow = {
  id: string;
  organization_id: string;
  owner_principal_id: string;
  task_id: string | null;
  run_id: string | null;
  sandbox_provider_id: string;
  provider: string;
  provider_environment_id: string | null;
  started_at: string;
  deadline_at: string;
  spend_cap_usd_cents: number;
  spend_usd_cents: number;
  state: string;
  stop_reason: string | null;
  stop_message: string | null;
};

function recordOf(row: RecordRow): SandboxEnvironmentRecord {
  return SandboxEnvironmentRecordSchema.parse({
    id: row.id,
    organizationId: row.organization_id,
    ownerPrincipalId: row.owner_principal_id,
    taskId: row.task_id,
    runId: row.run_id,
    sandboxProviderId: row.sandbox_provider_id,
    provider: row.provider,
    providerEnvironmentId: row.provider_environment_id,
    startedAt: row.started_at,
    deadlineAt: row.deadline_at,
    spendCapUsdCents: row.spend_cap_usd_cents,
    spendUsdCents: row.spend_usd_cents,
    state: row.state,
    stopReason: row.stop_reason,
    stopMessage: row.stop_message,
  });
}

export async function readSandboxEnvironment(
  query: SecretQueryable,
  organizationId: string,
  id: string,
): Promise<SandboxEnvironmentRecord | undefined> {
  const result = await query.query<RecordRow>(
    `select ${RECORD_COLUMNS} from bakery.sandbox_environments
      where organization_id = $1 and id = $2`,
    [organizationId, id],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : recordOf(row);
}

export type SandboxEnvironmentPage = {
  items: SandboxEnvironmentRecord[];
  next: { startedAt: string; id: string } | null;
};

export async function listTaskSandboxEnvironments(
  query: SecretQueryable,
  input: Readonly<{
    organizationId: string;
    taskId: string;
    after?: { startedAt: string; id: string } | null;
    limit?: number;
  }>,
): Promise<SandboxEnvironmentPage> {
  const limit = input.limit ?? 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("SANDBOX_PAGE_LIMIT_INVALID");
  }
  const result = await query.query<RecordRow>(
    `select ${RECORD_COLUMNS} from bakery.sandbox_environments
      where organization_id = $1 and task_id = $2
        and ($3::timestamptz is null
          or (started_at, id) > ($3::timestamptz, $4::uuid))
      order by started_at, id
      limit $5`,
    [
      input.organizationId,
      input.taskId,
      input.after?.startedAt ?? null,
      input.after?.id ?? null,
      limit + 1,
    ],
  );
  const items = result.rows.slice(0, limit).map(recordOf);
  const last = items.at(-1);
  return {
    items,
    next: result.rows.length > limit && last !== undefined
      ? { startedAt: last.startedAt, id: last.id }
      : null,
  };
}

export type SandboxStartInput = Readonly<{
  organizationId: string;
  principalId: string;
  taskId: string;
  runId?: string | null;
  sandboxProviderId: string;
  source: ExecutionEnvironmentSource;
}>;

export type SandboxStartResult =
  | {
    ok: true;
    record: SandboxEnvironmentRecord;
    descriptor: ExecutionEnvironmentDescriptor;
  }
  | {
    ok: false;
    record: SandboxEnvironmentRecord;
    failure: ExecutionEnvironmentFailure;
  };

export type TrackedSandboxRequest = Readonly<{
  settings: SandboxProviderSettingsRow;
  principalId: string;
  taskId: string | null;
  runId: string | null;
  source: ExecutionEnvironmentSource;
  timeLimitSeconds: number;
  spendCapUsdCents: number;
  createTimeoutMs: number;
}>;

export const SANDBOX_CONNECTION_TEST_TASK = "connection-test";

class SandboxCallTimeout extends Error {
  override readonly name = "SandboxCallTimeout";
}

function withinTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SandboxCallTimeout()), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function timedOutFailure(
  identity: ExecutionProviderIdentity,
  action: "start" | "destroy",
  ms: number,
): ExecutionEnvironmentFailure {
  return executionEnvironmentError(
    identity,
    "provider_unavailable",
    `it did not ${action} the sandbox within ${Math.ceil(ms / 1000)} seconds.`,
  ).failure;
}

function stoppedWhileStarting(
  identity: ExecutionProviderIdentity,
  destroyed: boolean,
): ExecutionEnvironmentFailure {
  if (destroyed) {
    return executionEnvironmentError(
      identity,
      "environment_destroyed",
      "Bakery stopped this sandbox while it was still starting.",
    ).failure;
  }
  return {
    ...executionEnvironmentError(
      identity,
      "provider_unavailable",
      "Bakery stopped this sandbox while it was still starting, and could not destroy it yet.",
    ).failure,
    fix:
      "Bakery will keep trying. Check the provider for a sandbox that is still running.",
  };
}

async function markKeyRejected(
  database: Pick<PgDatabase, "query">,
  settings: SandboxProviderSettingsRow,
): Promise<void> {
  await database.query(
    `update bakery.sandbox_providers
        set status = 'key_rejected', updated_at = now()
      where organization_id = $1 and id = $2
        and credential_updated_at::text is not distinct from $3
        and region is not distinct from $4`,
    [
      settings.organization_id,
      settings.id,
      settings.credential_stamp,
      settings.region,
    ],
  );
}

async function recordStartFailure(
  database: Pick<PgDatabase, "query">,
  organizationId: string,
  id: string,
  failure: ExecutionEnvironmentFailure,
): Promise<SandboxEnvironmentRecord> {
  const result = await database.query<RecordRow>(
    `update bakery.sandbox_environments
        set state = 'destroyed', stop_reason = 'start_failed',
            stop_message = $3, stop_decided_at = now(), destroyed_at = now(),
            updated_at = now()
      where organization_id = $1 and id = $2
      returning ${RECORD_COLUMNS}`,
    [organizationId, id, sandboxFailureMessage(failure)],
  );
  return recordOf(result.rows[0]);
}

async function recordStartAbandoned(
  database: Pick<PgDatabase, "query">,
  organizationId: string,
  id: string,
  failure: ExecutionEnvironmentFailure,
): Promise<SandboxEnvironmentRecord> {
  const result = await database.query<RecordRow>(
    `update bakery.sandbox_environments
        set stop_reason = coalesce(stop_reason, 'start_failed'),
            stop_message = coalesce(stop_message, $3),
            stop_decided_at = coalesce(stop_decided_at, now()),
            updated_at = now()
      where organization_id = $1 and id = $2
      returning ${RECORD_COLUMNS}`,
    [organizationId, id, sandboxFailureMessage(failure)],
  );
  return recordOf(result.rows[0]);
}

async function recordProviderReference(
  database: Pick<PgDatabase, "query">,
  organizationId: string,
  id: string,
  providerEnvironmentId: string,
): Promise<RecordRow> {
  const result = await database.query<RecordRow>(
    `update bakery.sandbox_environments
        set provider_environment_id = $3, updated_at = now()
      where organization_id = $1 and id = $2
      returning ${RECORD_COLUMNS}`,
    [organizationId, id, providerEnvironmentId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error("SANDBOX_RECORD_MISSING");
  return row;
}

async function settleLateStart(
  database: Pick<PgDatabase, "query">,
  dependencies: SandboxDependencies,
  port: ExecutionEnvironmentPort,
  organizationId: string,
  id: string,
  creating: Promise<ExecutionEnvironmentDescriptor>,
): Promise<void> {
  let descriptor: ExecutionEnvironmentDescriptor;
  try {
    descriptor = await creating;
  } catch (error) {
    await recordStartFailure(
      database,
      organizationId,
      id,
      executionFailureOf(error, port.provider),
    );
    return;
  }
  let row: RecordRow;
  try {
    row = await recordProviderReference(
      database,
      organizationId,
      id,
      descriptor.environmentId,
    );
  } catch (error) {
    await port.destroy(descriptor.environmentId);
    throw error;
  }
  await destroyAndRecord(database, dependencies, row);
}

export async function createTrackedSandbox(
  database: Pick<PgDatabase, "query">,
  dependencies: SandboxDependencies,
  request: TrackedSandboxRequest,
): Promise<SandboxStartResult> {
  const { settings } = request;
  const organizationId = settings.organization_id;
  const identity = sandboxProviderIdentity(settings.provider);
  const now = dependencies.now?.() ?? new Date();
  const deadline = new Date(now.getTime() + request.timeLimitSeconds * 1000);
  const id = randomUUID();
  await database.query(
    `insert into bakery.sandbox_environments (
       id, organization_id, sandbox_provider_id, owner_principal_id, task_id,
       run_id, provider, started_at, deadline_at, spend_cap_usd_cents
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      organizationId,
      settings.id,
      request.principalId,
      request.taskId,
      request.runId,
      settings.provider,
      now,
      deadline,
      request.spendCapUsdCents,
    ],
  );
  const refused = async (failure: ExecutionEnvironmentFailure) => ({
    ok: false as const,
    record: await recordStartFailure(database, organizationId, id, failure),
    failure,
  });
  let port: ExecutionEnvironmentPort;
  let creating: Promise<ExecutionEnvironmentDescriptor>;
  try {
    port = await sandboxPortFor(database, dependencies, settings);
    creating = port.create({
      ownership: {
        organizationId,
        ownerId: request.principalId,
        taskId: request.taskId ?? SANDBOX_CONNECTION_TEST_TASK,
      },
      source: request.source,
      limits: {
        timeLimitSeconds: request.timeLimitSeconds,
        spendCapUsdCents: request.spendCapUsdCents,
      },
    });
  } catch (error) {
    return await refused(executionFailureOf(error, identity));
  }
  let descriptor: ExecutionEnvironmentDescriptor;
  try {
    descriptor = await withinTimeout(creating, request.createTimeoutMs);
  } catch (error) {
    if (!(error instanceof SandboxCallTimeout)) {
      return await refused(executionFailureOf(error, identity));
    }
    const failure = timedOutFailure(identity, "start", request.createTimeoutMs);
    const record = await recordStartAbandoned(
      database,
      organizationId,
      id,
      failure,
    );
    settleLateStart(
      database,
      dependencies,
      port,
      organizationId,
      id,
      creating,
    ).catch(() => undefined);
    return { ok: false, record, failure };
  }
  let row: RecordRow;
  try {
    row = await recordProviderReference(
      database,
      organizationId,
      id,
      descriptor.environmentId,
    );
  } catch (error) {
    await port.destroy(descriptor.environmentId).catch(() => undefined);
    throw error;
  }
  if (row.stop_reason === null) {
    return { ok: true, record: recordOf(row), descriptor };
  }
  const removal = await destroyAndRecord(database, dependencies, row);
  const record = await readSandboxEnvironment(database, organizationId, id);
  return {
    ok: false,
    record: record ?? recordOf(row),
    failure: stoppedWhileStarting(identity, removal.destroyed),
  };
}

export async function startSandboxEnvironment(
  database: Pick<PgDatabase, "query">,
  dependencies: SandboxDependencies,
  input: SandboxStartInput,
): Promise<SandboxStartResult> {
  const settings = await readSandboxProviderSettings(
    database,
    input.organizationId,
    input.sandboxProviderId,
  );
  if (settings === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const result = await createTrackedSandbox(database, dependencies, {
    settings,
    principalId: input.principalId,
    taskId: input.taskId,
    runId: input.runId ?? null,
    source: input.source,
    timeLimitSeconds: settings.time_limit_hours * 60 * 60,
    spendCapUsdCents: settings.spend_cap_usd_cents,
    createTimeoutMs: dependencies.providerTimeoutMs ??
      SANDBOX_CREATE_TIMEOUT_MS,
  });
  if (result.ok) {
    await database.query(
      `update bakery.sandbox_providers set last_used_at = now()
        where organization_id = $1 and id = $2`,
      [input.organizationId, settings.id],
    );
  } else if (result.failure.code === "credentials_rejected") {
    await markKeyRejected(database, settings);
  }
  return result;
}

export async function recordSandboxSpend(
  database: Pick<PgDatabase, "query">,
  input: Readonly<{
    organizationId: string;
    id: string;
    spendUsdCents: number;
  }>,
): Promise<void> {
  if (!Number.isSafeInteger(input.spendUsdCents) || input.spendUsdCents < 0) {
    throw new Error("SANDBOX_SPEND_INVALID");
  }
  await database.query(
    `update bakery.sandbox_environments
        set spend_usd_cents = greatest(spend_usd_cents, $3), updated_at = now()
      where organization_id = $1 and id = $2 and state <> 'destroyed'`,
    [input.organizationId, input.id, input.spendUsdCents],
  );
}

export async function finishSandboxEnvironment(
  database: Pick<PgDatabase, "query">,
  input: Readonly<{ organizationId: string; id: string }>,
): Promise<void> {
  const found = await database.query<{ provider: string }>(
    `select provider from bakery.sandbox_environments
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.id],
  );
  const provider = found.rows[0]?.provider;
  if (provider === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  await database.query(
    `update bakery.sandbox_environments
        set stop_reason = 'finished', stop_message = $3,
            stop_decided_at = now(), updated_at = now()
      where organization_id = $1 and id = $2 and state <> 'destroyed'
        and stop_reason is null`,
    [
      input.organizationId,
      input.id,
      sandboxStopMessage(sandboxProviderIdentity(provider).name, "finished"),
    ],
  );
}

export type SandboxReapResult = {
  stopped: number;
  destroyed: number;
  failed: number;
};

type CandidateRow = {
  id: string;
  organization_id: string;
  sandbox_provider_id: string;
  provider: string;
  provider_environment_id: string | null;
  state: SandboxEnvironmentRecord["state"];
  deadline_at: Date;
  spend_usd_cents: number;
  spend_cap_usd_cents: number;
  stop_reason: SandboxStopReason | null;
};

type DestroyTarget = Pick<
  CandidateRow,
  | "id"
  | "organization_id"
  | "sandbox_provider_id"
  | "provider"
  | "provider_environment_id"
>;

async function destroyThroughProvider(
  database: Pick<PgDatabase, "query">,
  dependencies: SandboxDependencies,
  row: DestroyTarget,
): Promise<void> {
  const identity = sandboxProviderIdentity(row.provider);
  if (row.provider_environment_id === null) {
    throw new ExecutionEnvironmentError({
      ...executionEnvironmentError(
        identity,
        "provider_unavailable",
        "Bakery never received this sandbox's ID, so it cannot confirm that it stopped.",
      ).failure,
      fix: "Check the provider for a sandbox that is still running.",
    });
  }
  const settings = await readSandboxProviderSettings(
    database,
    row.organization_id,
    row.sandbox_provider_id,
  );
  if (settings === undefined) {
    throw new Error("SANDBOX_PROVIDER_SETTINGS_MISSING");
  }
  const port = await sandboxPortFor(database, dependencies, settings);
  const timeoutMs = dependencies.providerTimeoutMs ??
    SANDBOX_DESTROY_TIMEOUT_MS;
  try {
    await withinTimeout(port.destroy(row.provider_environment_id), timeoutMs);
  } catch (error) {
    if (error instanceof SandboxCallTimeout) {
      throw new ExecutionEnvironmentError(
        timedOutFailure(identity, "destroy", timeoutMs),
      );
    }
    if (
      error instanceof ExecutionEnvironmentError &&
      UNREACHED_ENVIRONMENT_CODES.has(error.code)
    ) return;
    throw error;
  }
}

function destroyErrorText(error: unknown, provider: string): string {
  if (error instanceof ExecutionEnvironmentError) {
    return sandboxFailureMessage(error.failure);
  }
  return `${
    sandboxProviderIdentity(provider).name
  }: the sandbox could not be destroyed.`;
}

async function destroyAndRecord(
  database: Pick<PgDatabase, "query">,
  dependencies: SandboxDependencies,
  row: DestroyTarget,
): Promise<{ destroyed: boolean; error: string | null }> {
  const now = dependencies.now?.() ?? new Date();
  try {
    await destroyThroughProvider(database, dependencies, row);
  } catch (error) {
    const text = destroyErrorText(error, row.provider);
    await database.query(
      `update bakery.sandbox_environments
          set destroy_attempts = destroy_attempts + 1,
              destroy_attempted_at = $4, last_destroy_error = $3,
              updated_at = now()
        where organization_id = $1 and id = $2 and state <> 'destroyed'`,
      [row.organization_id, row.id, text, now],
    );
    return { destroyed: false, error: text };
  }
  await database.query(
    `update bakery.sandbox_environments
        set state = 'destroyed', destroyed_at = now(),
            last_destroy_error = null, updated_at = now()
      where organization_id = $1 and id = $2 and state <> 'destroyed'`,
    [row.organization_id, row.id],
  );
  return { destroyed: true, error: null };
}

export async function closeSandboxEnvironment(
  database: Pick<PgDatabase, "query">,
  dependencies: SandboxDependencies,
  record: SandboxEnvironmentRecord,
): Promise<{ destroyed: boolean; error: string | null }> {
  await finishSandboxEnvironment(database, {
    organizationId: record.organizationId,
    id: record.id,
  });
  return await destroyAndRecord(database, dependencies, {
    id: record.id,
    organization_id: record.organizationId,
    sandbox_provider_id: record.sandboxProviderId,
    provider: record.provider,
    provider_environment_id: record.providerEnvironmentId,
  });
}

export async function reapSandboxEnvironments(
  database: Pick<PgDatabase, "query">,
  dependencies: SandboxDependencies,
  limit = SANDBOX_REAP_BATCH,
): Promise<SandboxReapResult> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error("SANDBOX_REAP_LIMIT_INVALID");
  }
  const now = dependencies.now?.() ?? new Date();
  const candidates = await database.query<CandidateRow>(
    `select id, organization_id, sandbox_provider_id, provider,
            provider_environment_id, state, deadline_at, spend_usd_cents,
            spend_cap_usd_cents, stop_reason
       from bakery.sandbox_environments
      where state <> 'destroyed'
        and (stop_reason is not null or deadline_at <= $2
          or spend_usd_cents >= spend_cap_usd_cents)
      order by destroy_attempted_at nulls first, deadline_at, id
      limit $1`,
    [limit, now],
  );
  const result: SandboxReapResult = { stopped: 0, destroyed: 0, failed: 0 };
  for (const row of candidates.rows) {
    const reason = sandboxStopReason({
      state: row.state,
      deadlineAt: new Date(row.deadline_at),
      spendUsdCents: row.spend_usd_cents,
      spendCapUsdCents: row.spend_cap_usd_cents,
      stopReason: row.stop_reason,
    }, now);
    if (reason === null) continue;
    if (row.stop_reason === null) {
      const claimed = await database.query(
        `update bakery.sandbox_environments
            set stop_reason = $3, stop_message = $4, stop_decided_at = now(),
                updated_at = now()
          where organization_id = $1 and id = $2 and state <> 'destroyed'
            and stop_reason is null`,
        [
          row.organization_id,
          row.id,
          reason,
          reason === "start_failed" ? null : sandboxStopMessage(
            sandboxProviderIdentity(row.provider).name,
            reason,
          ),
        ],
      );
      if (claimed.rowCount === 0) continue;
      result.stopped += 1;
    }
    const outcome = await destroyAndRecord(database, dependencies, row);
    if (outcome.destroyed) result.destroyed += 1;
    else result.failed += 1;
  }
  return result;
}

export function createSandboxReaper(
  options: Readonly<{
    database: Pick<PgDatabase, "query">;
    client: Inngest;
    dependencies: SandboxDependencies;
  }>,
) {
  return options.client.createFunction(
    {
      id: SANDBOX_REAPER_FUNCTION_ID,
      retries: 3,
      concurrency: [{ limit: 1 }],
      triggers: [{ cron: "*/5 * * * *" }],
    },
    async ({ step }) =>
      await step.run(
        "reap-sandbox-environments",
        () => reapSandboxEnvironments(options.database, options.dependencies),
      ),
  );
}
