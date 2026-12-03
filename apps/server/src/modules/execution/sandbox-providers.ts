import { Hono, type MiddlewareHandler } from "hono";
import type { SecretsKeyConfig } from "@bakery/config";
import {
  type ActionContext,
  ActionKind,
  ActionRegistry,
  assertRegisteredActions,
  HttpMethod,
} from "@bakery/contracts/action-registry";
import {
  ActionAccess,
  contractSchemas,
  OrganizationContextPolicy,
} from "@bakery/contracts/contracts";
import {
  assertImplementedActionRegistry,
  SandboxProviderImplementedAction as Action,
  sandboxProviderImplementedActions,
} from "@bakery/contracts/implemented-actions";
import {
  createApiRouter,
  requireCommandMetadata,
  StandardError,
} from "@bakery/contracts/http";
import type { z } from "zod";
import { PostgresAuthorityRunner } from "../auth/adapters/authority-postgres.ts";
import { recordAuthAudit } from "../auth/application/audit.ts";
import { type AuthVariables, createActionContext } from "../auth/middleware.ts";
import { createPostgresCommandRunner } from "../../platform/command-replay.ts";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import type { PgDatabase } from "../../platform/database.ts";
import {
  POSTGRES_UNIQUE_VIOLATION,
  postgresErrorCode,
} from "../../platform/postgres-errors.ts";
import {
  type ExecutionProviderAudience,
  executionProviderForSlug,
  executionProvidersFor,
} from "../../platform/execution-environments/registry.ts";
import { installationActor } from "../integrations/postgres.ts";
import {
  readInstallationSecretRevision,
  sealInstallationSecret,
  type SecretQueryable,
  writeInstallationSecretVersion,
} from "../secrets/installation-secrets.ts";
import {
  executionFailureOf,
  readSandboxProviderSettings,
  type SandboxDependencies,
  sandboxFailureMessage,
  sandboxPortFor,
  sandboxProviderIdentity,
} from "./sandbox-ledger.ts";

type SandboxProvider = z.output<typeof contractSchemas.SandboxProvider>;
type SandboxProviderList = z.output<
  typeof contractSchemas.SandboxProviderList
>;
type ListInput = z.output<typeof contractSchemas.SandboxProviderListQuery>;
type CreateInput = z.output<typeof contractSchemas.SandboxProviderCreate>;
type UpdateInput = z.output<typeof contractSchemas.SandboxProviderUpdate>;
type TestInput = z.output<typeof contractSchemas.SandboxProviderTest>;
type TestResult = z.output<typeof contractSchemas.SandboxProviderTestResult>;

export const SANDBOX_PROVIDER_TEST_TIMEOUT_MS = 60_000;
const SECRET_PROVIDER = "sandbox";
const POSTGRES_FOREIGN_KEY_VIOLATION = "23503";

type Row = {
  id: string;
  organization_id: string;
  provider: string;
  region: string | null;
  time_limit_hours: number;
  spend_cap_usd_cents: number;
  status: string;
  secret_id: string | null;
  credential_updated_at: string | null;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
};

const iso = (column: string) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const COLUMNS = `id, organization_id, provider, region, time_limit_hours,
  spend_cap_usd_cents, status, secret_id,
  ${iso("credential_updated_at")} as credential_updated_at,
  ${iso("last_used_at")} as last_used_at,
  ${iso("created_at")} as created_at,
  ${iso("updated_at")} as updated_at,
  version`;

export function sandboxProviderProjection(row: Row): SandboxProvider {
  return contractSchemas.SandboxProvider.parse({
    id: row.id,
    organizationId: row.organization_id,
    provider: row.provider,
    providerName: sandboxProviderIdentity(row.provider).name,
    region: row.region,
    timeLimitHours: row.time_limit_hours,
    spendCapUsdCents: row.spend_cap_usd_cents,
    status: row.status,
    apiKeySet: row.secret_id !== null,
    credentialUpdatedAt: row.credential_updated_at,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  });
}

export function sandboxProviderChoices(audience: ExecutionProviderAudience) {
  return executionProvidersFor(audience).map((entry) => ({
    slug: entry.identity.slug,
    name: entry.identity.name,
    needsHostedAccount: entry.needsHostedAccount,
  }));
}

function unprocessable(field: string, message: string): StandardError {
  return new StandardError({
    code: "UNPROCESSABLE",
    params: { issues: [{ path: [field], code: "invalid", message }] },
  });
}

async function readRow(
  query: SecretQueryable,
  id: string,
  forUpdate = false,
): Promise<Row | undefined> {
  const result = await query.query<Row>(
    `select ${COLUMNS} from bakery.sandbox_providers where id = $1${
      forUpdate ? " for update" : ""
    }`,
    [id],
  );
  return result.rows[0];
}

