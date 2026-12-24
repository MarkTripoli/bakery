import { type Context } from "hono";
import type { z } from "zod";
import type { AuthVariables } from "../auth/middleware.ts";
import {
  parseIdempotencyKey,
  parseStrongIfMatch,
  StandardError,
  suppliedCorrelationId,
} from "@bakery/contracts/http";
import {
  readScopedCommandReplay,
  storeScopedCommandReplay,
} from "../../platform/command-replay.ts";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import {
  contractSchemas,
  type OrganizationId,
} from "@bakery/contracts/contracts";
import { iso } from "./shared.ts";
import {
  paymentMethodSupported,
  requirePaymentMethodSupported,
} from "./coding-agent-payment.ts";
import { jsonResponse, parseContract } from "./http.ts";
import {
  actorAllows,
  machineTransaction,
  type MachineTransactionClient,
  noStoreJsonResponse,
  parseCursorQuery,
  readinessWorkflows,
} from "./machines.ts";
import type { ExecutionRouteOptions } from "./shared.ts";
import { workerTransaction } from "./shared.ts";
import {
  parseProviderAuthReport,
  parseSignInCodeSubmission,
  requireBrowserPublicKey,
} from "./provider-sign-in-relay.ts";

export async function listModelProviderAccounts(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  return await machineTransaction(
    context,
    options,
    "providerAccount:manageOwn",
    "modelProviderAccounts.list",
    async (transaction, organization, principal, actor) => {
      const ownerFilter = actorAllows(actor, "worker:manage")
        ? null
        : principal.principalId;
      const binding: CursorBinding = {
        action: "modelProviderAccounts.list",
        organizationId: organization,
        principalId: principal.principalId,
        ordering: "createdAt:asc,id:asc",
        filters: JSON.stringify({ ownerPrincipalId: ownerFilter }),
        schemaVersion: 1,
      };
      const { cursor, limit } = parseCursorQuery(context);
      const position = await decodeCursor(options.secret, cursor, binding);
      const rows = await transaction.query<
        Record<string, unknown> & {
          created_at: Date;
          id: string;
        }
      >(
        `select id, provider, owner_principal_id as "ownerPrincipalId", kind,
                plan, billing_route as "billingRoute",
                display_identity as "displayIdentity", verified_at as "verifiedAt",
                auth_state as "authState", last_checked_at as "lastCheckedAt",
                quota_source as "quotaSource", quota_remaining as "quotaRemaining",
                quota_observed_at as "quotaObservedAt", created_at
         from bakery.model_provider_accounts
         where organization_id = $1
           and ($2::timestamptz is null or (created_at, id) > ($2, $3::uuid))
           and ($5::uuid is null or owner_principal_id = $5)
         order by created_at asc, id asc
         limit $4`,
        [
          organization,
          position?.createdAt ?? null,
          position?.id ?? null,
          limit + 1,
          ownerFilter,
        ],
      );
      const visible = rows.rows.slice(0, limit);
      const items = visible.map(({ created_at: _, ...row }) =>
        contractSchemas.ModelProviderAccount.parse({
          ...row,
          verifiedAt: row.verifiedAt ? iso(row.verifiedAt as Date) : null,
          lastCheckedAt: row.lastCheckedAt
            ? iso(row.lastCheckedAt as Date)
            : null,
          quotaObservedAt: row.quotaObservedAt
            ? iso(row.quotaObservedAt as Date)
            : null,
        })
      );
      const last = visible.at(-1);
      const nextCursor = rows.rows.length > limit && last
        ? await encodeCursor(options.secret, binding, {
          createdAt: last.created_at.toISOString(),
          id: last.id,
        })
        : null;
      const page = contractSchemas["Page<ModelProviderAccount>"].parse({
        items,
        nextCursor,
      });
      return jsonResponse(page, 200, false);
    },
  );
}

