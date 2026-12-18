import type { StructuredPullRequestDescription } from "@bakery/contracts/artifact-kinds";
import type { PgTransactionClient } from "../../platform/database.ts";

const DESCRIPTION_MAX_CODE_POINTS = 65_536;

type DescriptionRef = Readonly<{
  artifactId: string;
  versionId: string;
  sha256: string;
}>;

type DescriptionRow = Readonly<{
  sha256: string;
  publicationStatus: string;
  mediaType: string;
  content: Uint8Array | null;
}>;

export type PullRequestDescription =
  | Readonly<{ kind: "read"; text: string }>
  | Readonly<{ kind: "refused"; reason: string }>;

export async function readPullRequestDescription(
  transaction: PgTransactionClient,
  request: Readonly<{
    organizationId: string;
    taskId: string;
    reference: DescriptionRef;
  }>,
): Promise<PullRequestDescription> {
  const row = (await transaction.query<DescriptionRow>(
    `select version.sha256, version.publication_status as "publicationStatus",
            version.media_type as "mediaType", version.content
       from bakery.artifact_versions version
      where version.organization_id = $1 and version.task_id = $2
        and version.artifact_id = $3 and version.id = $4`,
    [
      request.organizationId,
      request.taskId,
      request.reference.artifactId,
      request.reference.versionId,
    ],
  )).rows[0];
  if (row === undefined || row.sha256 !== request.reference.sha256) {
    return { kind: "refused", reason: "description_unknown" };
  }
  if (row.publicationStatus !== "current") {
    return { kind: "refused", reason: "description_not_current" };
  }
  if (!row.mediaType.startsWith("text/") || row.content === null) {
    return { kind: "refused", reason: "description_not_text" };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(row.content);
  } catch {
    return { kind: "refused", reason: "description_not_text" };
  }
  if (text.trim() === "") {
    return { kind: "refused", reason: "description_blank" };
  }
  if ([...text].length > DESCRIPTION_MAX_CODE_POINTS) {
    return { kind: "refused", reason: "description_too_long" };
  }
  return { kind: "read", text };
}

export function descriptionMismatch(
  structured: Extract<StructuredPullRequestDescription, { kind: "valid" }>,
  headSha: string | undefined,
): string | null {
  return headSha === undefined ||
      headSha.toLowerCase().startsWith(structured.evidenceSha)
    ? null
    : "description_evidence_not_for_head";
}

export function pullRequestRepositoryContext(
  owner: string,
  name: string,
): string {
  return `The repository is ${owner}/${name} on GitHub. Link its issues as https://github.com/${owner}/${name}/issues/<number> and its files as https://github.com/${owner}/${name}/blob/<commit>/<path>.`;
}

export function pullRequestHeadContext(revision: string): string {
  return `The head commit is ${revision}, so the evidence section is headed "## Evidence @ ${
    revision.slice(0, 10)
  }".`;
}