async function sealKey(
  transaction: SecretQueryable,
  secretsKey: SecretsKeyConfig | undefined,
  current: string | null,
  apiKey: string,
  label: string,
  principalId: string,
): Promise<string> {
  const revision = current === null
    ? null
    : await readInstallationSecretRevision(transaction, current);
  const sealed = await sealInstallationSecret(
    secretsKey,
    current !== null && revision !== null
      ? { secretId: current, revision }
      : null,
    apiKey,
  );
  await writeInstallationSecretVersion(transaction, sealed, {
    name: label,
    provider: SECRET_PROVIDER,
    principalId,
  });
  return sealed.secretId;
}

export async function listSandboxProviderSettings(
  query: SecretQueryable,
  input: Readonly<{
    organizationId: string;
    after: { createdAt: string; id: string } | null;
    limit: number;
  }>,
): Promise<{ rows: Row[]; more: boolean }> {
  const result = await query.query<Row>(
    `select ${COLUMNS} from bakery.sandbox_providers
      where organization_id = $1
        and ($2::timestamptz is null
          or (created_at, id) > ($2::timestamptz, $3::uuid))
      order by created_at, id
      limit $4`,
    [
      input.organizationId,
      input.after?.createdAt ?? null,
      input.after?.id ?? null,
      input.limit + 1,
    ],
  );
  return {
    rows: result.rows.slice(0, input.limit),
    more: result.rows.length > input.limit,
  };
}

export async function createSandboxProviderSettings(
  transaction: SecretQueryable,
  dependencies: Pick<SandboxDependencies, "audience" | "secretsKey">,
  principalId: string,
  input: CreateInput,
): Promise<SandboxProvider> {
  const entry = executionProviderForSlug(input.provider, dependencies.audience);
  if (entry === undefined) {
    throw unprocessable(
      "provider",
      "Choose one of the providers the list offers.",
    );
  }
  if (entry.needsHostedAccount && input.apiKey === undefined) {
    throw unprocessable("apiKey", "Enter the provider's API key.");
  }
  const secretId = input.apiKey === undefined ? null : await sealKey(
    transaction,
    dependencies.secretsKey,
    null,
    input.apiKey,
    `Sandbox provider ${entry.identity.name}`,
    principalId,
  );
  let row: Row | undefined;
  try {
    row = (await transaction.query<Row>(
      `insert into bakery.sandbox_providers (
         id, organization_id, provider, region, time_limit_hours,
         spend_cap_usd_cents, secret_id, credential_updated_at, created_by,
         updated_by
       ) values ($1, $2, $3, $4, $5, $6, $7,
         case when $7::uuid is null then null else now() end, $8, $8)
       returning ${COLUMNS}`,
      [
        crypto.randomUUID(),
        input.organizationId,
        entry.identity.slug,
        input.region ?? null,
        input.timeLimitHours,
        input.spendCapUsdCents,
        secretId,
        principalId,
      ],
    )).rows[0];
  } catch (error) {
    const code = postgresErrorCode(error);
    if (code === POSTGRES_UNIQUE_VIOLATION) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "provider_taken" },
      });
    }
    if (code === POSTGRES_FOREIGN_KEY_VIOLATION) {
      throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    }
    throw error;
  }
  if (row === undefined) throw new Error("SANDBOX_PROVIDER_INSERT_FAILED");
  return sandboxProviderProjection(row);
}

