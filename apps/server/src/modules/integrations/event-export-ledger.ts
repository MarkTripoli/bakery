import type { PgDatabase } from "../../platform/database.ts";
import type { DeliveryLedger } from "./event-export-dispatch.ts";

export function createPostgresDeliveryLedger(
  database: PgDatabase,
): DeliveryLedger {
  return {
    async record(input) {
      const result = await database.query<{ id: string }>(
        `insert into bakery.integration_deliveries
           (id, organization_id, subscription_id, destination_id,
            source_event_id, event_kind, attempt, delivery_identity,
            payload_digest, status, acknowledgement_state, attempted_at,
            created_at, updated_at, version)
         values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8,
                 'pending', 'uncertain', now(), now(), now(), 1)
         returning id`,
        [
          input.organizationId,
          input.subscriptionId,
          input.destinationId,
          input.sourceEventId,
          input.eventKind,
          input.attempt,
          input.deliveryIdentity,
          input.payloadDigest,
        ],
      );
      const id = result.rows[0]?.id;
      if (typeof id !== "string") {
        throw new Error("INTEGRATION_DELIVERY_NOT_RECORDED");
      }
      return { deliveryId: id };
    },

    async settle(input) {
      await database.query(
        `update bakery.integration_deliveries
            set status = $2,
                acknowledgement_state = $3,
                response_status = $4,
                outcome_code = $5,
                not_before = $6,
                settled_at = now(),
                updated_at = now(),
                version = version + 1
          where id = $1`,
        [
          input.deliveryId,
          input.status,
          input.acknowledgementState,
          input.responseStatus,
          input.outcomeCode,
          input.notBefore,
        ],
      );
    },
  };
}

export async function recordRefusal(
  database: PgDatabase,
  input: {
    readonly organizationId: string;
    readonly subscriptionId: string;
    readonly destinationId: string;
    readonly sourceEventId: string;
    readonly eventKind: string;
    readonly attempt: number;
    readonly deliveryIdentity: string;
    readonly payloadDigest: string;
    readonly outcomeCode: string;
    readonly deferUntil: Date | null;
  },
): Promise<void> {
  await database.query(
    `insert into bakery.integration_deliveries
       (id, organization_id, subscription_id, destination_id,
        source_event_id, event_kind, attempt, delivery_identity,
        payload_digest, status, acknowledgement_state, outcome_code,
        not_before, settled_at, created_at, updated_at, version)
     values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8,
             case when $10::timestamptz is null then 'failed' else 'deferred' end,
             'refused', $9, $10, now(), now(), now(), 1)
     on conflict (subscription_id, source_event_id, attempt) do nothing`,
    [
      input.organizationId,
      input.subscriptionId,
      input.destinationId,
      input.sourceEventId,
      input.eventKind,
      input.attempt,
      input.deliveryIdentity,
      input.payloadDigest,
      input.outcomeCode,
      input.deferUntil,
    ],
  );
}

export async function claimForRetry(
  database: PgDatabase,
  deliveryId: string,
): Promise<boolean> {
  const claimed = await database.query<{ id: string }>(
    `update bakery.integration_deliveries
        set status = 'superseded', updated_at = now(), version = version + 1
      where id = $1 and status in ('uncertain', 'pending', 'deferred', 'superseded')
        and (status <> 'superseded' or updated_at < now() - interval '15 minutes')
      returning id`,
    [deliveryId],
  );
  return claimed.rows.length === 1;
}

export async function settleSupersededRefusal(
  database: PgDatabase,
  deliveryId: string,
  outcomeCode: string,
): Promise<void> {
  await database.query(
    `update bakery.integration_deliveries
        set status = 'failed', outcome_code = $2, settled_at = now(),
            updated_at = now(), version = version + 1
      where id = $1 and status = 'superseded'`,
    [deliveryId, outcomeCode],
  );
}
