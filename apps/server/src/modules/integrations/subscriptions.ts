import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError, unprocessable } from "@bakery/contracts/http";
import { IntegrationsImplementedAction as Action } from "@bakery/contracts/implemented-actions";
import { appendDomainEvent } from "@bakery/persistence";
import { decodeCursor } from "../../platform/cursor.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import { authorize } from "../auth/application/authorize.ts";
import { recordAuthAudit } from "../auth/application/audit.ts";
import { organizationActor } from "./auth-attempts.ts";
import {
  cursorCreatedAt,
  DEFAULT_LIMIT,
  keysetPage,
  listBinding,
} from "./connections.ts";
import { holdsExternalActionGrant } from "./invoke.ts";
import { connectionPath, requireExpectedVersion } from "./updates.ts";
import { WEBHOOK_ENDPOINT_KIND } from "./destinations.ts";

type Subscription = z.output<
  typeof contractSchemas.IntegrationEventSubscription
>;
type SubscriptionCreate = z.output<
  typeof contractSchemas.IntegrationSubscriptionCreate
>;
type SubscriptionUpdate = z.output<
  typeof contractSchemas.IntegrationSubscriptionUpdate
>;
type CursorQuery = z.output<typeof contractSchemas.CursorQuery>;

const SUBSCRIPTION_CHANGED = "integration.subscription_changed";
const TIMESTAMP = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

const subscriptionColumns = `subscription.id,
  subscription.organization_id as "organizationId",
  subscription.connection_id as "integrationConnectionId",
  array(select source.source_resource_id
          from bakery.integration_event_subscription_sources as source
         where source.organization_id = subscription.organization_id
           and source.subscription_id = subscription.id
         order by source.source_resource_id) as "sourceResourceIds",
  subscription.event_kinds as "eventTypes",
  subscription.projection_id as "projectionId",
  subscription.destination_id as "destinationResourceId",
  subscription.action_id as "actionId",
  subscription.action_version as "actionVersion",
  subscription.sender_principal_id as "senderPrincipalId",
  subscription.status = 'active' as enabled,
  subscription.authorization_revision as "policyRevision",
  coalesce((select case delivery.status
                     when 'confirmed' then 'confirmed'
                     when 'uncertain' then 'uncertain'
                     when 'failed' then 'failed'
                     when 'refused' then 'failed'
                     else 'pending'
                   end
              from bakery.integration_deliveries as delivery
             where delivery.organization_id = subscription.organization_id
               and delivery.subscription_id = subscription.id
             order by delivery.created_at desc, delivery.attempt desc
             limit 1), 'none') as "lastDeliveryStatus",
  to_char(subscription.revoked_at at time zone 'UTC', ${TIMESTAMP})
    as "archivedAt",
  to_char(subscription.created_at at time zone 'UTC', ${TIMESTAMP})
    as "createdAt",
  to_char(subscription.updated_at at time zone 'UTC', ${TIMESTAMP})
    as "updatedAt",
  subscription.version`;

function subscriptionPath(context: ActionContext): string {
  const parsed = contractSchemas.IdPath.safeParse({
    id: context.params.subscriptionId,
  });
  if (!parsed.success) throw new StandardError({ code: "MALFORMED_REQUEST" });
  return parsed.data.id;
}

export function authorizeSubscriptionRead(context: ActionContext): void {
  const { actor } = organizationActor(context);
  authorize(actor, "integrationSubscription:read", {
    action: Action.IntegrationSubscriptionsList,
  });
  authorize(actor, "integrationResource:read", {
    action: Action.IntegrationSubscriptionsList,
  });
}

