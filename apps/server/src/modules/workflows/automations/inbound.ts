import {
  parseIdempotencyKey,
  StandardError,
  unprocessable,
} from "@bakery/contracts/http";
import { canonicalJson, sha256Hex } from "../../../platform/canonical-json.ts";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../../platform/database.ts";
import { checkFormValues } from "./form-values.ts";
import { hasActiveRun } from "./overlap.ts";
import { type StartedRun, startFiringIn } from "./start.ts";
import {
  type FormTrigger,
  parseTrigger,
  TriggerError,
  type WebhookTrigger,
} from "./trigger.ts";
import { secretMatches } from "./trigger-secret.ts";

export type InboundKind = "webhook" | "form";

export type InboundCall = Readonly<{
  automationId: string;
  kind: InboundKind;
  secret: string | null;
  idempotencyKey: string | null;
  body: unknown;
}>;

type LocatedRow = {
  organization_id: string;
  enabled: boolean;
  active_version_id: string | null;
  trigger: unknown;
};

type PriorDelivery = {
  delivery_digest: string;
  delivery_receipt: StartedRun | null;
};

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null &&
    !Array.isArray(value);
}

function triggerOfKind(
  stored: unknown,
  kind: InboundKind,
): WebhookTrigger | FormTrigger | null {
  try {
    const trigger = parseTrigger(stored);
    return trigger.type === kind && (trigger.type === "webhook" ||
        trigger.type === "form")
      ? trigger
      : null;
  } catch (error) {
    if (error instanceof TriggerError) return null;
    throw error;
  }
}

export function inboundInputs(
  trigger: WebhookTrigger | FormTrigger,
  body: unknown,
): Record<string, unknown> {
  const sent = plainObject(body) ? body : {};
  if (trigger.type === "form") {
    return checkFormValues(trigger.fields, sent.values);
  }
  if (!plainObject(sent.payload)) {
    throw unprocessable(["payload"], "payload_not_object");
  }
  return sent.payload;
}

async function priorDelivery(
  transaction: PgTransactionClient,
  located: LocatedRow,
  call: InboundCall,
  key: string,
): Promise<PriorDelivery | undefined> {
  const prior = await transaction.query<PriorDelivery>(
    `select f.delivery_digest, f.delivery_receipt
       from bakery.automation_firings f
       join bakery.automation_versions v
         on v.organization_id = f.organization_id
        and v.id = f.automation_version_id
      where f.organization_id = $1 and v.automation_id = $2
        and f.delivery_key = $3`,
    [located.organization_id, call.automationId, key],
  );
  return prior.rows[0];
}

type Authenticated = Readonly<{
  located: LocatedRow & { active_version_id: string };
  trigger: WebhookTrigger | FormTrigger;
}>;

async function authenticate(
  transaction: PgTransactionClient,
  call: InboundCall,
  lock: "lock" | "read",
): Promise<Authenticated> {
  const found = (await transaction.query<LocatedRow>(
    `select d.organization_id, d.enabled, d.active_version_id, v.trigger
         from bakery.automation_definitions d
         left join bakery.automation_versions v
           on v.organization_id = d.organization_id
          and v.id = d.active_version_id
        where d.id = $1
        ${lock === "lock" ? "for update of d" : ""}`,
    [call.automationId],
  )).rows[0];
  const trigger = found === undefined
    ? null
    : triggerOfKind(found.trigger, call.kind);
  const authentic = await secretMatches(
    call.secret,
    trigger?.secretDigest ?? null,
  );
  if (
    found === undefined || trigger === null || !authentic ||
    !found.enabled || found.active_version_id === null
  ) throw new StandardError({ code: "AUTH_INVALID" });
  return {
    located: { ...found, active_version_id: found.active_version_id },
    trigger,
  };
}

export async function startFromTrigger(
  database: PgDatabase,
  call: InboundCall,
): Promise<StartedRun> {
  return await withPgTransaction(database, async (transaction) => {
    await authenticate(transaction, call, "read");
    const { located, trigger } = await authenticate(transaction, call, "lock");

    const key = call.idempotencyKey === null
      ? null
      : parseIdempotencyKey(call.idempotencyKey);
    const inputs = inboundInputs(trigger, call.body);
    const digest = await sha256Hex(
      canonicalJson({ kind: call.kind, body: call.body }),
    );
    if (key !== null) {
      const prior = await priorDelivery(transaction, located, call, key);
      if (prior !== undefined) {
        if (
          prior.delivery_digest !== digest || prior.delivery_receipt === null
        ) {
          throw new StandardError({ code: "IDEMPOTENCY_PAYLOAD_MISMATCH" });
        }
        return prior.delivery_receipt;
      }
    }
    if (
      await hasActiveRun(
        transaction,
        located.organization_id,
        call.automationId,
      )
    ) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "automation_run_active" },
      });
    }
    const firing = await transaction.query<{ id: string }>(
      `insert into bakery.automation_firings (
         organization_id, automation_version_id, scheduled_at, status, pending,
         skipped_count, delivery_key, delivery_digest
       ) values ($1, $2, clock_timestamp(), 'queued', true, 0, $3, $4)
       returning id`,
      [
        located.organization_id,
        located.active_version_id,
        key,
        key === null ? null : digest,
      ],
    );
    const firingId = firing.rows[0]!.id;
    const outcome = await startFiringIn(transaction, firingId, {
      inputs,
      refusals: "throw",
    });
    if (outcome.kind !== "started") {
      throw new Error("AUTOMATION_TRIGGER_NOT_STARTED");
    }
    if (key !== null) {
      await transaction.query(
        `update bakery.automation_firings
            set delivery_receipt = $2::jsonb
          where id = $1`,
        [firingId, JSON.stringify(outcome.run)],
      );
    }
    return outcome.run;
  });
}
