import type { Inngest } from "inngest";
import type { PgDatabase } from "../../platform/database.ts";
import type { LocalReceiver } from "./destination-safety.ts";
import { holdsExternalActionGrant } from "./invoke.ts";
import type {
  ActiveIntegrationRegistry,
  AuthoritySnapshotPort,
} from "../catalog/integration-gate.ts";
import {
  deliveryIdentity,
  type DeliveryTransport,
  dispatchEventExport,
  retryDelayMs,
} from "./event-export-dispatch.ts";
import {
  DELIVERY_HEADER,
  SIGNATURE_HEADER,
  signWebhookDelivery,
  TIMESTAMP_HEADER,
} from "./webhook-signature.ts";
import {
  claimForRetry,
  createPostgresDeliveryLedger,
  recordRefusal,
  settleSupersededRefusal,
} from "./event-export-ledger.ts";

const EXPORT_FUNCTION_ID = "bakery-integration-event-export";

const EXPORT_SWEEP_CRON = "*/2 * * * *";

const EXPORT_MAX_ATTEMPTS = 8;

export const EXPORT_FAN_OUT_LIMIT = 50;

const INTERRUPTED_SEND_AFTER = "15 minutes";

const ROW_ALREADY_SETTLED = "authority_changed";

const DISPATCH_ERROR = "dispatch_error";

const PASSING_FAILURES: ReadonlySet<string> = new Set([
  "unresolved",
  "signing_failed",
  DISPATCH_ERROR,
]);

function logDispatchError(
  error: unknown,
  subscriptionId: string,
  sourceEventId: string,
): void {
  console.warn(JSON.stringify({
    event: "integration.event_export.dispatch_error",
    subscriptionId,
    sourceEventId,
    error: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : null,
  }));
}

export function deferUntilFor(reason: string, attempt: number): Date | null {
  if (!PASSING_FAILURES.has(reason)) return null;
  return new Date(Date.now() + retryDelayMs(attempt));
}

export type SourceEventRecorded = {
  readonly organizationId: string;
  readonly sourceEventId: string;
  readonly eventKind: string;
  readonly sourceResourceId: string;
  readonly payload: string;
};

type SubscriptionRow = {
  subscription_id: string;
  connection_id: string;
  destination_id: string;
  origin: string;
  path: string;
  destination_status: string;
  sender_principal_id: string;
  action_id: string;
  action_version: number;
  secret_version_id: string;
};

export type ExportRunResult = {
  readonly offered: number;
  readonly dispatched: number;
  readonly refused: number;
  readonly reasons: Readonly<Record<string, number>>;
};

