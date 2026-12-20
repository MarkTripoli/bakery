import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { readStoredVersionBytes } from "../knowledge/reads.ts";
import type { GitHubAppClient } from "../integrations/github-app.ts";
import {
  PR_EVIDENCE_BRANCH,
  prEvidenceStillPath,
  stillsEvidenceSection,
} from "./pr-evidence-stills.ts";

export type StillFile = Readonly<{ file: string; content: Uint8Array }>;

const STILL_NAME =
  /^[A-Za-z0-9][A-Za-z0-9._-]*-(desktop|phone)-(light|dark)(-scrolled)?\.png$/;

export async function readHeadStills(
  transaction: PgTransactionClient,
  request: Readonly<{
    organizationId: string;
    taskId: string;
    headSha: string;
  }>,
  blobStore?: OrganizationBlobStore,
): Promise<readonly StillFile[]> {
  const rows = (await transaction.query<{
    name: string;
    content: Buffer | null;
    blob_id: string | null;
    sha256: string;
    size_bytes: number;
  }>(
    `select artifact.name, version.content, version.blob_id, version.sha256,
            version.size_bytes::integer as size_bytes
       from bakery.artifact_versions version
       join bakery.artifacts artifact
         on artifact.organization_id = version.organization_id
        and artifact.id = version.artifact_id
      where version.organization_id = $1 and version.task_id = $2
        and version.subject_revision = $3
        and version.publication_status = 'current'
        and version.media_type = 'image/png'
      order by artifact.name`,
    [request.organizationId, request.taskId, request.headSha],
  )).rows;
  const stills: StillFile[] = [];
  for (
    const row of rows.filter((candidate) => STILL_NAME.test(candidate.name))
  ) {
    stills.push({
      file: row.name,
      content: await readStoredVersionBytes(
        blobStore,
        request.organizationId,
        row,
      ),
    });
  }
  return stills;
}

export async function publishStills(
  github: Pick<GitHubAppClient, "commitNewFile">,
  request: Readonly<{
    token: string;
    fullName: string;
    pullRequestNumber: number;
    headSha: string;
    stills: readonly StillFile[];
  }>,
  signal: AbortSignal,
): Promise<string> {
  if (request.stills.length === 0) return "";
  const [owner, repository] = request.fullName.split("/");
  let evidenceCommitSha: string | null = null;
  for (const still of request.stills) {
    const outcome = await github.commitNewFile({
      token: request.token,
      fullName: request.fullName,
      branch: PR_EVIDENCE_BRANCH,
      path: prEvidenceStillPath(
        request.pullRequestNumber,
        request.headSha,
        still.file,
      ),
      message:
        `evidence: ${still.file} for pr-${request.pullRequestNumber} at ${request.headSha}`,
      content: still.content,
    }, signal);
    if (outcome.kind === "refused") {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "pr_evidence_commit_refused" },
      });
    }
    evidenceCommitSha = outcome.commitSha;
  }
  return stillsEvidenceSection({
    owner: owner!,
    repository: repository!,
    pullRequestNumber: request.pullRequestNumber,
    headSha: request.headSha,
    evidenceCommitSha: evidenceCommitSha!,
    stills: request.stills.map((still) => ({ file: still.file })),
  });
}

export function withStillsSection(body: string, section: string): string {
  return section === "" ? body : `${body.trimEnd()}\n\n${section}\n`;
}
