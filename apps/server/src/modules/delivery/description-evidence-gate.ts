import { structuredPullRequestDescription } from "@bakery/contracts/artifact-kinds";
import {
  type EvidenceInput,
  evidenceRefusal,
} from "@bakery/contracts/evidence-table";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  evidenceInputOf,
  readVerificationEvidence,
} from "./verification-evidence.ts";

export function descriptionEvidenceRefusalOf(
  text: string,
  recorded: EvidenceInput,
): string | null {
  const structured = structuredPullRequestDescription(text);
  if (structured.kind === "invalid") return null;
  const refusal = evidenceRefusal(structured.body, recorded);
  return refusal === null ? null : `${refusal.reason}: ${refusal.message}`;
}

export async function assertDescriptionEvidence(
  transaction: PgTransactionClient,
  input: {
    readonly organizationId: string;
    readonly runStepId: string | null;
    readonly kindKey: string;
    readonly kindRevision: number;
    readonly content: Uint8Array;
  },
): Promise<void> {
  if (input.runStepId === null) return;
  const found = await transaction.query<
    { runId: string; revision: string | null }
  >(
    `select step.run_id as "runId", job.input->>'revision' as revision
       from bakery.run_steps step
       join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
      where step.organization_id = $1 and step.id = $2
        and job.input ? 'revision'
      order by job.created_at desc, job.id desc
      limit 1`,
    [input.organizationId, input.runStepId],
  );
  const row = found.rows[0];
  if (row === undefined || row.revision === null || row.revision === "") return;
  const evidence = await readVerificationEvidence(transaction, {
    organizationId: input.organizationId,
    runId: row.runId,
    revision: row.revision,
  });
  const message = descriptionEvidenceRefusalOf(
    new TextDecoder().decode(input.content),
    evidenceInputOf(evidence),
  );
  if (message === null) return;
  throw new StandardError({
    code: "UNPROCESSABLE",
    params: {
      field: "content",
      reason: "kind_rule_refused",
      issues: [{ path: ["content"], code: "kind_rule_refused", message }],
      kind: input.kindKey,
      revision: input.kindRevision,
      rule: "pullRequestEvidence",
      detail: "content",
      unavailable: "false",
    },
  });
}
