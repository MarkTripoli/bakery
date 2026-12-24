import type { ActionContext } from "@bakery/contracts/action-registry";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  CHECK_RUN_COLUMNS,
  type CheckRunOutput,
  type CheckRunReadRow,
  toCheckRun,
} from "./postgres.ts";

type EvidenceRow = { content: Uint8Array | null };

async function readCheckRunRow(
  transaction: PgTransactionClient,
  organizationId: string,
  checkRunId: string,
): Promise<CheckRunReadRow> {
  const result = await transaction.query<CheckRunReadRow>(
    `select ${CHECK_RUN_COLUMNS},
      (
        select pull_request.id
          from bakery.pull_requests as pull_request
         where pull_request.organization_id = check_runs.organization_id
           and pull_request.run_id = check_runs.run_id
           and pull_request.head_sha = check_runs.head_sha
         order by pull_request.provider_number asc
         limit 1
      ) as pull_request_id
       from bakery.check_runs
      where organization_id = $1 and id = $2`,
    [organizationId, checkRunId],
  );
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return row;
}

async function readEvidenceOutput(
  transaction: PgTransactionClient,
  organizationId: string,
  evidenceVersionId: string | null,
): Promise<string> {
  if (evidenceVersionId === null) return "";
  const result = await transaction.query<EvidenceRow>(
    `select content
       from bakery.artifact_versions
      where organization_id = $1 and id = $2`,
    [organizationId, evidenceVersionId],
  );
  const content = result.rows[0]?.content;
  return content ? new TextDecoder().decode(content) : "";
}

function isFailedCommand(check: CheckRunOutput): boolean {
  return check.kind === "command" && check.result === "failed";
}

export async function readCheckRun(
  context: ActionContext,
): Promise<CheckRunOutput> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const checkRunId = context.params.id;
  if (!checkRunId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const check = toCheckRun(
    await readCheckRunRow(transaction, organizationId, checkRunId),
  );
  if (!isFailedCommand(check)) return check;
  return {
    ...check,
    failingCommand: check.checkId,
    failingOutput: await readEvidenceOutput(
      transaction,
      organizationId,
      check.evidenceVersionId,
    ),
  };
}
