import { z } from "zod";
import type { SecretsKeyConfig } from "@bakery/config";
import type {
  ActionAuthorityRunner,
  ActionContext,
} from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import {
  createNormalizedCommandMetadata,
  StandardError,
  unprocessable,
} from "@bakery/contracts/http";
import { validateEncodedSuccessResponse } from "@bakery/contracts/action-registry";
import {
  type ApiTokenFailure,
  type ApiTokenProbe,
  type CredentialField,
  credentialFieldAccepts,
  isApiTokenFailure,
  type ProviderRequestPort,
} from "@bakery/integration-sdk/provider";
import type { PgTransactionClient } from "../../platform/database.ts";
import { readCompletedCommandReplay } from "../../platform/command-replay.ts";
import { hasAsciiControlCharacter } from "../../platform/control-characters.ts";
import { boundRetryAfterSeconds } from "../../platform/retry-after.ts";
import {
  readInstallationSecretRevision,
  sealInstallationSecret,
  writeInstallationSecretVersion,
} from "../secrets/installation-secrets.ts";
import { organizationActor } from "./auth-attempts.ts";
import { readBounded, type OAuth2Fetch } from "./oauth2-connect.ts";
import { encodeSecretSlots } from "./provider-credential-port.ts";
import {
  assertPublicProviderTarget,
  createProviderFetch,
} from "./provider-egress.ts";
import {
  identityForProviderId,
  identityForSlug,
  providerManifestForId,
  serverProviderForId,
} from "./registry.ts";
import { getConnection } from "./connections.ts";
import { recordAuthAudit } from "../auth/application/audit.ts";
import { appendDomainEvent } from "@bakery/persistence";
import { IntegrationsImplementedAction as Action } from "@bakery/contracts/implemented-actions";
import { openInstallationSecret } from "../secrets/installation-secrets.ts";

type Provider = NonNullable<ReturnType<typeof serverProviderForId>>;
type Minted = Awaited<
  ReturnType<Provider["impl"]["credentials"]["mint"]>
>;

export type CredentialValues = Readonly<Record<string, string>>;

export type ApiTokenVerification = Readonly<{
  providerId: string;
  values: CredentialValues;
  accountLabel: string;
}>;

const PROVIDER_DEADLINE_MS = 10_000;
const FIELD_VALUE_MAX = 4096;
const FIELD_ID_MAX = 64;
const API_TOKEN_CLIENT_ID = "api-token";
const ACCOUNT_TYPE = "account";
const NO_REPOSITORY_SELECTION = "none";
const MINT_ORIGIN = new URL("https://mint.invalid/");
const verificationSlot = Symbol("private api-token verification");

const CredentialsSchema = z.record(
  z.string().min(1).max(FIELD_ID_MAX).describe(
    "A credential field id declared by the provider's manifest.",
  ),
  z.string().max(FIELD_VALUE_MAX).describe(
    "The value the person entered for that field; a secret field is never echoed back.",
  ),
).describe(
  "Credential field values keyed by the field ids the provider's manifest declares.",
);

type VerifiedContext = ActionContext & {
  [verificationSlot]?: ApiTokenVerification;
};

export function verificationOf(
  context: ActionContext,
): ApiTokenVerification | undefined {
  return (context as VerifiedContext)[verificationSlot];
}

export function apiTokenProviderOf(providerId: string): Provider | null {
  const provider = serverProviderForId(providerId);
  return provider?.manifest.connect.kind === "api-token" ? provider : null;
}

function fieldsOf(provider: Provider): readonly CredentialField[] {
  const connect = provider.manifest.connect;
  return connect.kind === "api-token" ? connect.fields : [];
}

function findOriginField(provider: Provider): CredentialField | undefined {
  return fieldsOf(provider).find((candidate) =>
    candidate.format === "https-origin"
  );
}

function originField(provider: Provider): CredentialField {
  const field = findOriginField(provider);
  if (field === undefined) throw new StandardError({ code: "INTERNAL" });
  return field;
}

