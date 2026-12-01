import type { Context } from "hono";
import { CODING_AGENT_COMPONENT_KEYS } from "@bakery/contracts/coding-agents";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { AuthVariables } from "../auth/middleware.ts";
import type { OrganizationActor } from "../auth/application/authority.ts";
import { authorize } from "../auth/application/authorize.ts";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import { escapeIlikePattern } from "../../platform/like-pattern.ts";
import { jsonResponse } from "./http.ts";
import {
  machineTransaction,
  type MachineTransactionClient,
  parseCursorQuery,
  parsePageLimit,
} from "./machines.ts";
import { iso } from "./shared.ts";
import type { ExecutionRouteOptions } from "./shared.ts";

type SignInStatus = "signed_in" | "signed_out" | "off" | "checking";

type SignInScope = Readonly<{
  organizationId: string;
  callerId: string;
  workerHostId: string | null;
  status: SignInStatus | null;
  search: string | null;
  afterId: string | null;
  ownerId: string | null;
  limit: number;
}>;

type SignInRow = {
  id: string;
  workerHostId: string;
  machineName: string;
  personId: string;
  personName: string;
  accountId: string;
  componentKey: string;
  provider: string;
  plan: string | null;
  status: SignInStatus;
  lastCheckedAt: Date | null;
  disabledAt: Date | null;
  disabledById: string | null;
  disabledByName: string | null;
  signedOutAt: Date | null;
  signedOutOnRequest: boolean;
  signedOutById: string | null;
  signedOutByName: string | null;
};

const AGENT_BY_COMPONENT: ReadonlyMap<string, string> = new Map(
  Object.entries(CODING_AGENT_COMPONENT_KEYS).map(([agentKey, component]) => [
    component,
    agentKey,
  ]),
);

const SIGN_INS_SQL = `with sign_ins as (
  select binding.id, binding.worker_host_id as "workerHostId",
         host.name as "machineName", person.id as "personId",
         person.display_name as "personName", account.id as "accountId",
         binding.component_key as "componentKey", binding.provider,
         account.plan,
         case
           when not binding.enabled then 'off'
           when exists (
             select 1 from bakery.worker_provider_auth_attempts attempt
             where attempt.worker_provider_binding_id = binding.id
               and attempt.state in ('pending', 'challenge_issued')
           ) then 'checking'
           when binding.safe_problem is null then 'signed_in'
           else 'signed_out'
         end as status,
         binding.last_checked_at as "lastCheckedAt",
         binding.disabled_at as "disabledAt",
         disabler.id as "disabledById",
         disabler.display_name as "disabledByName",
         binding.signed_out_at as "signedOutAt",
         binding.safe_problem = 'signed_out_on_request'
           as "signedOutOnRequest",
         signer.id as "signedOutById",
         signer.display_name as "signedOutByName"
    from bakery.worker_provider_bindings binding
    join bakery.model_provider_accounts account
      on account.organization_id = binding.organization_id
     and account.id = binding.model_provider_account_id
    join bakery.principals person on person.id = account.owner_principal_id
    join bakery.worker_hosts host
      on host.organization_id = binding.organization_id
     and host.id = binding.worker_host_id
    left join bakery.principals disabler
      on disabler.id = binding.disabled_by_principal_id
    left join bakery.principals signer
      on signer.id = binding.signed_out_by_principal_id
   where binding.organization_id = $1
     and host.archived_at is null and host.status <> 'revoked'
     and ($2::uuid is null or binding.worker_host_id = $2)
)`;

async function readSignIns(
  transaction: MachineTransactionClient,
  scope: SignInScope,
): Promise<SignInRow[]> {
  const pattern = scope.search === null
    ? null
    : `%${escapeIlikePattern(scope.search)}%`;
  if (scope.afterId !== null) {
    const anchor = await transaction.query(
      `${SIGN_INS_SQL} select 1 from sign_ins
        where id = $3 and ($4::uuid is null or "personId" = $4)`,
      [scope.organizationId, scope.workerHostId, scope.afterId, scope.ownerId],
    );
    if (anchor.rows.length === 0) {
      throw new StandardError({ code: "INVALID_CURSOR" });
    }
  }
  const rows = await transaction.query<SignInRow>(
    `${SIGN_INS_SQL}
     select * from sign_ins
      where ($3::text is null or status = $3)
        and ($7::uuid is null or "personId" = $7)
        and ($4::text is null or "personName" ilike $4 escape '\\'
             or "machineName" ilike $4 escape '\\')
        and ($5::uuid is null or (lower("personName"), lower("machineName"), id) > (
          select lower(anchor."personName"), lower(anchor."machineName"), anchor.id
            from sign_ins anchor where anchor.id = $5
        ))
      order by lower("personName"), lower("machineName"), id
      limit $6`,
    [
      scope.organizationId,
      scope.workerHostId,
      scope.status,
      pattern,
      scope.afterId,
      scope.limit,
      scope.ownerId,
    ],
  );
  return rows.rows;
}