export async function exportSourceEvent(
  dependencies: {
    readonly database: PgDatabase;
    readonly authority: AuthoritySnapshotPort;
    readonly registry: ActiveIntegrationRegistry;
    readonly transport: DeliveryTransport;
    readonly resolve: (host: string) => Promise<readonly string[]>;
    readonly localReceiver?: LocalReceiver;
    readonly secretFor: (secretVersionId: string) => Promise<string>;
  },
  event: SourceEventRecorded,
  options?: {
    readonly retrySubscriptionId?: string;
  },
): Promise<ExportRunResult> {
  const subscriptions = await dependencies.database.query<SubscriptionRow>(
    `select subscription.id as subscription_id,
            subscription.connection_id,
            subscription.destination_id,
            destination.origin,
            destination.path,
            destination.status as destination_status,
            subscription.sender_principal_id,
            subscription.action_id,
            subscription.action_version,
            destination.secret_version_id
       from bakery.integration_event_subscriptions as subscription
       join bakery.integration_destinations as destination
         on destination.organization_id = subscription.organization_id
        and destination.id = subscription.destination_id
       join bakery.integration_connections as connection
         on connection.organization_id = subscription.organization_id
        and connection.id = subscription.connection_id
      where subscription.organization_id = $1
        and exists (
          select 1 from bakery.integration_event_subscription_sources as source
           where source.organization_id = subscription.organization_id
             and source.subscription_id = subscription.id
             and source.source_resource_id = $2
        )
        and subscription.status = 'active'
        and $3 = any(subscription.event_kinds)
        and ($5::uuid is null or subscription.id = $5::uuid)
        and ($5::uuid is not null or not exists (
          select 1 from bakery.integration_deliveries as attempt
           where attempt.subscription_id = subscription.id
             and attempt.source_event_id = $6
        ))
      order by subscription.id
      limit $4`,
    [
      event.organizationId,
      event.sourceResourceId,
      event.eventKind,
      EXPORT_FAN_OUT_LIMIT,
      options?.retrySubscriptionId ?? null,
      event.sourceEventId,
    ],
  );

  const raw = new TextEncoder().encode(event.payload);
  const payloadDigest = await digest(raw);
  const reasons: Record<string, number> = {};
  let dispatched = 0;
  let refused = 0;

  const dispatchOne = async (row: SubscriptionRow, attempt: number) => {
    const secret = await dependencies.secretFor(row.secret_version_id);
    if (secret === "") {
      return { ok: false as const, reason: "signing_failed" as const };
    }
    return await dispatchEventExport({
      snapshot: await loadAuthority(dependencies, event, row),
      subscription: {
        id: row.subscription_id,
        status: "active",
        revokedAt: null,
        eventKinds: [event.eventKind],
      },
      destination: {
        id: row.destination_id,
        status: row.destination_status as "active",
        tombstonedAt: null,
        origin: row.origin,
        path: row.path,
      },
      eventKind: event.eventKind,
      sourceEventId: event.sourceEventId,
      attempt,
      raw,
      payloadDigest,
      sign: async (identity) => {
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = await signWebhookDelivery({
          timestamp,
          deliveryId: identity,
          raw,
          secret: new TextEncoder().encode(secret),
        });
        return {
          [SIGNATURE_HEADER]: signature,
          [TIMESTAMP_HEADER]: String(timestamp),
          [DELIVERY_HEADER]: identity,
        };
      },
      resolve: dependencies.resolve,
      localReceiver: dependencies.localReceiver,
      reloadAuthority: () => loadAuthority(dependencies, event, row),
      senderAuthorized: () =>
        senderAuthorized(dependencies.database, event.organizationId, row),
      ledger: createPostgresDeliveryLedger(dependencies.database),
      transport: dependencies.transport,
      now: () => new Date(),
    });
  };

  for (const row of subscriptions.rows) {
    const attempt = await nextAttempt(
      dependencies.database,
      row.subscription_id,
      event.sourceEventId,
    );

    const result = await dispatchOne(row, attempt).catch((error: unknown) => {
      logDispatchError(error, row.subscription_id, event.sourceEventId);
      return { ok: false as const, reason: DISPATCH_ERROR };
    });

    if (result.ok) {
      dispatched += 1;
      continue;
    }
    refused += 1;
    reasons[result.reason] = (reasons[result.reason] ?? 0) + 1;
    if (
      options?.retrySubscriptionId === undefined &&
      result.reason !== ROW_ALREADY_SETTLED
    ) {
      await recordRefusal(dependencies.database, {
        organizationId: event.organizationId,
        subscriptionId: row.subscription_id,
        destinationId: row.destination_id,
        sourceEventId: event.sourceEventId,
        eventKind: event.eventKind,
        attempt,
        deliveryIdentity: await deliveryIdentity({
          subscriptionId: row.subscription_id,
          sourceEventId: event.sourceEventId,
        }),
        payloadDigest,
        outcomeCode: result.reason,
        deferUntil: deferUntilFor(result.reason, attempt),
      });
    }
  }

  return {
    offered: subscriptions.rows.length,
    dispatched,
    refused,
    reasons,
  };
}

async function senderAuthorized(
  database: PgDatabase,
  organizationId: string,
  row: SubscriptionRow,
): Promise<boolean> {
  const member = await database.query<{ role: string | null }>(
    `select membership.role
       from bakery.organization_memberships as membership
       join bakery.principals as principal
         on principal.id = membership.principal_id
      where membership.organization_id = $1 and membership.principal_id = $2
        and membership.status = 'active' and principal.disabled_at is null`,
    [organizationId, row.sender_principal_id],
  );
  const sender = member.rows[0];
  if (sender === undefined) return false;
  return await holdsExternalActionGrant(database, {
    organizationId,
    connectionId: row.connection_id,
    capability: row.action_id,
    actionVersion: row.action_version,
    resourceId: row.destination_id,
    principalId: row.sender_principal_id,
    role: sender.role,
  });
}

async function loadAuthority(
  dependencies: Parameters<typeof exportSourceEvent>[0],
  event: SourceEventRecorded,
  row: SubscriptionRow,
) {
  const snapshot = await dependencies.authority.load({
    organizationId: event.organizationId,
    actorRef: row.sender_principal_id,
    connectionId: row.connection_id,
    resourceId: event.sourceResourceId,
  });
  return snapshot ?? EMPTY_AUTHORITY_PLACEHOLDER(event.organizationId);
}

function EMPTY_AUTHORITY_PLACEHOLDER(organizationId: string) {
  return {
    organizationId,
    actor: { principalId: "", subjectType: "principal", active: false },
    install: undefined,
    connection: { id: "", state: "disabled" },
    resource: undefined,
  } as never;
}

