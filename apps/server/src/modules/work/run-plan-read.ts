import type { z } from "zod";
import { documentPhaseSections } from "@bakery/contracts/artifact-kinds";
import type { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { assertStoredBytes } from "../knowledge/stored-bytes.ts";

export type RunPlan = z.output<typeof contractSchemas.RunPlan>;

export const RUN_PLAN_ARTIFACT_TYPE = "bakery-plan";

export const runPlanPath = (runId: string): string => `/v1/runs/${runId}/plan`;

type PlanRow = {
  id: string;
  artifact_id: string;
  revision: number | string;
  sha256: string;
  size_bytes: number | string;
  content: Buffer | null;
  blob_id: string | null;
  purged_at: Date | string | null;
};

export function runPlanVersionSql(
  organization: string,
  run: string,
  kind: string,
): string {
  return `(select version.id
       from bakery.run_steps step
       join bakery.workflow_runs plan_run
         on plan_run.organization_id = step.organization_id
        and plan_run.id = step.run_id
       left join bakery.workflow_versions plan_definition
         on plan_definition.organization_id = plan_run.organization_id
        and plan_definition.id = plan_run.workflow_version_id
       join bakery.artifact_versions version
         on version.organization_id = step.organization_id
        and version.id::text = step.output #>> '{artifacts,0,versionId}'
       join bakery.artifacts artifact
         on artifact.organization_id = version.organization_id
        and artifact.id = version.artifact_id
      where step.organization_id = ${organization} and step.run_id = ${run}
        and (artifact.artifact_type = ${kind} or exists (
          select 1
            from jsonb_array_elements(
                   case when jsonb_typeof(plan_definition.normalized_spec -> 'steps') = 'array'
                        then plan_definition.normalized_spec -> 'steps'
                        else '[]'::jsonb end) as declared(spec)
           cross join jsonb_array_elements(
                   case when jsonb_typeof(declared.spec -> 'outputs') = 'array'
                        then declared.spec -> 'outputs'
                        else '[]'::jsonb end) as declared_output(item)
           where declared.spec ->> 'id' = step.step_key
             and declared_output.item ->> 'kind' = ${kind}))
      order by step.position desc, step.iteration desc
      limit 1)`;
}

export async function publishedPlanVersionId(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<string | null> {
  const found = await transaction.query<{ id: string | null }>(
    `select ${runPlanVersionSql("$1", "$2", "$3")} as id`,
    [organizationId, runId, RUN_PLAN_ARTIFACT_TYPE],
  );
  return found.rows[0]?.id ?? null;
}

async function approvedPlanVersionId(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<string | null> {
  const asked = await transaction.query<{ plan_version_id: string }>(
    `select question.plan_version_id
       from bakery.questions question
      where question.organization_id = $1 and question.run_id = $2
        and question.kind = 'approval'
        and question.plan_version_id is not null
      order by (question.status = 'answered'
                and question.decision = 'approve') desc,
               question.created_at desc, question.id desc
      limit 1`,
    [organizationId, runId],
  );
  return asked.rows[0]?.plan_version_id ??
    await publishedPlanVersionId(transaction, organizationId, runId);
}

export async function readRunPlan(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
  blobStore?: OrganizationBlobStore,
): Promise<RunPlan> {
  const run = await transaction.query<{ id: string }>(
    `select id from bakery.workflow_runs where organization_id = $1 and id = $2`,
    [organizationId, runId],
  );
  if (run.rows.length === 0) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const versionId = await approvedPlanVersionId(
    transaction,
    organizationId,
    runId,
  );
  if (versionId === null) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const found = (await transaction.query<PlanRow>(
    `select version.id, version.artifact_id, version.revision,
            version.sha256, version.size_bytes, version.content,
            version.blob_id, version.purged_at
       from bakery.artifact_versions version
      where version.organization_id = $1 and version.id = $2`,
    [organizationId, versionId],
  )).rows[0];
  if (found === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (found.purged_at !== null) {
    throw new StandardError({ code: "ARTIFACT_CONTENT_EXPIRED" });
  }
  let bytes: Uint8Array;
  if (found.content !== null) {
    bytes = new Uint8Array(found.content);
  } else if (found.blob_id !== null && blobStore !== undefined) {
    bytes = await blobStore.read(
      organizationId,
      found.sha256,
      Number(found.size_bytes),
    );
  } else {
    throw new StandardError({ code: "ARTIFACT_CONTENT_EXPIRED" });
  }
  await assertStoredBytes(
    { size_bytes: Number(found.size_bytes), sha256: found.sha256 },
    bytes,
    { mismatch: "content-mismatch" },
  );
  const text = new TextDecoder().decode(bytes);
  return {
    runId,
    artifactId: found.artifact_id,
    versionId: found.id,
    revision: Number(found.revision),
    sha256: found.sha256,
    text,
    phases: [...documentPhaseSections(text) ?? []],
  };
}