export function credentialValuesFor(
  provider: Provider,
  raw: unknown,
): CredentialValues {
  if (raw === undefined) {
    throw unprocessable(["credentials"], "credentials_required");
  }
  const parsed = CredentialsSchema.safeParse(raw);
  if (!parsed.success) {
    throw unprocessable(["credentials"], "credentials_invalid");
  }
  const fields = fieldsOf(provider);
  const known = new Set(fields.map((field) => field.id));
  for (const key of Object.keys(parsed.data)) {
    if (!known.has(key)) {
      throw unprocessable(["credentials", key], "field_unknown");
    }
  }
  const values: Record<string, string> = {};
  for (const field of fields) {
    const value = parsed.data[field.id]?.trim() ?? "";
    if (
      hasAsciiControlCharacter(value) || !credentialFieldAccepts(field, value)
    ) {
      throw unprocessable(["credentials", field.id], "field_invalid");
    }
    values[field.id] = field.format === "https-origin"
      ? new URL(value).origin
      : value;
  }
  return values;
}

export function originOf(provider: Provider, values: CredentialValues): URL {
  return new URL(values[originField(provider).id]!);
}

export function siteHostOf(
  provider: Provider,
  values: CredentialValues,
): string {
  return originOf(provider, values).hostname;
}

function authorizationHeader(
  minted: Pick<Minted, "token" | "placement">,
): string {
  if (minted.placement === "bearer") return `Bearer ${minted.token}`;
  if (minted.placement === "raw-authorization") return minted.token;
  return `Basic ${
    btoa(String.fromCharCode(...new TextEncoder().encode(minted.token)))
  }`;
}

export function placedRequestPort(
  fetcher: OAuth2Fetch,
  origin: URL,
  minted: Pick<Minted, "token" | "placement">,
  signal: AbortSignal,
): ProviderRequestPort {
  const base = origin.href.endsWith("/") ? origin.href : `${origin.href}/`;
  return {
    async send(request) {
      if (!request.path.startsWith("/") || request.path.startsWith("//")) {
        throw new Error("provider request path must be origin-relative");
      }
      const url = new URL(request.path.slice(1), base);
      if (url.origin !== origin.origin || !url.href.startsWith(base)) {
        throw new Error("provider request left its origin");
      }
      assertPublicProviderTarget(url);
      const response = await fetcher(url, {
        method: request.method,
        headers: {
          ...request.headers,
          authorization: authorizationHeader(minted),
        },
        ...(request.body === undefined
          ? {}
          : { body: new Uint8Array(request.body) }),
        redirect: "manual",
        signal,
      });
      const body = await readBounded(response, request.maxResponseBytes);
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body,
      };
    },
  };
}