export async function listProviderBindings(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  return await machineTransaction(
    context,
    options,
    "worker:read",
    "workerProviderBindings.list",
    async (transaction, organization, principal) => {
      const binding: CursorBinding = {
        action: "workerProviderBindings.list",
        organizationId: organization,
        principalId: principal.principalId,
        ordering: "createdAt:asc,id:asc",
        filters: JSON.stringify({ workerHostId }),
        schemaVersion: 1,
      };
      const { cursor, limit } = parseCursorQuery(context);
      const position = await decodeCursor(options.secret, cursor, binding);
      const rows = await transaction.query<
        Record<string, unknown> & {
          created_at: Date;
          id: string;
        }
      >(
        `select id, worker_host_id as "workerHostId",
                component_key as "componentKey", provider,
                billing_route as "billingRoute", enabled,
                auth_mode as "authMode", credential_location as "credentialLocation",
                model_provider_account_id as "modelProviderAccountId",
                auth_generation as "authGeneration",
                last_checked_at as "lastCheckedAt", safe_problem as "safeProblem",
                created_at
         from bakery.worker_provider_bindings
         where organization_id = $1 and worker_host_id = $2
           and ($3::timestamptz is null or (created_at, id) > ($3, $4::uuid))
         order by created_at asc, id asc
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
      const items = visible.map(({ created_at: _created_at, ...binding }) =>
        contractSchemas.WorkerProviderBinding.parse({
          ...binding,
          paymentMethodSupported: paymentMethodSupported(
            String(binding.componentKey),
            String(binding.billingRoute),
          ),
          lastCheckedAt: binding.lastCheckedAt
            ? iso(binding.lastCheckedAt as Date)
            : null,
        })
      );
      const last = visible.at(-1);
      const nextCursor = rows.rows.length > limit && last
        ? await encodeCursor(options.secret, binding, {
          createdAt: last.created_at.toISOString(),
          id: last.id,
        })
        : null;
      const page = contractSchemas["Page<WorkerProviderBinding>"].parse({
        items,
        nextCursor,
      });
      return jsonResponse(page, 200, false);
    },
  );
}

export async function createProviderBinding(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const input = await parseContract(
    context,
    contractSchemas.WorkerProviderBindingCreate,
  );
  requirePaymentMethodSupported(input.componentKey, input.billingRoute);
  const metadata = requestMetadataLocal(context);
  const response = await machineTransaction(
    context,
    options,
    "worker:manage",
    "workerProviderBindings.create",
    async (transaction, organization, principal) => {
      const workflows = readinessWorkflows(transaction, options);
      const result = await workflows.createProviderBinding({
        organizationId: organization,
        principalId: principal.principalId,
        workerHostId,
        input,
        metadata,
        now: new Date(),
      });
      const bindingId = result.response.bindingId as string;
      const projection = await bindingProjection(
        transaction,
        organization,
        workerHostId,
        bindingId,
      );
      return { response: projection, replayed: result.replayed };
    },
  );
  return jsonResponse(response.response, 201, response.replayed);
}

export async function updateProviderBinding(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const bindingId = context.req.param("bindingId") ?? "";
  const input = await parseContract(
    context,
    contractSchemas.WorkerProviderBindingUpdate,
  );
  const metadata = requestMetadataLocal(context);
  const expectedVersion = await requireIfMatchVersion(context);
  return await machineTransaction(
    context,
    options,
    "worker:manage",
    "workerProviderBindings.update",
    async (transaction, organization, principal) => {
      if (input.billingRoute !== undefined) {
        // #68: a changed route must be one the binding's agent accepts. A
        // re-sent unchanged route is no change, so an older binding still saves.
        const current = await transaction.query<{
          componentKey: string;
          billingRoute: string;
        }>(
          `select component_key as "componentKey",
                  billing_route as "billingRoute"
             from bakery.worker_provider_bindings
            where organization_id = $1 and worker_host_id = $2 and id = $3`,
          [organization, workerHostId, bindingId],
        );
        const row = current.rows[0];
        if (row !== undefined && row.billingRoute !== input.billingRoute) {
          requirePaymentMethodSupported(row.componentKey, input.billingRoute);
        }
      }
      const workflows = readinessWorkflows(transaction, options);
      const result = await workflows.updateProviderBinding({
        organizationId: organization,
        principalId: principal.principalId,
        workerHostId,
        bindingId,
        expectedVersion,
        input,
        metadata,
        now: new Date(),
      });
      const projection = await bindingProjection(
        transaction,
        organization,
        workerHostId,
        bindingId,
      );
      return jsonResponse(projection, 200, result.replayed);
    },
  );
}

export async function createProviderAuthAttempt(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const bindingId = context.req.param("bindingId") ?? "";
  const input = await parseContract(
    context,
    contractSchemas.WorkerProviderAuthAttemptCreate,
  );
  const browserPublicKey = await requireBrowserPublicKey(
    input.browserPublicKey,
  );
  const metadata = requestMetadataLocal(context);
  return await machineTransaction(
    context,
    options,
    "providerAccount:manageOwn",
    "workerProviderAuth.create",
    async (transaction, organization, principal) => {
      const workflows = readinessWorkflows(transaction, options);
      const result = await workflows.createProviderAuthAttempt({
        organizationId: organization,
        principalId: principal.principalId,
        workerHostId,
        bindingId,
        browserPublicKey,
        metadata,
        now: new Date(),
      });
      const response = contractSchemas.WorkerProviderAuthAttemptCreated.parse(
        result.response,
      );
      // The protected challenge is session-scoped and non-cacheable; it is
      // delivered once here and never again, and never as an event.
      return noStoreJsonResponse(response, 201);
    },
  );
}

export async function checkProviderBinding(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  return await placementAction(
    context,
    options,
    "workerProviderBindings.check",
    contractSchemas.Empty,
    (workflows, base) => workflows.checkProviderBinding(base),
  );
}

export async function signOutProviderBinding(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  return await placementAction(
    context,
    options,
    "workerProviderBindings.signOut",
    contractSchemas.Empty,
    (workflows, base, actor) =>
      workflows.signOutProviderBinding({
        ...base,
        mayManageMachines: actorAllows(actor, "worker:manage"),
      }),
  );
}

export async function chooseProviderBindingAccount(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  return await placementAction(
    context,
    options,
    "workerProviderBindings.chooseAccount",
    contractSchemas.WorkerProviderBindingAccountChoice,
    (workflows, base, _actor, input) =>
      workflows.chooseProviderBindingAccount({
        ...base,
        modelProviderAccountId: input.modelProviderAccountId,
      }),
  );
}

export async function disableProviderBinding(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  return await placementAction(
    context,
    options,
    "workerProviderBindings.disable",
    contractSchemas.Empty,
    (workflows, base) =>
      workflows.setProviderBindingEnabled({ ...base, enabled: false }),
    "worker:manage",
  );
}

export async function enableProviderBinding(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  return await placementAction(
    context,
    options,
    "workerProviderBindings.enable",
    contractSchemas.Empty,
    (workflows, base) =>
      workflows.setProviderBindingEnabled({ ...base, enabled: true }),
    "worker:manage",
  );
}

type PlacementActionBase = {
  organizationId: OrganizationId;
  principalId: string;
  workerHostId: string;
  bindingId: string;
  metadata: { requestId: string; traceId: string };
  now: Date;
};

async function placementAction<Input>(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
  action:
    | "workerProviderBindings.check"
    | "workerProviderBindings.signOut"
    | "workerProviderBindings.chooseAccount"
    | "workerProviderBindings.disable"
    | "workerProviderBindings.enable",
  schema: z.ZodType<Input>,
  run: (
    workflows: ReturnType<typeof readinessWorkflows>,
    base: PlacementActionBase,
    actor: Parameters<typeof actorAllows>[0],
    input: Input,
  ) => Promise<unknown>,
  permission: Parameters<typeof actorAllows>[1] = "providerAccount:manageOwn",
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const bindingId = context.req.param("bindingId") ?? "";
  const idempotencyKey = parseIdempotencyKey(
    context.req.header("Idempotency-Key"),
  );
  const input = await parseContract(context, schema);
  const metadata = requestMetadataLocal(context);
  return await machineTransaction(
    context,
    options,
    permission,
    action,
    async (transaction, organization, principal, actor) => {
      const replay = {
        transaction,
        scope: "organization" as const,
        organizationId: organization,
        principalId: principal.principalId,
      };
      const command = {
        operation: action,
        idempotencyKey,
        target: `${workerHostId}/${bindingId}`,
      };
      const stored = await readScopedCommandReplay({
        replay,
        input,
        metadata: command,
      });
      if (stored) {
        return jsonResponse(
          JSON.parse(new TextDecoder().decode(stored.body)),
          200,
          true,
        );
      }
      const workflows = readinessWorkflows(transaction, options);
      await run(
        workflows,
        {
          organizationId: organization,
          principalId: principal.principalId,
          workerHostId,
          bindingId,
          metadata,
          now: new Date(),
        },
        actor,
        input,
      );
      const projection = await bindingProjection(
        transaction,
        organization,
        workerHostId,
        bindingId,
      );
      await storeScopedCommandReplay({
        replay,
        input,
        metadata: command,
        encoded: {
          status: 200,
          body: new TextEncoder().encode(JSON.stringify(projection)),
          headers: { "content-type": "application/json" },
        },
      });
      return jsonResponse(projection, 200, false);
    },
  );
}

export async function getProviderAuthAttempt(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const bindingId = context.req.param("bindingId") ?? "";
  const authAttemptId = context.req.param("authAttemptId") ?? "";
  return await machineTransaction(
    context,
    options,
    "providerAccount:manageOwn",
    "workerProviderAuth.get",
    async (transaction, organization, principal) => {
      const workflows = readinessWorkflows(transaction, options);
      const result = await workflows.getProviderAuthAttempt({
        organizationId: organization,
        principalId: principal.principalId,
        workerHostId,
        bindingId,
        authAttemptId,
        now: new Date(),
      });
      const response = contractSchemas.WorkerProviderAuthAttempt.parse(
        result.response,
      );
      return noStoreJsonResponse(response, 200);
    },
  );
}

export async function submitProviderSignInCode(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const bindingId = context.req.param("bindingId") ?? "";
  const authAttemptId = context.req.param("authAttemptId") ?? "";
  const codeEnvelope = await parseSignInCodeSubmission(context);
  const metadata = requestMetadataLocal(context);
  return await machineTransaction(
    context,
    options,
    "providerAccount:manageOwn",
    "workerProviderAuth.submitCode",
    async (transaction, organization, principal) => {
      const workflows = readinessWorkflows(transaction, options);
      const result = await workflows.submitSignInCode({
        organizationId: organization,
        principalId: principal.principalId,
        workerHostId,
        bindingId,
        authAttemptId,
        codeEnvelope,
        metadata,
        now: new Date(),
      });
      return noStoreJsonResponse(
        contractSchemas.WorkerProviderAuthAttempt.parse(result.response),
        200,
      );
    },
  );
}

export async function cancelProviderAuthAttempt(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const bindingId = context.req.param("bindingId") ?? "";
  const authAttemptId = context.req.param("authAttemptId") ?? "";
  await parseContract(context, contractSchemas.Empty);
  const metadata = requestMetadataLocal(context);
  return await machineTransaction(
    context,
    options,
    "providerAccount:manageOwn",
    "workerProviderAuth.cancel",
    async (transaction, organization, principal) => {
      const workflows = readinessWorkflows(transaction, options);
      const result = await workflows.cancelProviderAuthAttempt({
        organizationId: organization,
        principalId: principal.principalId,
        workerHostId,
        bindingId,
        authAttemptId,
        metadata,
        now: new Date(),
      });
      const response = contractSchemas.WorkerProviderAuthAttempt.parse(
        result.response,
      );
      return jsonResponse(response, 200, result.replayed);
    },
  );
}

export async function reportProviderAuth(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const authAttemptId = context.req.param("id") ?? "";
  const input = await parseProviderAuthReport(context);
  const metadata = requestMetadataLocal(context);
  const result = await workerTransaction(
    options.database,
    context.req.raw.headers,
    async (transaction, identity) => {
      const workflows = readinessWorkflows(transaction, options);
      return await workflows.reportProviderAuth({
        identity: {
          tokenHash: identity.tokenHash,
          host: {
            id: identity.host.id,
            organizationId: identity.host.organization_id,
            principalId: identity.host.principal_id,
            credentialGeneration: identity.host.credential_generation,
          },
        },
        authAttemptId,
        input,
        metadata,
        now: new Date(),
      });
    },
  );
  if (result.refusedReason) {
    throw new StandardError({
      code: "AUTH_FORBIDDEN",
      params: { reason: result.refusedReason },
    });
  }
  const response = contractSchemas.WorkerProviderAuthAttempt.parse(
    result.response,
  );
  return noStoreJsonResponse(response, 200);
}

export function requireIfMatchVersion(
  context: Context<{ Variables: AuthVariables }>,
): number {
  const version = parseStrongIfMatch(context.req.header("If-Match"));
  if (version === undefined) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  return version;
}

export function requestMetadataLocal(
  context: Context<{ Variables: AuthVariables }>,
) {
  return {
    requestId:
      suppliedCorrelationId(context.req.header("X-Bakery-Request-Id")) ??
        crypto.randomUUID(),
    traceId: suppliedCorrelationId(context.req.header("X-Bakery-Trace-Id")) ??
      crypto.randomUUID(),
  };
}

async function bindingProjection(
  transaction: MachineTransactionClient,
  organizationId: OrganizationId,
  workerHostId: string,
  bindingId: string,
): Promise<Record<string, unknown>> {
  const rows = await transaction.query<Record<string, unknown>>(
    `select id, worker_host_id as "workerHostId", component_key as "componentKey",
            provider, billing_route as "billingRoute", enabled,
            auth_mode as "authMode", credential_location as "credentialLocation",
            model_provider_account_id as "modelProviderAccountId",
            auth_generation as "authGeneration",
            last_checked_at as "lastCheckedAt", safe_problem as "safeProblem"
     from bakery.worker_provider_bindings
     where organization_id = $1 and worker_host_id = $2 and id = $3`,
    [organizationId, workerHostId, bindingId],
  );
  const row = rows.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return contractSchemas.WorkerProviderBinding.parse({
    ...row,
    paymentMethodSupported: paymentMethodSupported(
      String(row.componentKey),
      String(row.billingRoute),
    ),
    lastCheckedAt: row.lastCheckedAt ? iso(row.lastCheckedAt as Date) : null,
  }) as unknown as Record<string, unknown>;
}