async function requireConnection(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string,
  lock: "" | "for share" = "",
): Promise<{ installationId: string }> {
  const result = await transaction.query<{ installation_id: string }>(
    `select installation_id from bakery.integration_connections
      where organization_id = $1 and id = $2 and archived_at is null
      ${lock}`,
    [organizationId, connectionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return { installationId: row.installation_id };
}

async function readSubscription(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string,
  subscriptionId: string,
): Promise<Subscription> {
  const result = await transaction.query<Subscription>(
    `select ${subscriptionColumns}
       from bakery.integration_event_subscriptions as subscription
      where subscription.organization_id = $1
        and subscription.connection_id = $2 and subscription.id = $3`,
    [organizationId, connectionId, subscriptionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return contractSchemas.IntegrationEventSubscription.parse(row);
}

function distinct<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

async function requireSources(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string,
  sourceIds: readonly string[],
): Promise<void> {
  const found = await transaction.query<{ id: string }>(
    `select id from bakery.integration_resources
      where organization_id = $1 and connection_id = $2 and id = any($3::uuid[])
        and kind <> $4 and archived_at is null`,
    [organizationId, connectionId, sourceIds, WEBHOOK_ENDPOINT_KIND],
  );
  if (found.rows.length !== sourceIds.length) {
    throw unprocessable(
      ["sourceResourceIds"],
      "Choose resources of this connection that are still connected.",
    );
  }
}

async function requireDestination(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string,
  destinationId: string,
): Promise<void> {
  const found = await transaction.query(
    `select 1 from bakery.integration_destinations
      where organization_id = $1 and connection_id = $2 and id = $3
        and tombstoned_at is null`,
    [organizationId, connectionId, destinationId],
  );
  if (found.rows.length === 0) {
    throw unprocessable(
      ["destinationResourceId"],
      "Choose a destination of this connection that has not been removed.",
    );
  }
}

async function requireSender(
  transaction: PgTransactionClient,
  organizationId: string,
  principalId: string,
): Promise<{ role: string | null }> {
  const found = await transaction.query<{ role: string | null }>(
    `select membership.role
       from bakery.organization_memberships as membership
       join bakery.principals as principal
         on principal.id = membership.principal_id
      where membership.organization_id = $1 and membership.principal_id = $2
        and membership.status = 'active' and principal.disabled_at is null`,
    [organizationId, principalId],
  );
  const row = found.rows[0];
  if (row === undefined) {
    throw unprocessable(
      ["senderPrincipalId"],
      "Choose an active member of this organization as the sender.",
    );
  }
  return { role: row.role };
}

async function writeSources(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string,
  subscriptionId: string,
  sourceIds: readonly string[],
): Promise<void> {
  await transaction.query(
    `delete from bakery.integration_event_subscription_sources
      where organization_id = $1 and subscription_id = $2`,
    [organizationId, subscriptionId],
  );
  await transaction.query(
    `insert into bakery.integration_event_subscription_sources (
       organization_id, subscription_id, connection_id, source_resource_id
     ) select $1, $2, $3, unnest($4::uuid[])`,
    [organizationId, subscriptionId, connectionId, sourceIds],
  );
}

type Activation = Readonly<{
  organizationId: string;
  connectionId: string;
  subscriptionId: string;
  destinationId: string;
  actionId: string;
  actionVersion: number;
  senderPrincipalId: string;
}>;

async function requireActivation(
  transaction: PgTransactionClient,
  activation: Activation,
): Promise<void> {
  const refuse = (detail: string) => unprocessable(["enabled"], detail);
  const live = await transaction.query(
    `select 1
       from bakery.integration_connections as connection
       join bakery.integration_installations as installation
         on installation.id = connection.installation_id
      where connection.organization_id = $1 and connection.id = $2
        and connection.status = 'enabled' and installation.status = 'enabled'`,
    [activation.organizationId, activation.connectionId],
  );
  if (live.rows.length === 0) {
    throw refuse("The connection must be enabled before events can be sent.");
  }
  const sources = await transaction.query(
    `select 1
       from bakery.integration_event_subscription_sources as source
       join bakery.integration_resources as resource
         on resource.organization_id = source.organization_id
        and resource.id = source.source_resource_id
      where source.organization_id = $1 and source.subscription_id = $2
        and (not resource.selected or not resource.available
          or resource.archived_at is not null)`,
    [activation.organizationId, activation.subscriptionId],
  );
  if (sources.rows.length > 0) {
    throw refuse("Every source must be selected and still available.");
  }
  const destination = await transaction.query(
    `select 1 from bakery.integration_destinations
      where organization_id = $1 and id = $2 and status = 'active'
        and tombstoned_at is null`,
    [activation.organizationId, activation.destinationId],
  );
  if (destination.rows.length === 0) {
    throw refuse(
      "The destination must be turned on before events can be sent.",
    );
  }
  const { role } = await requireSender(
    transaction,
    activation.organizationId,
    activation.senderPrincipalId,
  );
  const granted = await holdsExternalActionGrant(transaction, {
    organizationId: activation.organizationId,
    connectionId: activation.connectionId,
    capability: activation.actionId,
    resourceId: activation.destinationId,
    principalId: activation.senderPrincipalId,
    role,
    actionVersion: activation.actionVersion,
  });
  if (!granted) {
    throw refuse(
      "The sender needs a grant for this action on this destination first.",
    );
  }
}

async function announce(
  context: ActionContext,
  organizationId: string,
  principalId: string,
  operation: string,
  subscription: Subscription,
): Promise<void> {
  const value = context as ActionContext & {
    transaction: PgTransactionClient;
    traceId?: string;
  };
  await recordAuthAudit(value.transaction, value, {
    organizationId,
    principalId,
    operation,
    resourceType: "integration_event_subscription",
    resourceId: subscription.id,
    details: {
      connectionId: subscription.integrationConnectionId,
      enabled: subscription.enabled,
      archived: subscription.archivedAt !== null,
      policyRevision: subscription.policyRevision,
    },
  });
  await appendDomainEvent(value.transaction, {
    organizationId,
    eventType: SUBSCRIPTION_CHANGED,
    aggregateId: subscription.id,
    aggregateVersion: subscription.version,
    payload: {
      resourceId: subscription.id,
      resourceVersion: subscription.version,
    },
    traceId: value.traceId,
  });
}

export async function createSubscription(
  context: ActionContext,
  input: SubscriptionCreate,
): Promise<Subscription> {
  const { context: value, actor } = organizationActor(context);
  const connectionId = connectionPath(value);
  const { transaction } = value;
  const { installationId } = await requireConnection(
    transaction,
    actor.organizationId,
    connectionId,
    "for share",
  );
  const sourceIds = distinct(input.sourceResourceIds);
  await requireSources(
    transaction,
    actor.organizationId,
    connectionId,
    sourceIds,
  );
  await requireDestination(
    transaction,
    actor.organizationId,
    connectionId,
    input.destinationResourceId,
  );
  await requireSender(
    transaction,
    actor.organizationId,
    input.senderPrincipalId,
  );
  const id = crypto.randomUUID();
  await transaction.query(
    `insert into bakery.integration_event_subscriptions (
       id, organization_id, connection_id, installation_id, destination_id,
       event_kinds, authorization_revision, status, projection_id, action_id,
       action_version, sender_principal_id, created_at, updated_at, version
     ) values ($1, $2, $3, $4, $5, $6, 1, 'disabled', $7, $8, $9, $10,
       now(), now(), 1)`,
    [
      id,
      actor.organizationId,
      connectionId,
      installationId,
      input.destinationResourceId,
      distinct(input.eventTypes),
      input.projectionId,
      input.actionId,
      input.actionVersion,
      input.senderPrincipalId,
    ],
  );
  await writeSources(
    transaction,
    actor.organizationId,
    connectionId,
    id,
    sourceIds,
  );
  const created = await readSubscription(
    transaction,
    actor.organizationId,
    connectionId,
    id,
  );
  await announce(
    value,
    actor.organizationId,
    actor.subject.principalId,
    Action.IntegrationSubscriptionsCreate,
    created,
  );
  return created;
}

export async function getSubscription(
  context: ActionContext,
): Promise<Subscription> {
  const { context: value, actor } = organizationActor(context);
  const connectionId = connectionPath(value);
  const subscriptionId = subscriptionPath(value);
  await requireConnection(
    value.transaction,
    actor.organizationId,
    connectionId,
  );
  return await readSubscription(
    value.transaction,
    actor.organizationId,
    connectionId,
    subscriptionId,
  );
}

export function createSubscriptionListHandler(cursorSecret: string) {
  return async function listSubscriptions(
    context: ActionContext,
    input: CursorQuery,
  ): Promise<{ items: Subscription[]; nextCursor: string | null }> {
    const { context: value, actor } = organizationActor(context);
    const connectionId = connectionPath(value);
    const binding = await listBinding(
      Action.IntegrationSubscriptionsList,
      actor,
      { connectionId },
    );
    const position = await decodeCursor(cursorSecret, input.cursor, binding);
    await requireConnection(
      value.transaction,
      actor.organizationId,
      connectionId,
    );
    const result = await value.transaction.query<
      Subscription & { cursorCreatedAt: string }
    >(
      `select ${subscriptionColumns}, ${cursorCreatedAt("subscription")}
         from bakery.integration_event_subscriptions as subscription
        where subscription.organization_id = $1
          and subscription.connection_id = $2
          and ($3::timestamptz is null
            or (subscription.created_at, subscription.id) < ($3, $4::uuid))
        order by subscription.created_at desc, subscription.id desc
        limit $5`,
      [
        actor.organizationId,
        connectionId,
        position?.createdAt ?? null,
        position?.id ?? null,
        (input.limit ?? DEFAULT_LIMIT) + 1,
      ],
    );
    const page = await keysetPage(
      cursorSecret,
      binding,
      input.limit,
      result.rows,
    );
    return {
      items: page.rows.map(({ cursorCreatedAt: _, ...row }) =>
        contractSchemas.IntegrationEventSubscription.parse(row)
      ),
      nextCursor: page.nextCursor,
    };
  };
}

type CurrentRow = {
  status: string;
  archived: boolean;
  version: number;
  destination_id: string;
  action_id: string;
  action_version: number;
  sender_principal_id: string;
};

function nothingToChange(input: SubscriptionUpdate): boolean {
  return Object.values(input).every((field) => field === undefined);
}

export async function updateSubscription(
  context: ActionContext,
  input: SubscriptionUpdate,
): Promise<Subscription> {
  const { context: value, actor } = organizationActor(context);
  const connectionId = connectionPath(value);
  const subscriptionId = subscriptionPath(value);
  const expectedVersion = requireExpectedVersion(value);
  const { transaction } = value;
  if (nothingToChange(input)) {
    throw unprocessable(["enabled"], "Change at least one field.");
  }
  await requireConnection(
    transaction,
    actor.organizationId,
    connectionId,
    "for share",
  );
  const current = await transaction.query<CurrentRow>(
    `select status, revoked_at is not null as archived, version,
            destination_id, action_id, action_version, sender_principal_id
       from bakery.integration_event_subscriptions
      where organization_id = $1 and connection_id = $2 and id = $3
      for update`,
    [actor.organizationId, connectionId, subscriptionId],
  );
  const row = current.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (row.version !== expectedVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  if (row.archived) throw new StandardError({ code: "STATE_CONFLICT" });
  if (input.sourceResourceIds !== undefined) {
    const sourceIds = distinct(input.sourceResourceIds);
    await requireSources(
      transaction,
      actor.organizationId,
      connectionId,
      sourceIds,
    );
    await writeSources(
      transaction,
      actor.organizationId,
      connectionId,
      subscriptionId,
      sourceIds,
    );
  }
  if (
    input.destinationResourceId !== undefined &&
    input.destinationResourceId !== row.destination_id
  ) {
    const history = await transaction.query(
      `select 1 from bakery.integration_deliveries
        where organization_id = $1 and subscription_id = $2 limit 1`,
      [actor.organizationId, subscriptionId],
    );
    if (history.rows.length > 0) {
      throw new StandardError({ code: "STATE_CONFLICT" });
    }
  }
  if (input.destinationResourceId !== undefined) {
    await requireDestination(
      transaction,
      actor.organizationId,
      connectionId,
      input.destinationResourceId,
    );
  }
  if (input.senderPrincipalId !== undefined) {
    await requireSender(
      transaction,
      actor.organizationId,
      input.senderPrincipalId,
    );
  }
  const archived = input.archived === true;
  const enabled = !archived && (input.enabled ?? row.status === "active");
  if (enabled) {
    await requireActivation(transaction, {
      organizationId: actor.organizationId,
      connectionId,
      subscriptionId,
      destinationId: input.destinationResourceId ?? row.destination_id,
      actionId: input.actionId ?? row.action_id,
      actionVersion: input.actionVersion ?? row.action_version,
      senderPrincipalId: input.senderPrincipalId ?? row.sender_principal_id,
    });
  }
  const status = archived ? "revoked" : enabled ? "active" : "disabled";
  await transaction.query(
    `update bakery.integration_event_subscriptions
        set event_kinds = coalesce($4::text[], event_kinds),
            projection_id = coalesce($5, projection_id),
            destination_id = coalesce($6::uuid, destination_id),
            action_id = coalesce($7, action_id),
            action_version = coalesce($8::integer, action_version),
            sender_principal_id = coalesce($9::uuid, sender_principal_id),
            status = $10,
            revoked_at = case when $11 then now() else revoked_at end,
            authorization_revision = authorization_revision + 1,
            version = version + 1, updated_at = now()
      where organization_id = $1 and connection_id = $2 and id = $3`,
    [
      actor.organizationId,
      connectionId,
      subscriptionId,
      input.eventTypes === undefined ? null : distinct(input.eventTypes),
      input.projectionId ?? null,
      input.destinationResourceId ?? null,
      input.actionId ?? null,
      input.actionVersion ?? null,
      input.senderPrincipalId ?? null,
      status,
      archived,
    ],
  );
  await transaction.query(
    `update bakery.integration_deliveries
        set status = 'failed', outcome_code = 'policy_changed',
            updated_at = now(), version = version + 1
      where organization_id = $1 and subscription_id = $2
        and status = 'deferred'`,
    [actor.organizationId, subscriptionId],
  );
  const updated = await readSubscription(
    transaction,
    actor.organizationId,
    connectionId,
    subscriptionId,
  );
  await announce(
    value,
    actor.organizationId,
    actor.subject.principalId,
    Action.IntegrationSubscriptionsUpdate,
    updated,
  );
  return updated;
}