function signInProjection(row: SignInRow, callerId: string) {
  const mine = row.personId === callerId;
  const turnedOff = row.status === "off" && row.disabledAt !== null;
  const signedOut = row.status === "signed_out" && row.signedOutOnRequest &&
    row.signedOutAt !== null;
  const change = turnedOff
    ? {
      changeKind: "turned_off" as const,
      changedById: row.disabledById,
      changedByName: row.disabledByName,
      changedAt: row.disabledAt,
    }
    : signedOut
    ? {
      changeKind: "signed_out" as const,
      changedById: row.signedOutById,
      changedByName: row.signedOutByName,
      changedAt: row.signedOutAt,
    }
    : null;
  return contractSchemas.ProviderSignIn.parse({
    id: row.id,
    workerHostId: row.workerHostId,
    machineName: row.machineName,
    personId: row.personId,
    personName: row.personName,
    mine,
    modelProviderAccountId: mine ? row.accountId : null,
    agentKey: AGENT_BY_COMPONENT.get(row.componentKey) ??
      row.componentKey.replace(/^harness\./u, ""),
    provider: row.provider,
    plan: row.plan,
    status: row.status,
    lastCheckedAt: row.lastCheckedAt ? iso(row.lastCheckedAt) : null,
    changeKind: change?.changeKind ?? null,
    changedById: change?.changedById ?? null,
    changedByName: change?.changedByName ?? null,
    changedAt: change?.changedAt ? iso(change.changedAt) : null,
  });
}

async function signInPage(
  transaction: MachineTransactionClient,
  secret: ExecutionRouteOptions["secret"],
  binding: CursorBinding,
  scope: Omit<SignInScope, "afterId">,
  cursor: string | undefined,
): Promise<Response> {
  const position = await decodeCursor(secret, cursor, binding);
  const rows = await readSignIns(transaction, {
    ...scope,
    afterId: position?.id ?? null,
    limit: scope.limit + 1,
  });
  const visible = rows.slice(0, scope.limit);
  const last = visible.at(-1);
  const nextCursor = rows.length > scope.limit && last
    ? await encodeCursor(secret, binding, {
      position: 0,
      iteration: 0,
      id: last.id,
    })
    : null;
  return jsonResponse(
    contractSchemas["Page<ProviderSignIn>"].parse({
      items: visible.map((row) => signInProjection(row, scope.callerId)),
      nextCursor,
    }),
    200,
    false,
  );
}

export function seesEveryone(actor: OrganizationActor): boolean {
  try {
    authorize(actor, "worker:manage", {
      action: "workerProviderBindings.listAll",
    });
    return true;
  } catch (denied) {
    if (
      denied instanceof StandardError &&
      (denied.code === "AUTH_FORBIDDEN" ||
        denied.code === "INSUFFICIENT_SCOPE")
    ) {
      return false;
    }
    throw denied;
  }
}

const SIGN_IN_ORDERING = "personName:asc,machineName:asc,id:asc";

function parseSignInQuery(context: Context<{ Variables: AuthVariables }>) {
  const search = new URL(context.req.url).searchParams;
  const allowed = new Set(["q", "status", "cursor", "limit"]);
  if ([...search.keys()].some((key) => !allowed.has(key))) {
    throw new StandardError({ code: "MALFORMED_REQUEST" });
  }
  const single = (name: string) => {
    const values = search.getAll(name);
    if (values.length > 1) {
      throw new StandardError({ code: "MALFORMED_REQUEST" });
    }
    return values[0];
  };
  const q = single("q");
  const status = single("status");
  const cursor = single("cursor");
  const limit = parsePageLimit(single("limit"));
  const parsed = contractSchemas.ProviderSignInQuery.safeParse({
    ...(q === undefined ? {} : { q }),
    ...(status === undefined ? {} : { status }),
    ...(cursor === undefined ? {} : { cursor }),
    limit,
  });
  if (!parsed.success) {
    throw new StandardError({ code: "MALFORMED_REQUEST", cause: parsed.error });
  }
  return {
    search: parsed.data.q ?? null,
    status: (parsed.data.status ?? null) as SignInStatus | null,
    cursor: parsed.data.cursor,
    limit,
  };
}

export async function listAllSignIns(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const query = parseSignInQuery(context);
  return await machineTransaction(
    context,
    options,
    "worker:manage",
    "workerProviderBindings.listAll",
    async (transaction, organization, principal) =>
      await signInPage(
        transaction,
        options.secret,
        {
          action: "workerProviderBindings.listAll",
          organizationId: organization,
          principalId: principal.principalId,
          ordering: SIGN_IN_ORDERING,
          filters: JSON.stringify({ q: query.search, status: query.status }),
          schemaVersion: 1,
        },
        {
          organizationId: organization,
          callerId: principal.principalId,
          workerHostId: null,
          ownerId: null,
          status: query.status,
          search: query.search,
          limit: query.limit,
        },
        query.cursor,
      ),
  );
}

export async function listMachineSignIns(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const { cursor, limit } = parseCursorQuery(context);
  return await machineTransaction(
    context,
    options,
    "worker:read",
    "workerProviderBindings.listSignIns",
    async (transaction, organization, principal, actor) => {
      const everyone = seesEveryone(actor);
      const hosts = await transaction.query(
        `select 1 from bakery.worker_hosts
          where organization_id = $1 and id::text = $2`,
        [organization, workerHostId],
      );
      if (hosts.rows.length === 0) {
        throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      }
      return await signInPage(
        transaction,
        options.secret,
        {
          action: "workerProviderBindings.listSignIns",
          organizationId: organization,
          principalId: principal.principalId,
          ordering: SIGN_IN_ORDERING,
          filters: JSON.stringify({
            workerHostId,
            everyone,
          }),
          schemaVersion: 1,
        },
        {
          organizationId: organization,
          callerId: principal.principalId,
          workerHostId,
          ownerId: everyone ? null : principal.principalId,
          status: null,
          search: null,
          limit,
        },
        cursor,
      );
    },
  );
}
