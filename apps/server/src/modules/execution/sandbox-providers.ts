import { Hono, type MiddlewareHandler } from "hono";
import type { SecretsKeyConfig } from "@bakery/config";
import {
  type ActionAuthorityRunner,
  type ActionContext,
  type ActionDefinition,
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
  createNormalizedCommandMetadata,
  requireCommandMetadata,
  StandardError,
} from "@bakery/contracts/http";
import type { z } from "zod";
import { PostgresAuthorityRunner } from "../auth/adapters/authority-postgres.ts";
import { recordAuthAudit } from "../auth/application/audit.ts";
import { type AuthVariables, createActionContext } from "../auth/middleware.ts";
import {
  claimCommandReplay,
  type CommandClaim,
  createPostgresCommandRunner,
  readCompletedCommandReplay,
  releaseCommandClaim,
} from "../../platform/command-replay.ts";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import type { PgDatabase } from "../../platform/database.ts";
import {
  isPostgresForeignKeyRefusal,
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
  closeSandboxEnvironment,
  createTrackedSandbox,
  readSandboxProviderSettings,
  SANDBOX_DESTROY_TIMEOUT_MS,
  type SandboxDependencies,
  sandboxFailureMessage,
  sandboxProviderIdentity,
  type SandboxProviderSettingsRow,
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
const SANDBOX_PROVIDER_REQUEST_DEADLINE_MS = SANDBOX_PROVIDER_TEST_TIMEOUT_MS +
  SANDBOX_DESTROY_TIMEOUT_MS + 10_000;
const SECRET_PROVIDER = "sandbox";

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
    if (postgresErrorCode(error) === POSTGRES_UNIQUE_VIOLATION) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "provider_taken" },
      });
    }
    if (isPostgresForeignKeyRefusal(error)) {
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

type ConnectionTestTarget = Readonly<{
  principalId: string;
  id: string;
  status: string;
  settings: SandboxProviderSettingsRow;
}>;

type ConnectionProbe = Readonly<{
  target: ConnectionTestTarget;
  seconds: number;
  reason: string | null;
  verdict: "ready" | "key_rejected" | null;
}>;

export async function readSandboxConnectionTest(
  transaction: SecretQueryable,
  principalId: string,
  id: string,
): Promise<ConnectionTestTarget> {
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
  return { principalId, id, status: current.status, settings };
}

export async function probeSandboxProvider(
  database: Pick<PgDatabase, "query">,
  dependencies: SandboxDependencies,
  target: ConnectionTestTarget,
): Promise<ConnectionProbe> {
  const started = performance.now();
  const sandbox = await createTrackedSandbox(database, dependencies, {
    settings: target.settings,
    principalId: target.principalId,
    taskId: null,
    runId: null,
    source: { kind: "image", image: "bakery/connection-test" },
    timeLimitSeconds: 300,
    spendCapUsdCents: 1,
    createTimeoutMs: dependencies.providerTimeoutMs ??
      SANDBOX_PROVIDER_TEST_TIMEOUT_MS,
  });
  let reason: string | null = null;
  let verdict: ConnectionProbe["verdict"] = null;
  if (sandbox.ok) {
    const removal = await closeSandboxEnvironment(
      database,
      dependencies,
      sandbox.record,
    );
    if (removal.destroyed) verdict = "ready";
    else {
      reason =
        `${removal.error} Bakery will keep trying to destroy the test sandbox.`;
    }
  } else {
    reason = sandboxFailureMessage(sandbox.failure);
    if (sandbox.failure.code === "credentials_rejected") {
      verdict = "key_rejected";
    }
  }
  const seconds = Math.ceil((performance.now() - started) / 1000);
  return { target, seconds, reason, verdict };
}

export async function recordSandboxConnectionTest(
  transaction: SecretQueryable,
  probe: ConnectionProbe,
): Promise<TestResult> {
  const { id, settings, status } = probe.target;
  if (probe.verdict !== null) {
    await transaction.query(
      `update bakery.sandbox_providers set status = $2, updated_at = now()
        where id = $1 and credential_updated_at::text is not distinct from $3
          and region is not distinct from $4`,
      [id, probe.verdict, settings.credential_stamp, settings.region],
    );
  }
  return contractSchemas.SandboxProviderTestResult.parse({
    ok: probe.reason === null,
    seconds: probe.seconds,
    reason: probe.reason,
    status: (await readRow(transaction, id))?.status ?? status,
  });
}

const testSlot = Symbol("sandboxConnectionTest");

type TestedContext = ActionContext & { [testSlot]?: ConnectionProbe };

type TestStage =
  | { readonly replay: unknown }
  | { readonly target: ConnectionTestTarget; readonly claim: CommandClaim };

async function runConnectionTest(
  authority: ActionAuthorityRunner,
  action: ActionDefinition,
  context: ActionContext,
  input: unknown,
  next: (context: ActionContext) => Promise<unknown>,
  database: PgDatabase,
  dependencies: SandboxDependencies,
): Promise<unknown> {
  const parsed = contractSchemas.SandboxProviderTest.parse(input);
  const metadata = createNormalizedCommandMetadata(
    action,
    context.request,
    context.params,
    parsed,
  );
  const stage = await authority.run(
    action,
    context,
    parsed,
    async (authorized): Promise<TestStage> => {
      const { context: value, actor } = installationActor(authorized);
      const replay = await readCompletedCommandReplay({
        context: authorized,
        metadata,
        input: parsed,
      });
      if (replay) return { replay };
      const target = await readSandboxConnectionTest(
        value.transaction,
        actor.subject.principalId,
        parsed.id,
      );
      const claim = await claimCommandReplay({
        context: authorized,
        metadata,
        input: parsed,
        holdMs: SANDBOX_PROVIDER_REQUEST_DEADLINE_MS,
      });
      return { target, claim };
    },
  ) as TestStage;
  if ("replay" in stage) return stage.replay;
  try {
    context.signal.throwIfAborted();
    const probe = await probeSandboxProvider(
      database,
      dependencies,
      stage.target,
    );
    return await authority.run(
      action,
      context,
      parsed,
      async (authorized) => {
        const { context: value } = installationActor(authorized);
        await releaseCommandClaim(value.transaction, stage.claim);
        return await next(
          Object.assign(authorized, { [testSlot]: probe }) as TestedContext,
        );
      },
    );
  } catch (error) {
    await releaseCommandClaim(database, stage.claim).catch(() => undefined);
    throw error;
  }
}

export function createSandboxProviderAuthorityRunner(
  authority: ActionAuthorityRunner,
  database: PgDatabase,
  dependencies: SandboxDependencies,
): ActionAuthorityRunner {
  return {
    run(action, context, input, next) {
      if (action.name === Action.SandboxProvidersTest) {
        return runConnectionTest(
          authority,
          action,
          context,
          input,
          next,
          database,
          dependencies,
        );
      }
      return authority.run(action, context, input, next);
    },
  };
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

async function testHandler(context: ActionContext): Promise<TestResult> {
  const { context: value, actor } = installationActor(context);
  const probe = (context as TestedContext)[testSlot];
  if (!probe) throw new StandardError({ code: "INTERNAL" });
  const result = await recordSandboxConnectionTest(value.transaction, probe);
  await recordAuthAudit(value.transaction, value, {
    organizationId: null,
    principalId: actor.subject.principalId,
    operation: Action.SandboxProvidersTest,
    resourceType: "sandbox_provider",
    resourceId: probe.target.id,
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
    createSandboxProviderAuthorityRunner(
      new PostgresAuthorityRunner(database),
      database,
      dependencies,
    ),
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
    handler: testHandler,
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
      deadlineMs: SANDBOX_PROVIDER_REQUEST_DEADLINE_MS,
    }),
  );
  return app;
}
