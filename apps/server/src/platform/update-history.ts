import { appendAudit } from "@bakery/persistence/event-audit";
import {
  UpdateFailurePolicy,
  UpdateFailurePolicySchema,
} from "@bakery/contracts/installation-settings";
import {
  FAILURE_EVENT_KINDS,
  MOVE_EVENT_KINDS,
  UPDATE_EVENT_KINDS,
} from "../../../../scripts/deploy/release-contract.mjs";
import type { PgTransactionClient } from "./database.ts";

/**
 * The update policy and the update history (issue #59 slice 3, server asks 2,
 * 3, 7 and 14). Like pausing work (update-pause.ts), both are asked of the
 * database by the launcher as the database owner, never through Bakery's API:
 * an answer at the terminal is needed exactly when Bakery's own pages may be
 * broken. Bakery reads the history back for the Updates page.
 */

export const UPDATE_EVENT_OPERATION = "installation.update.event";

export const UpdateEventKind = UPDATE_EVENT_KINDS;
export type UpdateEventKind =
  (typeof UpdateEventKind)[keyof typeof UpdateEventKind];

export const MOVE_KINDS: readonly UpdateEventKind[] = MOVE_EVENT_KINDS;

export const FAILURE_KINDS: readonly UpdateEventKind[] = FAILURE_EVENT_KINDS;

/** One event, as the launcher sends it. */
export type UpdateEventInput = {
  /** Made by the launcher, so sending the same event again records it once. */
  readonly id: string;
  readonly kind: UpdateEventKind;
  readonly occurredAt: Date;
  /** The operating-system user at the terminal; null when Bakery did it by itself. */
  readonly byName: string | null;
  readonly fromRelease: string | null;
  readonly toRelease: string | null;
  /** The launcher's first line for a refusal. */
  readonly detail: string | null;
};

export type UpdatePolicy = { readonly onFailure: UpdateFailurePolicy };

type Query = Pick<PgTransactionClient, "query">;

/**
 * What to do when an update is not healthy. A missing or unreadable choice is
 * `go_back`: when nothing says to wait for a person, an unhealthy update is
 * undone by itself.
 */
export async function readUpdatePolicy(
  transaction: Query,
): Promise<UpdatePolicy> {
  const result = await transaction.query<{ policy: string }>(
    `select update_failure_policy as "policy"
       from bakery.installation_settings where id = true`,
  );
  const parsed = UpdateFailurePolicySchema.safeParse(result.rows[0]?.policy);
  return {
    onFailure: parsed.success ? parsed.data : UpdateFailurePolicy.GoBack,
  };
}

/**
 * Records one event for Bakery's update history. Sending the same id again
 * changes nothing and says so, because the launcher resends what it could not
 * record at once.
 */
export async function recordUpdateEvent(
  transaction: PgTransactionClient,
  input: UpdateEventInput,
): Promise<{ readonly recorded: boolean }> {
  const inserted = await transaction.query(
    `insert into bakery.installation_update_history
       (id, kind, occurred_at, by_name, from_release, to_release, detail)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (id) do nothing`,
    [
      input.id,
      input.kind,
      input.occurredAt,
      input.byName,
      input.fromRelease,
      input.toRelease,
      input.detail,
    ],
  );
  const recorded = (inserted.rowCount ?? 0) > 0;
  if (recorded) {
    const requestId = `update:${input.id}`;
    await appendAudit(transaction, {
      organizationId: null,
      principalId: null,
      operation: UPDATE_EVENT_OPERATION,
      resourceType: "installation_update_history",
      resourceId: input.id,
      requestId,
      traceId: requestId,
      // Words and release ids only, like the pause's audit rows.
      details: {
        kind: input.kind,
        byName: input.byName,
        fromRelease: input.fromRelease,
        toRelease: input.toRelease,
      },
    });
  }
  return { recorded };
}