export async function updateSandboxProviderSettings(
  transaction: SecretQueryable,
  secretsKey: SecretsKeyConfig | undefined,
  principalId: string,
  input: Readonly<{ id: string; expectedVersion: number }> & UpdateInput,
): Promise<SandboxProvider> {
  const current = await readRow(transaction, input.id, true);
  if (current === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (current.version !== input.expectedVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const replaced = input.apiKey !== undefined;
  const secretId = input.apiKey === undefined
    ? current.secret_id
    : await sealKey(
      transaction,
      secretsKey,
      current.secret_id,
      input.apiKey,
      `Sandbox provider ${sandboxProviderIdentity(current.provider).name}`,
      principalId,
    );
  const row = (await transaction.query<Row>(
    `update bakery.sandbox_providers
        set region = $3, time_limit_hours = $4, spend_cap_usd_cents = $5,
            secret_id = $6,
            status = case when $7::boolean then 'not_tested' else status end,
            credential_updated_at = case when $7::boolean then now()
              else credential_updated_at end,
            updated_by = $8, updated_at = now(), version = version + 1
      where id = $1 and version = $2
      returning ${COLUMNS}`,
    [
      input.id,
      input.expectedVersion,
      input.region === undefined ? current.region : input.region,
      input.timeLimitHours ?? current.time_limit_hours,
      input.spendCapUsdCents ?? current.spend_cap_usd_cents,
      secretId,
      replaced,
      principalId,
    ],
  )).rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  return sandboxProviderProjection(row);
}

function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  onTimeout: () => Error,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export async function testSandboxProviderSettings(
  transaction: SecretQueryable,
  dependencies: SandboxDependencies,
  principalId: string,
  id: string,
  timeoutMs = SANDBOX_PROVIDER_TEST_TIMEOUT_MS,
): Promise<TestResult> {
  const current = await readRow(transaction, id);
  if (current === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const settings = await readSandboxProviderSettings(
    transaction,
    current.organization_id,
    id,
  );
  if (settings === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const identity = sandboxProviderIdentity(settings.provider);
  const started = performance.now();
  let status = current.status;
  let reason: string | null = null;
  try {
    const port = await sandboxPortFor(transaction, dependencies, settings);
    const creating = port.create({
      ownership: {
        organizationId: settings.organization_id,
        ownerId: principalId,
        taskId: "connection-test",
      },
      source: { kind: "image", image: "bakery/connection-test" },
      limits: { timeLimitSeconds: 300, spendCapUsdCents: 1 },
    });
    const descriptor = await withTimeout(
      creating,
      timeoutMs,
      () => {
        creating.then((late) => port.destroy(late.environmentId)).catch(
          () => undefined,
        );
        return new Error("SANDBOX_TEST_TIMEOUT");
      },
    );
    await port.destroy(descriptor.environmentId);
    status = "ready";
  } catch (error) {
    if (error instanceof Error && error.message === "SANDBOX_TEST_TIMEOUT") {
      reason = `${identity.name} did not start a sandbox within ${
        Math.round(timeoutMs / 1000)
      } seconds. Check that the provider is up, then try again.`;
    } else {
      const failure = executionFailureOf(error, identity);
      reason = sandboxFailureMessage(failure);
      if (failure.code === "credentials_rejected") status = "key_rejected";
    }
  }
  await transaction.query(
    `update bakery.sandbox_providers set status = $2, updated_at = now()
      where id = $1`,
    [id, status],
  );
  return contractSchemas.SandboxProviderTestResult.parse({
    ok: reason === null,
    seconds: Math.ceil((performance.now() - started) / 1000),
    reason,
    status,
  });
}

function cursorBindingFor(
  principalId: string,
  organizationId: string,
): CursorBinding {
  return {
    action: Action.SandboxProvidersList,
    principalId,
    organizationId,
    ordering: "createdAt:asc,id:asc",
    filters: organizationId,
    schemaVersion: 1,
  };
}

async function listHandler(
  context: ActionContext,
  input: ListInput,
  cursorSecret: string,
  audience: ExecutionProviderAudience,
): Promise<SandboxProviderList> {
  const { context: value, actor } = installationActor(context);
  const organization = await value.transaction.query(
    "select 1 from bakery.organizations where id = $1",
    [input.organizationId],
  );
  if (organization.rows.length === 0) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const binding = cursorBindingFor(
    actor.subject.principalId,
    input.organizationId,
  );
  const after = await decodeCursor(cursorSecret, input.cursor, binding);
  const page = await listSandboxProviderSettings(value.transaction, {
    organizationId: input.organizationId,
    after: after?.createdAt === undefined
      ? null
      : { createdAt: after.createdAt, id: after.id },
    limit: input.limit ?? 25,
  });
  const last = page.rows.at(-1);
  return contractSchemas.SandboxProviderList.parse({
    items: page.rows.map(sandboxProviderProjection),
    choices: sandboxProviderChoices(audience),
    nextCursor: page.more && last !== undefined
      ? await encodeCursor(cursorSecret, binding, {
        createdAt: last.created_at,
        id: last.id,
      })
      : null,
  });
}

async function createHandler(
  context: ActionContext,
  input: CreateInput,
  dependencies: SandboxDependencies,
): Promise<SandboxProvider> {
  const { context: value, actor } = installationActor(context);
  const principalId = actor.subject.principalId;
  const created = await createSandboxProviderSettings(
    value.transaction,
    dependencies,
    principalId,
    input,
  );
  await recordAuthAudit(value.transaction, value, {
    organizationId: null,
    principalId,
    operation: Action.SandboxProvidersCreate,
    resourceType: "sandbox_provider",
    resourceId: created.id,
    details: {
      organizationId: created.organizationId,
      provider: created.provider,
      apiKeySet: created.apiKeySet,
    },
  });
  return created;
}

async function updateHandler(
  context: ActionContext,
  input: UpdateInput,
  dependencies: SandboxDependencies,
): Promise<SandboxProvider> {
  const { context: value, actor } = installationActor(context);
  const principalId = actor.subject.principalId;
  const id = context.params.id;
  if (!id) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const expectedVersion = requireCommandMetadata(context).expectedVersion;
  if (expectedVersion === undefined) {
    throw new StandardError({ code: "PRECONDITION_REQUIRED" });
  }
  const updated = await updateSandboxProviderSettings(
    value.transaction,
    dependencies.secretsKey,
    principalId,
    { ...input, id, expectedVersion },
  );
  await recordAuthAudit(value.transaction, value, {
    organizationId: null,
    principalId,
    operation: Action.SandboxProvidersUpdate,
    resourceType: "sandbox_provider",
    resourceId: id,
    details: {
      organizationId: updated.organizationId,
      apiKeyReplaced: input.apiKey !== undefined,
      version: updated.version,
    },
  });
  return updated;
}

async function testHandler(
  context: ActionContext,
  input: TestInput,
  dependencies: SandboxDependencies,
): Promise<TestResult> {
  const { context: value, actor } = installationActor(context);
  const principalId = actor.subject.principalId;
  const result = await testSandboxProviderSettings(
    value.transaction,
    dependencies,
    principalId,
    input.id,
  );
  await recordAuthAudit(value.transaction, value, {
    organizationId: null,
    principalId,
    operation: Action.SandboxProvidersTest,
    resourceType: "sandbox_provider",
    resourceId: input.id,
    details: { ok: result.ok, status: result.status },
  });
  return result;
}

export function createSandboxProviderActionRegistry(
  database: PgDatabase,
  dependencies: SandboxDependencies,
  cursorSecret: string,
): ActionRegistry {
  const registry = new ActionRegistry(
    new PostgresAuthorityRunner(database),
    createPostgresCommandRunner(),
    "natural-idempotency",
  );
  const policy = {
    access: ActionAccess.InstallationAdministrator,
    organizationContext:
      OrganizationContextPolicy.InstallationAdministratorScope,
  } as const;
  registry.register({
    name: Action.SandboxProvidersList,
    method: HttpMethod.Get,
    path: "/v1/installation/sandbox-providers",
    input: contractSchemas.SandboxProviderListQuery,
    output: contractSchemas.SandboxProviderList,
    policy: { ...policy, type: ActionKind.Query },
    handler: (context, input) =>
      listHandler(context, input, cursorSecret, dependencies.audience),
  }).register({
    name: Action.SandboxProvidersCreate,
    method: HttpMethod.Post,
    path: "/v1/installation/sandbox-providers",
    input: contractSchemas.SandboxProviderCreate,
    output: contractSchemas.SandboxProvider,
    explicitIdempotency: "key",
    policy: { ...policy, type: ActionKind.Command, sessionOnly: true },
    handler: (context, input) => createHandler(context, input, dependencies),
  }).register({
    name: Action.SandboxProvidersUpdate,
    method: HttpMethod.Patch,
    path: "/v1/installation/sandbox-providers/:id",
    input: contractSchemas.SandboxProviderUpdate,
    output: contractSchemas.SandboxProvider,
    explicitIdempotency: "key-and-if-match",
    policy: { ...policy, type: ActionKind.Command, sessionOnly: true },
    handler: (context, input) => updateHandler(context, input, dependencies),
  }).register({
    name: Action.SandboxProvidersTest,
    method: HttpMethod.Post,
    path: "/v1/installation/sandbox-provider-tests",
    input: contractSchemas.SandboxProviderTest,
    output: contractSchemas.SandboxProviderTestResult,
    explicitIdempotency: "key",
    successStatus: 200,
    policy: { ...policy, type: ActionKind.Command, sessionOnly: true },
    handler: (context, input) => testHandler(context, input, dependencies),
  });
  assertRegisteredActions(registry);
  assertImplementedActionRegistry(registry, sandboxProviderImplementedActions);
  return registry;
}

export function createSandboxProviderRoutes(options: {
  database: PgDatabase;
  browserSession: MiddlewareHandler<{ Variables: AuthVariables }>;
  publicBaseUrl: string;
  cursorSecret: string;
  dependencies: SandboxDependencies;
}) {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use("/v1/installation/sandbox-providers", options.browserSession);
  app.use("/v1/installation/sandbox-providers/*", options.browserSession);
  app.use("/v1/installation/sandbox-provider-tests", options.browserSession);
  app.route(
    "/",
    createApiRouter({
      registry: createSandboxProviderActionRegistry(
        options.database,
        options.dependencies,
        options.cursorSecret,
      ),
      publicBaseUrl: options.publicBaseUrl,
      createContext: createActionContext,
    }),
  );
  return app;
}
