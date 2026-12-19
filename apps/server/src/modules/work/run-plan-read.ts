import type { z } from "zod";
import { documentPhaseSections } from "@bakery/contracts/artifact-kinds";
import type { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import { assertStoredBytes } from "../knowledge/stored-bytes.ts";

export type RunPlan = z.output<typeof contractSchemas.RunPlan>;

/** The artifact kind the plan step publishes its document as. */
export const RUN_PLAN_ARTIFACT_TYPE = "bakery-plan";

/** The route that returns a run's plan, as an approval links to it. */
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

/**
 * The plan document of one run: the newest published version of the run's
 * `bakery-plan` artifact, which is the version the build step is handed
 * (`planArtifact`). A version never changes once published, so the answer is
 * the same while the run waits for approval, after it is approved and after the
 * run has moved on or ended.
 *
 * The bytes are checked against the digest and size the version records before
 * they are returned, as every other read of a stored version is.
 */
export async function readRunPlan(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<RunPlan> {
  const run = await transaction.query<{ id: string }>(
    `select id from bakery.workflow_runs where organization_id = $1 and id = $2`,
    [organizationId, runId],
  );
  if (run.rows.length === 0) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const found = (await transaction.query<PlanRow>(
    `select version.id, version.artifact_id, version.revision,
            version.sha256, version.size_bytes, version.content,
            version.blob_id, version.purged_at
       from bakery.artifact_versions version
       join bakery.artifacts artifact
         on artifact.organization_id = version.organization_id
        and artifact.id = version.artifact_id
      where version.organization_id = $1 and version.run_id = $2
        and artifact.artifact_type = $3
        and version.publication_status = 'current'
      order by version.created_at desc, version.id desc
      limit 1`,
    [organizationId, runId, RUN_PLAN_ARTIFACT_TYPE],
  )).rows[0];
  if (found === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (found.purged_at !== null) {
    throw new StandardError({ code: "ARTIFACT_CONTENT_EXPIRED" });
  }
  // A plan is a short document and is stored with its version. A version that
  // names a blob instead is not one this route can serve.
  if (found.blob_id !== null || found.content === null) {
    throw new StandardError({ code: "INTERNAL" });
  }
  const bytes = new Uint8Array(found.content);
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
