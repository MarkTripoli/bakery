import type { PgTransactionClient } from "../../platform/database.ts";

type EvidenceRef = Readonly<{
  artifactId: string;
  versionId: string;
  sha256: string;
}>;

export type PublicationEvidenceRequest = Readonly<{
  organizationId: string;
  taskId: string;
  headSha: string;
  evidence: readonly EvidenceRef[];
  conditions: readonly string[];
}>;

type Condition = Readonly<{ name: string; value: string }>;

type EvidenceRow = Readonly<{
  sha256: string;
  publicationStatus: string;
  subjectHeadSha: string | null;
  metadata: Readonly<Record<string, unknown>> | null;
}>;

const CONDITION = /^([A-Za-z][A-Za-z0-9]{0,63})=([^\s=]{1,128})$/;

export function parsePublicationConditions(
  conditions: readonly string[],
): readonly Condition[] | null {
  const parsed: Condition[] = [];
  for (const text of conditions) {
    const match = CONDITION.exec(text);
    if (match === null) return null;
    parsed.push({ name: match[1]!, value: match[2]! });
  }
  return parsed;
}

function readFact(
  metadata: EvidenceRow["metadata"],
  name: string,
): string | undefined {
  if (metadata === null) return undefined;
  if (name === "status") {
    const verdict = metadata["documentVerdict"];
    return typeof verdict === "string" ? verdict : undefined;
  }
  if (name === "phaseCount") {
    const phases = metadata["documentPhases"];
    return Array.isArray(phases) ? String(phases.length) : undefined;
  }
  return undefined;
}

export async function publicationEvidenceRefusals(
  transaction: PgTransactionClient,
  request: PublicationEvidenceRequest,
): Promise<readonly string[]> {
  const conditions = parsePublicationConditions(request.conditions);
  if (conditions === null) return ["evidence_condition_malformed"];
  if (request.evidence.length === 0) {
    return conditions.length === 0 ? [] : ["evidence_missing"];
  }
  const refusals: string[] = [];
  for (const reference of request.evidence) {
    const row = (await transaction.query<EvidenceRow>(
      `select version.sha256,
              version.publication_status as "publicationStatus",
              version.subject_revision as "subjectHeadSha",
              version.metadata
         from bakery.artifact_versions version
        where version.organization_id = $1 and version.task_id = $2
          and version.artifact_id = $3 and version.id = $4`,
      [
        request.organizationId,
        request.taskId,
        reference.artifactId,
        reference.versionId,
      ],
    )).rows[0];
    if (row === undefined || row.sha256 !== reference.sha256) {
      refusals.push(`evidence_unknown:${reference.versionId}`);
      continue;
    }
    if (row.publicationStatus !== "current") {
      refusals.push(`evidence_not_current:${reference.versionId}`);
      continue;
    }
    if (row.subjectHeadSha !== request.headSha) {
      refusals.push(`evidence_stale:${reference.versionId}`);
      continue;
    }
    for (const condition of conditions) {
      if (readFact(row.metadata, condition.name) !== condition.value) {
        refusals.push(
          `evidence_fact_unmet:${reference.versionId}:${condition.name}`,
        );
      }
    }
  }
  return refusals;
}
