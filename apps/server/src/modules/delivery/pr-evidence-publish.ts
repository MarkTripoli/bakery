import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import type { GitHubAppClient } from "../integrations/github-app.ts";
import {
  PR_EVIDENCE_BRANCH,
  prEvidenceStillPath,
  stillsEvidenceSection,
} from "./pr-evidence-stills.ts";

export type StillFile = Readonly<{ file: string; content: Uint8Array }>;

const STILL_NAME =
  /^[A-Za-z0-9][A-Za-z0-9._-]*-(desktop|phone)-(light|dark)(-scrolled)?\.png$/;

/**
 * The current PNG artifacts of the task that were taken at exactly this head
 * and are named like the specs name their stills.
 */
export async function readHeadStills(
  transaction: PgTransactionClient,
  request: Readonly<{
    organizationId: string;
    taskId: string;
    headSha: string;
  }>,
): Promise<readonly StillFile[]> {
  const rows = (await transaction.query<{
    name: string;
    content: Uint8Array;
  }>(
    `select artifact.name, version.content
       from bakery.artifact_versions version
       join bakery.artifacts artifact
         on artifact.organization_id = version.organization_id
        and artifact.id = version.artifact_id
      where version.organization_id = $1 and version.task_id = $2
        and version.subject_head_sha = $3
        and version.publication_status = 'current'
        and version.media_type = 'image/png'
      order by artifact.name`,
    [request.organizationId, request.taskId, request.headSha],
  )).rows;
  return rows.filter((row) => STILL_NAME.test(row.name)).map((row) => ({
    file: row.name,
    content: row.content,
  }));
}

/**
 * Commits the stills to `pr-evidence` under `pr-<number>/<short head sha>/` and
 * returns the Evidence section that links them pinned to the last of those
 * commits. Returns an empty string, and touches nothing, when there are no
 * stills.
 */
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

/** The description with the stills section after it, or unchanged without one. */
export function withStillsSection(body: string, section: string): string {
  return section === "" ? body : `${body.trimEnd()}\n\n${section}\n`;
}