export async function mintFromSlots(
  provider: Provider,
  slots: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<Minted> {
  const secrets = Object.fromEntries(
    provider.impl.credentials.secretSlots.map((slot) => [
      slot,
      new TextEncoder().encode(slots[slot] ?? ""),
    ]),
  );
  return await provider.impl.credentials.mint({
    binding: null,
    permissions: {},
    secrets,
    ctx: {
      provider: {
        send: () => Promise.reject(new Error("minting never sends a request")),
      },
      origin: { apiBaseUrl: MINT_ORIGIN, webBaseUrl: MINT_ORIGIN },
      signal,
      now: () => new Date(),
    },
  });
}

function failureError(
  provider: Provider,
  failure: string,
  retryAfterSeconds?: number,
): StandardError {
  const code: ApiTokenFailure = isApiTokenFailure(failure)
    ? failure
    : "credentials_rejected";
  if (code === "site_not_found") {
    return unprocessable(["credentials", originField(provider).id], code);
  }
  if (code === "credentials_rejected" || code === "access_forbidden") {
    return unprocessable(["credentials"], code);
  }
  if (code === "rate_limited") {
    return new StandardError({
      code: "PROVIDER_QUOTA_EXCEEDED",
      params: {
        retryAfterSeconds: boundRetryAfterSeconds(retryAfterSeconds ?? 60),
      },
    });
  }
  return new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
}

export async function verifyApiToken(
  provider: Provider,
  values: CredentialValues,
  fetcher: OAuth2Fetch,
  requestSignal: AbortSignal,
): Promise<ApiTokenVerification> {
  const origin = originOf(provider, values);
  const signal = AbortSignal.any([
    requestSignal,
    AbortSignal.timeout(PROVIDER_DEADLINE_MS),
  ]);
  let minted: Minted;
  try {
    minted = await mintFromSlots(provider, values, signal);
  } catch {
    throw unprocessable(["credentials"], "field_invalid");
  }
  let outcome;
  try {
    outcome = await (provider.impl.connect as ApiTokenProbe).probe(values, {
      provider: placedRequestPort(fetcher, origin, minted, signal),
      origin: { apiBaseUrl: origin, webBaseUrl: origin },
      signal,
      now: () => new Date(),
    });
  } catch {
    requestSignal.throwIfAborted();
    throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
  }
  if ("failure" in outcome) {
    throw failureError(provider, outcome.failure, outcome.retryAfterSeconds);
  }
  return {
    providerId: provider.manifest.providerUuid,
    values,
    accountLabel: outcome.installation.accountLabel,
  };
}

export function connectionConfigOf(
  provider: Provider,
  verification: ApiTokenVerification,
): Record<string, string> {
  const config: Record<string, string> = {
    connectedAs: verification.accountLabel,
  };
  for (const field of fieldsOf(provider)) {
    if (!field.secret) config[field.id] = verification.values[field.id]!;
  }
  return config;
}

export function installationKeyOf(
  organizationId: string,
  provider: Provider,
  values: CredentialValues,
): string {
  return `${organizationId}:${siteHostOf(provider, values)}`;
}

async function ensureRegistration(
  transaction: PgTransactionClient,
  slug: string,
): Promise<string> {
  const inserted = await transaction.query<{ id: string }>(
    `insert into bakery.integration_app_registrations (
       id, provider, name, client_id, status
     ) values ($1, $2, $2, $3, 'registered')
     on conflict (provider) do nothing
     returning id`,
    [crypto.randomUUID(), slug, API_TOKEN_CLIENT_ID],
  );
  const created = inserted.rows[0];
  if (created !== undefined) return created.id;
  const existing = await transaction.query<{ id: string }>(
    "select id from bakery.integration_app_registrations where provider = $1",
    [slug],
  );
  const row = existing.rows[0];
  if (row === undefined) throw new StandardError({ code: "INTERNAL" });
  return row.id;
}

export type StoredInstallation = Readonly<{
  id: string;
  externalAuthorizationId: string;
  externalAccountId: string;
}>;

export async function storeApiTokenInstallation(
  transaction: PgTransactionClient,
  input: Readonly<{
    provider: Provider;
    organizationId: string;
    principalId: string;
    verification: ApiTokenVerification;
    secretsKey: SecretsKeyConfig | undefined;
  }>,
): Promise<StoredInstallation> {
  const { provider, verification } = input;
  const slug = provider.manifest.slug;
  const host = siteHostOf(provider, verification.values);
  const authorizationId = installationKeyOf(
    input.organizationId,
    provider,
    verification.values,
  );
  const registrationId = await ensureRegistration(transaction, slug);
  const slots = encodeSecretSlots(
    Object.fromEntries(
      provider.impl.credentials.secretSlots.map((
        slot,
      ) => [slot, verification.values[slot] ?? ""]),
    ),
  );
  const existing = await transaction.query<
    { id: string; secretId: string | null }
  >(
    `select id, credential_secret_id as "secretId"
       from bakery.integration_installations
      where registration_id = $1 and external_authorization_id = $2
      for update`,
    [registrationId, authorizationId],
  );
  const row = existing.rows[0];
  const current = row?.secretId == null ? null : {
    secretId: row.secretId,
    revision: await readInstallationSecretRevision(transaction, row.secretId) ??
      0,
  };
  const sealed = await sealInstallationSecret(
    input.secretsKey,
    current,
    slots,
  );
  await writeInstallationSecretVersion(transaction, sealed, {
    name: `${slug}:${host}:credential`,
    provider: slug,
    principalId: input.principalId,
  });
  if (row !== undefined) {
    await transaction.query(
      `update bakery.integration_installations
          set account_login = $2, credential_secret_id = $3,
              authorization_revision = authorization_revision + 1,
              status = 'enabled', version = version + 1, updated_at = now()
        where id = $1`,
      [row.id, host, sealed.secretId],
    );
    return {
      id: row.id,
      externalAuthorizationId: authorizationId,
      externalAccountId: host,
    };
  }
  const id = crypto.randomUUID();
  await transaction.query(
    `insert into bakery.integration_installations (
       id, provider, registration_id, external_authorization_id,
       external_account_id, account_login, account_type,
       repository_selection, granted_permissions, credential_secret_id, status
     ) values ($1, $2, $3, $4, $5, $5, $6, $7, '{}'::jsonb, $8, 'enabled')`,
    [
      id,
      slug,
      registrationId,
      authorizationId,
      host,
      ACCOUNT_TYPE,
      NO_REPOSITORY_SELECTION,
      sealed.secretId,
    ],
  );
  return {
    id,
    externalAuthorizationId: authorizationId,
    externalAccountId: host,
  };
}

export async function revokeApiTokenInstallation(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string,
): Promise<void> {
  await transaction.query(
    `update bakery.integration_installations as installation
        set credential_secret_id = null, status = 'revoked',
            authorization_revision = installation.authorization_revision + 1,
            version = installation.version + 1, updated_at = now()
       from bakery.integration_connections as connection
      where connection.organization_id = $1 and connection.id = $2
        and installation.id = connection.installation_id`,
    [organizationId, connectionId],
  );
}

export function isApiTokenProviderSlug(slug: string): boolean {
  const identity = identityForSlug(slug);
  return identity !== undefined && apiTokenProviderOf(identity.uuid) !== null;
}

type Target =
  | Readonly<
    {
      kind: "replay";
      replay: ReturnType<typeof validateEncodedSuccessResponse>;
    }
  >
  | Readonly<{ kind: "passthrough" }>
  | Readonly<{ kind: "verify"; provider: Provider; values: CredentialValues }>;

type Dependencies = Readonly<{ oauth2Fetch?: OAuth2Fetch }>;

export function createApiTokenRunner(
  authority: ActionAuthorityRunner,
  dependencies: Dependencies,
): ActionAuthorityRunner["run"] {
  const fetcher: OAuth2Fetch = dependencies.oauth2Fetch ??
    createProviderFetch();
  return async (action, context, input, next) => {
    const isUpdate =
      action.input === contractSchemas.IntegrationConnectionUpdate;
    const parsed =
      (isUpdate
        ? contractSchemas.IntegrationConnectionUpdate
        : contractSchemas.IntegrationConnectionCreate).parse(input) as {
          providerId?: string;
          credentials?: unknown;
        };
    if (isUpdate && parsed.credentials === undefined) {
      return await authority.run(action, context, parsed, next);
    }
    const metadata = createNormalizedCommandMetadata(
      action,
      context.request,
      context.params,
      parsed,
    );
    const read = await authority.run(
      action,
      context,
      parsed,
      async (authorized): Promise<Target> => {
        const replay = await readCompletedCommandReplay({
          context: authorized,
          metadata,
          input: parsed,
        });
        if (replay) {
          return {
            kind: "replay",
            replay: validateEncodedSuccessResponse(action, replay),
          };
        }
        const { context: value, actor } = organizationActor(authorized);
        const providerId = isUpdate
          ? await connectionProviderId(
            value.transaction,
            actor.organizationId,
            context.params.id,
          )
          : parsed.providerId;
        const provider = providerId === undefined
          ? null
          : apiTokenProviderOf(providerId);
        if (provider === null) {
          if (isUpdate) {
            throw unprocessable(["credentials"], "credentials_not_supported");
          }
          return { kind: "passthrough" };
        }
        return {
          kind: "verify",
          provider,
          values: credentialValuesFor(provider, parsed.credentials),
        };
      },
    ) as Target;
    if (read.kind === "replay") return read.replay;
    if (read.kind === "passthrough") {
      return await authority.run(action, context, parsed, next);
    }
    context.signal.throwIfAborted();
    const verification = await verifyApiToken(
      read.provider,
      read.values,
      fetcher,
      context.signal,
    );
    return await authority.run(
      action,
      context,
      parsed,
      (authorized) =>
        next(
          Object.assign({}, authorized, { [verificationSlot]: verification }),
        ),
    );
  };
}

async function connectionProviderId(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string | undefined,
): Promise<string> {
  const id = contractSchemas.IdPath.safeParse({ id: connectionId });
  if (!id.success) throw new StandardError({ code: "MALFORMED_REQUEST" });
  const result = await transaction.query<{ provider: string }>(
    `select provider from bakery.integration_connections
      where organization_id = $1 and id = $2 and archived_at is null`,
    [organizationId, id.data.id],
  );
  const slug = result.rows[0]?.provider;
  if (slug === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const identity = identityForSlug(slug);
  if (identity === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return identity.uuid;
}

const CONNECTION_UPDATED = "integrationConnections.updated";
const ONE_SITE_LOCK_NAMESPACE = "api-token-connection";

export type ConnectionCreateInput = z.output<
  typeof contractSchemas.IntegrationConnectionCreate
>;

export function createConnectionHandler(
  dependencies: Readonly<{ secretsKey?: SecretsKeyConfig | undefined }>,
) {
  return async (context: ActionContext, input: ConnectionCreateInput) => {
    organizationActor(context);
    const identity = identityForProviderId(input.providerId);
    if (identity === undefined) {
      throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    }
    const manifest = providerManifestForId(input.providerId);
    const connectKind = manifest?.connect.kind ?? "auth-attempt";
    if (connectKind !== "api-token") {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "auth_attempt_required" },
      });
    }
    const provider = apiTokenProviderOf(input.providerId);
    const verification = verificationOf(context);
    if (provider === null || verification === undefined) {
      throw new StandardError({ code: "INTERNAL" });
    }
    const id = await createApiTokenConnection(context, {
      provider,
      label: input.name.trim(),
      verification,
      secretsKey: dependencies.secretsKey,
    });
    return await getConnection(context, { id });
  };
}

