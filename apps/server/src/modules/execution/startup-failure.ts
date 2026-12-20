import { type Context } from "hono";
import { contractSchemas } from "@bakery/contracts/contracts";
import { parseContract } from "./http.ts";
import { noStoreJsonResponse } from "./machines.ts";
import {
  linkCodeHash,
  normalizeShortCode,
} from "./link-codes.ts";
import {
  linkRefusal,
  requestSource,
  spendLinkAttempt,
} from "./link.ts";
import {
  type ExecutionRouteOptions,
  sha256Hex,
  withPgTransaction,
} from "./shared.ts";
import { cleanReportedText, startupFixStep } from "./startup-failure-fields.ts";

const TEN_MINUTES_MS = 10 * 60 * 1000;
const REPORT_PER_SOURCE = { max: 30, windowMs: TEN_MINUTES_MS };
const REPORT_PER_CODE = { max: 10, windowMs: TEN_MINUTES_MS };

export async function reportStartupFailure(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const input = await parseContract(
    context,
    contractSchemas.WorkerStartupFailureReport,
  );
  await spendLinkAttempt(
    options,
    `startup:source:${requestSource(context)}`,
    REPORT_PER_SOURCE,
  );
  const shortCode = normalizeShortCode(input.setupCode);
  const column = shortCode === null ? "token_hash" : "link_code_hash";
  const hash = shortCode === null
    ? await sha256Hex(input.setupCode)
    : await linkCodeHash(shortCode);
  await spendLinkAttempt(options, `startup:code:${hash}`, REPORT_PER_CODE);
  const path = input.path === undefined ? null : cleanReportedText(input.path);
  const stored = path === "" ? null : path;
  const message = cleanReportedText(input.message);
  return await withPgTransaction(options.database, async (transaction) => {
    const rows = await transaction.query<{
      id: string;
      expires_at: Date;
      consumed_at: Date | null;
      canceled_at: Date | null;
      reported: boolean;
      now: Date;
    }>(
      `select id, expires_at, consumed_at, canceled_at,
              startup_failure_reported_at is not null as reported,
              clock_timestamp() as now
       from bakery.worker_enrollments
       where ${column} = $1
       for update`,
      [hash],
    );
    const row = rows.rows[0];
    if (!row) throw linkRefusal("not_found");
    if (row.consumed_at) throw linkRefusal("used");
    if (row.canceled_at || row.expires_at <= row.now) {
      throw linkRefusal("expired");
    }
    if (row.reported) {
      return noStoreJsonResponse(
        contractSchemas.WorkerStartupFailureReceipt.parse({
          state: "already_recorded",
        }),
        200,
      );
    }
    await transaction.query(
      `update bakery.worker_enrollments
       set startup_failure_code = $2,
           startup_failure_path = $3,
           startup_failure_message = $4,
           startup_failure_fix_step = $5,
           startup_failure_reported_at = clock_timestamp(),
           updated_at = current_timestamp,
           version = version + 1
       where id = $1 and startup_failure_reported_at is null`,
      [
        row.id,
        input.reason,
        stored,
        message,
        startupFixStep(input.reason, stored),
      ],
    );
    return noStoreJsonResponse(
      contractSchemas.WorkerStartupFailureReceipt.parse({ state: "recorded" }),
      201,
    );
  }, context.req.raw.signal);
}
