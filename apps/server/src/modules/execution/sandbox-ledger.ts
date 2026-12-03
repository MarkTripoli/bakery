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
}>;

export const SANDBOX_REAP_BATCH = 100;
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
  const ports = new Map<string, ExecutionEnvironmentPort>();
  return (request) => {
    const key = JSON.stringify([
      request.provider,
      request.region,
      request.apiKey,
    ]);
    const cached = ports.get(key);
    if (cached !== undefined) return cached;
    const entry = executionProviderForSlug(request.provider, audience);
    if (entry === undefined) return undefined;
    const port = entry.createPort({
      apiKey: request.apiKey,
      region: request.region,
    });
    ports.set(key, port);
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
};

export async function readSandboxProviderSettings(
  query: SecretQueryable,
  organizationId: string,
  id: string,
): Promise<SandboxProviderSettingsRow | undefined> {
  const result = await query.query<SandboxProviderSettingsRow>(
    `select id, organization_id, provider, region, time_limit_hours,
            spend_cap_usd_cents, status, secret_id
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
  task_id: string;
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

async function markKeyRejected(
  database: Pick<PgDatabase, "query">,
  organizationId: string,
  sandboxProviderId: string,
): Promise<void> {
  await database.query(
    `update bakery.sandbox_providers
        set status = 'key_rejected', updated_at = now()
      where organization_id = $1 and id = $2`,
    [organizationId, sandboxProviderId],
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
  const identity = sandboxProviderIdentity(settings.provider);
  const now = dependencies.now?.() ?? new Date();
  const deadline = new Date(
    now.getTime() + settings.time_limit_hours * 60 * 60 * 1000,
  );
  const id = randomUUID();
  await database.query(
    `insert into bakery.sandbox_environments (
       id, organization_id, sandbox_provider_id, owner_principal_id, task_id,
       run_id, provider, started_at, deadline_at, spend_cap_usd_cents
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      input.organizationId,
      settings.id,
      input.principalId,
      input.taskId,
      input.runId ?? null,
      settings.provider,
      now,
      deadline,
      settings.spend_cap_usd_cents,
    ],
  );
  let port: ExecutionEnvironmentPort;
  let descriptor: ExecutionEnvironmentDescriptor;
  try {
    port = await sandboxPortFor(database, dependencies, settings);
    descriptor = await port.create({
      ownership: {
        organizationId: input.organizationId,
        ownerId: input.principalId,
        taskId: input.taskId,
      },
      source: input.source,
      limits: {
        timeLimitSeconds: settings.time_limit_hours * 60 * 60,
        spendCapUsdCents: settings.spend_cap_usd_cents,
      },
    });
  } catch (error) {
    const failure = executionFailureOf(error, identity);
    if (failure.code === "credentials_rejected") {
      await markKeyRejected(database, input.organizationId, settings.id);
    }
    return {
      ok: false,
      record: await recordStartFailure(
        database,
        input.organizationId,
        id,
        failure,
      ),
      failure,
    };
  }
  try {
    const result = await database.query<RecordRow>(
      `update bakery.sandbox_environments
          set provider_environment_id = $3, updated_at = now()
        where organization_id = $1 and id = $2
        returning ${RECORD_COLUMNS}`,
      [input.organizationId, id, descriptor.environmentId],
    );
    await database.query(
      `update bakery.sandbox_providers set last_used_at = now()
        where organization_id = $1 and id = $2`,
      [input.organizationId, settings.id],
    );
    return { ok: true, record: recordOf(result.rows[0]), descriptor };
  } catch (error) {
    await port.destroy(descriptor.environmentId).catch(() => undefined);
    throw error;
  }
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

async function destroyThroughProvider(
  database: Pick<PgDatabase, "query">,
  dependencies: SandboxDependencies,
  row: CandidateRow,
): Promise<void> {
  if (row.provider_environment_id === null) return;
  const settings = await readSandboxProviderSettings(
    database,
    row.organization_id,
    row.sandbox_provider_id,
  );
  if (settings === undefined) {
    throw new Error("SANDBOX_PROVIDER_SETTINGS_MISSING");
  }
  const port = await sandboxPortFor(database, dependencies, settings);
  try {
    await port.destroy(row.provider_environment_id);
  } catch (error) {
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
  }: the sandbox could not be destroyed; Bakery will try again.`;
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
      order by deadline_at, id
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
    try {
      await destroyThroughProvider(database, dependencies, row);
    } catch (error) {
      await database.query(
        `update bakery.sandbox_environments
            set destroy_attempts = destroy_attempts + 1,
                last_destroy_error = $3, updated_at = now()
          where organization_id = $1 and id = $2 and state <> 'destroyed'`,
        [row.organization_id, row.id, destroyErrorText(error, row.provider)],
      );
      result.failed += 1;
      continue;
    }
    await database.query(
      `update bakery.sandbox_environments
          set state = 'destroyed', destroyed_at = now(),
              last_destroy_error = null, updated_at = now()
        where organization_id = $1 and id = $2 and state <> 'destroyed'`,
      [row.organization_id, row.id],
    );
    result.destroyed += 1;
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