async function createApiTokenConnection(
  context: ActionContext,
  input: Readonly<{
    provider: Provider;
    label: string;
    verification: ApiTokenVerification;
    secretsKey: SecretsKeyConfig | undefined;
  }>,
): Promise<string> {
  const { context: value, actor } = organizationActor(context);
  const { transaction } = value;
  const { provider, verification } = input;
  if (input.label.length === 0) throw unprocessable(["name"], "name_blank");
  const slug = provider.manifest.slug;
  await transaction.query(
    "select pg_advisory_xact_lock(hashtextextended($1, 0))",
    [`${ONE_SITE_LOCK_NAMESPACE}:${actor.organizationId}:${slug}`],
  );
  const host = siteHostOf(provider, verification.values);
  const live = await transaction.query<
    { id: string; status: string; externalAccountId: string }
  >(
    `select id, status, external_account_id as "externalAccountId"
       from bakery.integration_connections
      where organization_id = $1 and provider = $2 and archived_at is null
      for update`,
    [actor.organizationId, slug],
  );
  const sameSite = live.rows.find((row) => row.externalAccountId === host);
  const otherLive = live.rows.some((row) =>
    row.externalAccountId !== host && row.status !== "revoked"
  );
  if (otherLive || (sameSite !== undefined && sameSite.status !== "revoked")) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "already_connected" },
    });
  }
  const installation = await storeApiTokenInstallation(transaction, {
    provider,
    organizationId: actor.organizationId,
    principalId: actor.subject.principalId,
    verification,
    secretsKey: input.secretsKey,
  });
  const config = JSON.stringify(connectionConfigOf(provider, verification));
  let connectionId: string;
  let version: number;
  if (sameSite !== undefined) {
    const restored = await transaction.query<{ version: number }>(
      `update bakery.integration_connections
          set label = $3, installation_id = $4, config = $5::jsonb,
              authorization_revision = authorization_revision + 1,
              status = 'enabled', health = 'healthy', last_problem_code = null,
              last_checked_at = now(), last_success_at = now(),
              next_allowed_at = null,
              version = version + 1, updated_at = now()
        where organization_id = $1 and id = $2
        returning version`,
      [actor.organizationId, sameSite.id, input.label, installation.id, config],
    );
    connectionId = sameSite.id;
    version = restored.rows[0]!.version;
  } else {
    connectionId = crypto.randomUUID();
    await transaction.query(
      `insert into bakery.integration_connections (
         id, organization_id, provider, installation_id,
         external_authorization_id, external_account_id, label,
         adapter_version, granted_permissions, config, status, health,
         last_checked_at, last_success_at, created_by
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, '{}'::jsonb, $9::jsonb,
         'enabled', 'healthy', now(), now(), $10)`,
      [
        connectionId,
        actor.organizationId,
        slug,
        installation.id,
        installation.externalAuthorizationId,
        installation.externalAccountId,
        input.label,
        `${slug}@api-token`,
        config,
        actor.subject.principalId,
      ],
    );
    version = 1;
  }
  await recordAuthAudit(transaction, value, {
    organizationId: actor.organizationId,
    principalId: actor.subject.principalId,
    operation: Action.IntegrationConnectionsCreate,
    resourceType: "integration_connection",
    resourceId: connectionId,
    details: {
      provider: slug,
      site: host,
      restored: sameSite !== undefined,
    },
  });
  await appendDomainEvent(transaction, {
    organizationId: actor.organizationId,
    eventType: CONNECTION_UPDATED,
    aggregateId: connectionId,
    aggregateVersion: version,
    payload: { resourceId: connectionId, resourceVersion: version },
    traceId: value.traceId,
  });
  return connectionId;
}