async function nextAttempt(
  database: PgDatabase,
  subscriptionId: string,
  sourceEventId: string,
): Promise<number> {
  const result = await database.query<{ next: number }>(
    `select coalesce(max(attempt), 0) + 1 as next
       from bakery.integration_deliveries
      where subscription_id = $1 and source_event_id = $2`,
    [subscriptionId, sourceEventId],
  );
  return Number(result.rows[0]?.next ?? 1);
}

async function digest(raw: Uint8Array<ArrayBuffer>): Promise<string> {
  const hashed = await crypto.subtle.digest("SHA-256", raw);
  return Array.from(new Uint8Array(hashed))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export const EXPORT_SWEEP_BATCH = 50;

export const EXPORT_DESTINATION_SHARE = 10;

export async function exportPendingIntakeEvents(
  dependencies: Parameters<typeof exportSourceEvent>[0],
  limit = EXPORT_SWEEP_BATCH,
  perDestination = EXPORT_DESTINATION_SHARE,
): Promise<{ readonly offered: number; readonly events: number }> {
  const due = await dependencies.database.query<{
    organization_id: string;
    resource_id: string;
    event_id: string;
    event_kind: string;
    payload: string;
  }>(
    `with candidate as (
       select distinct on (receipt.id, subscription.id)
            route.organization_id,
            route.resource_id,
            receipt.id as event_id,
            receipt.event_kind,
            coalesce(receipt.normalized_projection::text, '{}') as payload,
            subscription.destination_id,
            receipt.received_at as due_at
       from bakery.inbound_event_routes as route
       join bakery.inbound_events as receipt
         on receipt.id = route.inbound_event_id
       join bakery.integration_event_subscription_sources as source
         on source.organization_id = route.organization_id
        and source.source_resource_id = route.resource_id
       join bakery.integration_event_subscriptions as subscription
         on subscription.organization_id = source.organization_id
        and subscription.id = source.subscription_id
        and subscription.status = 'active'
        and receipt.event_kind = any(subscription.event_kinds)
      where route.status = 'completed'
        and not exists (
          select 1 from bakery.integration_deliveries as attempt
           where attempt.subscription_id = subscription.id
             and attempt.source_event_id = receipt.id::text
        )
      order by receipt.id, subscription.id
     ),
     ranked as (
       select candidate.*,
              row_number() over (
                partition by candidate.destination_id
                order by candidate.due_at, candidate.event_id
              ) as destination_rank
         from candidate
     )
     select * from ranked
      where destination_rank <= $2
      order by due_at, event_id
      limit $1`,
    [limit, perDestination],
  );

  let offered = 0;
  for (const row of due.rows) {
    const result = await exportSourceEvent(dependencies, {
      organizationId: row.organization_id,
      sourceEventId: row.event_id,
      eventKind: row.event_kind,
      sourceResourceId: row.resource_id,
      payload: row.payload,
    });
    offered += result.offered;
  }
  return { offered, events: due.rows.length };
}

export async function retryDueUncertainAttempts(
  dependencies: Parameters<typeof exportSourceEvent>[0],
  limit = EXPORT_SWEEP_BATCH,
  perDestination = EXPORT_DESTINATION_SHARE,
): Promise<{ readonly retried: number }> {
  const due = await dependencies.database.query<{
    organization_id: string;
    destination_id: string;
    subscription_id: string;
    source_event_id: string;
    event_kind: string;
    payload: string;
    source_resource_id: string;
    attempt: number;
    delivery_id: string;
    payload_digest: string;
  }>(
    `with candidate as (
     select latest.organization_id,
            latest.destination_id,
            latest.subscription_id,
            latest.source_event_id,
            latest.event_kind,
            latest.payload_digest,
            coalesce(receipt.normalized_projection::text, '{}') as payload,
            (select source.source_resource_id
               from bakery.inbound_event_routes as route
               join bakery.integration_event_subscription_sources as source
                 on source.organization_id = route.organization_id
                and source.source_resource_id = route.resource_id
              where route.inbound_event_id = receipt.id
                and route.organization_id = latest.organization_id
                and source.subscription_id = subscription.id
              order by source.source_resource_id
              limit 1) as source_resource_id,
            latest.id as delivery_id,
            latest.attempt,
            case latest.status
              when 'pending' then latest.attempted_at
              when 'superseded' then latest.updated_at
              else coalesce(latest.not_before, latest.updated_at)
            end as due_at
       from (
         select distinct on (attempt.subscription_id, attempt.source_event_id)
                attempt.*
           from bakery.integration_deliveries as attempt
          order by attempt.subscription_id, attempt.source_event_id,
                   attempt.attempt desc
       ) as latest
       join bakery.integration_event_subscriptions as subscription
         on subscription.organization_id = latest.organization_id
        and subscription.id = latest.subscription_id
       join bakery.inbound_events as receipt
         on receipt.id::text = latest.source_event_id
      where exists (
        select 1 from bakery.inbound_event_routes as route
          join bakery.integration_event_subscription_sources as source
            on source.organization_id = route.organization_id
           and source.source_resource_id = route.resource_id
         where route.inbound_event_id = receipt.id
           and route.organization_id = latest.organization_id
           and source.subscription_id = subscription.id
      )
        and (
          (latest.status in ('uncertain', 'deferred')
            and (latest.not_before is null or latest.not_before <= now()))
          or (latest.status = 'pending'
            and latest.attempted_at < now() - $2::interval)
          or (latest.status = 'superseded'
            and latest.updated_at < now() - $2::interval)
        )
        and subscription.status = 'active'
     ),
     ranked as (
       select candidate.*,
              row_number() over (
                partition by candidate.destination_id
                order by candidate.due_at, candidate.delivery_id
              ) as destination_rank
         from candidate
     )
     select * from ranked
      where destination_rank <= $3
      order by due_at, delivery_id
      limit $1`,
    [limit, INTERRUPTED_SEND_AFTER, perDestination],
  );

  let retried = 0;
  for (const row of due.rows) {
    if (Number(row.attempt) >= EXPORT_MAX_ATTEMPTS) {
      const ledger = createPostgresDeliveryLedger(dependencies.database);
      await ledger.settle({
        deliveryId: row.delivery_id,
        status: "failed",
        acknowledgementState: "uncertain",
        responseStatus: null,
        outcomeCode: "attempts_exhausted",
        notBefore: null,
      }).catch(() => undefined);
      continue;
    }
    const unchanged = await digest(new TextEncoder().encode(row.payload)) ===
      row.payload_digest;
    if (!unchanged) {
      await createPostgresDeliveryLedger(dependencies.database).settle({
        deliveryId: row.delivery_id,
        status: "failed",
        acknowledgementState: "uncertain",
        responseStatus: null,
        outcomeCode: "payload_changed",
        notBefore: null,
      });
      continue;
    }
    if (!await claimForRetry(dependencies.database, row.delivery_id)) {
      continue;
    }
    const result = await exportSourceEvent(
      dependencies,
      {
        organizationId: row.organization_id,
        sourceEventId: row.source_event_id,
        eventKind: row.event_kind,
        sourceResourceId: row.source_resource_id,
        payload: row.payload,
      },
      { retrySubscriptionId: row.subscription_id },
    ).catch((error: unknown) => {
      logDispatchError(error, row.subscription_id, row.source_event_id);
      return null;
    });
    if (result === null || result.dispatched === 0) {
      const reason = result === null
        ? DISPATCH_ERROR
        : Object.keys(result.reasons)[0] ?? "subscription_not_offered";
      const nextAttemptNumber = Number(row.attempt) + 1;
      const deferUntil = deferUntilFor(reason, nextAttemptNumber);
      if (deferUntil === null) {
        await settleSupersededRefusal(
          dependencies.database,
          row.delivery_id,
          reason,
        );
        continue;
      }
      await recordRefusal(dependencies.database, {
        organizationId: row.organization_id,
        subscriptionId: row.subscription_id,
        destinationId: row.destination_id,
        sourceEventId: row.source_event_id,
        eventKind: row.event_kind,
        attempt: nextAttemptNumber,
        deliveryIdentity: await deliveryIdentity({
          subscriptionId: row.subscription_id,
          sourceEventId: row.source_event_id,
        }),
        payloadDigest: row.payload_digest,
        outcomeCode: reason,
        deferUntil,
      });
      continue;
    }
    retried += 1;
  }
  return { retried };
}

export function createIntegrationEventExport(
  options: {
    readonly client: Inngest;
  } & Parameters<typeof exportSourceEvent>[0],
) {
  return options.client.createFunction(
    {
      id: EXPORT_FUNCTION_ID,
      retries: 0,
      concurrency: [{ limit: 5 }],
      triggers: [{ cron: EXPORT_SWEEP_CRON }],
    },
    async ({ step }) =>
      await step.run(
        "export-pending-events",
        async () => {
          const swept = await exportPendingIntakeEvents(options);
          const retried = await retryDueUncertainAttempts(options);
          return { ...swept, retried };
        },
      ),
  );
}

export { retryDelayMs };