export async function replaceApiTokenCredential(
  transaction: PgTransactionClient,
  input: Readonly<{
    provider: Provider;
    organizationId: string;
    connectionId: string;
    principalId: string;
    verification: ApiTokenVerification;
    secretsKey: SecretsKeyConfig | undefined;
  }>,
): Promise<void> {
  const { provider, verification } = input;
  const site = await transaction.query<
    { installationId: string; externalAccountId: string }
  >(
    `select installation_id as "installationId",
       external_account_id as "externalAccountId"
       from bakery.integration_connections
      where organization_id = $1 and id = $2 and archived_at is null`,
    [input.organizationId, input.connectionId],
  );
  const row = site.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (row.externalAccountId !== siteHostOf(provider, verification.values)) {
    throw unprocessable(
      ["credentials", originField(provider).id],
      "site_cannot_change",
    );
  }
  const stored = await storeApiTokenInstallation(transaction, {
    provider,
    organizationId: input.organizationId,
    principalId: input.principalId,
    verification,
    secretsKey: input.secretsKey,
  });
  await transaction.query(
    `update bakery.integration_connections
        set installation_id = $3, config = config || $4::jsonb,
            authorization_revision = authorization_revision + 1,
            health = 'healthy', last_problem_code = null,
            last_checked_at = now(), last_success_at = now(),
            next_allowed_at = null
      where organization_id = $1 and id = $2`,
    [
      input.organizationId,
      input.connectionId,
      stored.id,
      JSON.stringify(connectionConfigOf(provider, verification)),
    ],
  );
}

export function storedOriginOf(
  provider: Provider,
  config: unknown,
  siteHost: string,
): URL | null {
  const field = findOriginField(provider);
  if (field === undefined) return null;
  if (typeof config !== "object" || config === null) return null;
  const value = (config as Record<string, unknown>)[field.id];
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === siteHost ? url : null;
  } catch {
    return null;
  }
}

export async function openStoredCredential(
  transaction: PgTransactionClient,
  secretsKey: SecretsKeyConfig | undefined,
  provider: Provider,
  credentialSecretId: string | null,
  signal: AbortSignal,
): Promise<Minted> {
  if (credentialSecretId === null) {
    throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
  }
  const stored = await openInstallationSecret(
    transaction,
    secretsKey,
    credentialSecretId,
  );
  const decoded = decodeStoredSlots(stored);
  return await mintFromSlots(provider, decoded, signal);
}

function decodeStoredSlots(stored: string): Record<string, string> {
  const parsed: unknown = JSON.parse(stored);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new StandardError({ code: "INTERNAL" });
  }
  const slots: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== "string") continue;
    slots[name] = new TextDecoder().decode(
      Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
    );
  }
  return slots;
}
