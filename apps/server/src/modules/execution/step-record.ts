import {
  parseStepKey,
  SERVER_WRITTEN_DOCUMENTS,
} from "@bakery/contracts/workflow-compiler";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "@bakery/persistence";
import { reviewStoppedOnDispute } from "../delivery/dispute-read.ts";
import { readRepairReport } from "../delivery/repair-report.ts";
import { parseReviewReport } from "../delivery/review-report.ts";
import {
  renderFixReport,
  renderReviewRecord,
} from "../delivery/step-documents.ts";
import { sha256Bytes } from "../knowledge/bytes.ts";
import { commitArtifactVersion } from "../knowledge/persistence.ts";
import {
  type StepDocumentArtifact,
  stepDocumentArtifact,
} from "../knowledge/step-document.ts";
import {
  projectArtifactEntry,
  storageQueryOf,
} from "../knowledge/storage-tree.ts";
import { attemptVersionProvenance } from "../knowledge/version-provenance.ts";
import {
  documentOutputSlotsOf,
  planRuntimeFromSnapshot,
} from "../workflow-adapter/plan-state.ts";
import { assertActiveLease, lockAttempt } from "./events.ts";
import type { AttemptRow, WorkerIdentity } from "./shared.ts";

type StepRecordInput = Readonly<{
  attempt: AttemptRow;
  identity: WorkerIdentity;
  action: string;
  resultPayload: unknown;
  tokenHash: string;
  fence: string;
}>;

type RecordedStep = {
  input: unknown;
  run_id: string;
  run_step_id: string;
  step_key: string;
  snapshot: Record<string, unknown> | null;
  task_id: string;
  application_id: string;
  repository_id: string | null;
  conversation_id: string | null;
};

type StepDocument = Readonly<{
  fileName: string;
  markdown: string;
  headSha: string;
  baseSha: string;
}>;

function documentOf(
  action: string,
  step: RecordedStep,
  resultPayload: unknown,
): StepDocument {
  if (action === "review.independent") {
    const report = parseReviewReport(resultPayload);
    return {
      fileName: "review",
      markdown: renderReviewRecord(report),
      headSha: report.headSha,
      baseSha: report.baseSha,
    };
  }
  const repair = readRepairReport(step.input, resultPayload);
  return {
    fileName: "fix-report",
    markdown: renderFixReport(repair),
    headSha: repair.headSha,
    baseSha: repair.revision,
  };
}

async function loadRecordedStep(
  transaction: PgTransactionClient,
  attempt: AttemptRow,
): Promise<RecordedStep> {
  const found = await transaction.query<RecordedStep>(
    `select job.input, run.id as run_id, step.id as run_step_id, step.step_key,
            run.snapshot, run.task_id, task.application_id, task.repository_id,
            task.conversation_id
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
       join bakery.tasks task
         on task.organization_id = run.organization_id and task.id = run.task_id
      where job.organization_id = $1 and job.id = $2`,
    [attempt.organization_id, attempt.job_id],
  );
  const step = found.rows[0];
  if (step === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return step;
}

async function declaredSlot(step: RecordedStep) {
  if (!step.snapshot || !Object.hasOwn(step.snapshot, "runtime")) {
    return undefined;
  }
  const runtime = await planRuntimeFromSnapshot(step.snapshot);
  return documentOutputSlotsOf(runtime.document)
    .get(parseStepKey(step.step_key).qualifiedId)?.slot;
}

async function belongsToDispute(
  transaction: PgTransactionClient,
  organizationId: string,
  action: string,
  step: RecordedStep,
  resultPayload: unknown,
): Promise<boolean> {
  if (action === "review.independent") {
    return await reviewStoppedOnDispute(
      transaction,
      organizationId,
      step.run_step_id,
    );
  }
  return readRepairReport(step.input, resultPayload).findings.some(
    (finding) => finding.disputedBecause !== null,
  );
}

export async function withServerWrittenDocument(
  transaction: PgTransactionClient,
  input: StepRecordInput,
): Promise<unknown> {
  const { attempt, identity, action, resultPayload } = input;
  if (!SERVER_WRITTEN_DOCUMENTS.has(action)) return resultPayload;
  const step = await loadRecordedStep(transaction, attempt);
  const organizationId = attempt.organization_id;
  const slot = await declaredSlot(step);
  if (
    slot === undefined &&
    !await belongsToDispute(
      transaction,
      organizationId,
      action,
      step,
      resultPayload,
    )
  ) return resultPayload;
  const document = documentOf(action, step, resultPayload);
  const content = new TextEncoder().encode(document.markdown);
  const sha256 = await sha256Bytes(content);
  const parent = slot === undefined
    ? (await transaction.query<StepDocumentArtifact>(
      `insert into bakery.artifacts (organization_id, task_id, artifact_type, name)
       values ($1, $2, 'other', $3)
       on conflict (organization_id, task_id, artifact_type, name)
       do update set updated_at = now()
       returning id, revision, version, current_version_id`,
      [
        organizationId,
        step.task_id,
        `${document.fileName}-${attempt.job_id}.md`,
      ],
    )).rows[0]!
    : await stepDocumentArtifact(transaction, {
      organizationId,
      taskId: step.task_id,
      runStepId: step.run_step_id,
      slot,
    });
  await projectArtifactEntry(storageQueryOf(transaction), {
    organizationId,
    artifactId: parent.id,
    producedBy: slot === undefined
      ? { runId: step.run_id, stepKey: step.step_key }
      : undefined,
  });

  const version = await commitArtifactVersion(transaction, {
    scope: {
      organizationId,
      taskId: step.task_id,
      applicationId: step.application_id,
      repositoryId: step.repository_id,
      conversationId: step.conversation_id,
    },
    parent: {
      id: parent.id,
      revision: parent.revision,
      version: parent.version,
      currentVersionId: parent.current_version_id,
    },
    version: {
      parentVersionId: parent.current_version_id === null
        ? null
        : `"${parent.current_version_id}"`,
      runStepId: step.run_step_id,
      authorId: identity.host.principal_id,
      subjectHeadSha: document.headSha,
      subjectBaseSha: document.baseSha,
      stepKey: step.step_key,
      metadata: { source: action, immutable: true },
      content,
      sha256,
      mediaType: "text/markdown",
    },
    promotion: {
      kind: "worker",
      attemptId: attempt.id,
      assertAuthority: async () =>
        assertActiveLease(
          await lockAttempt(transaction, identity, attempt.id),
          identity,
          input.tokenHash,
          input.fence,
        ),
    },
    documentKind: slot?.kind,
    provenance: await attemptVersionProvenance(
      transaction,
      organizationId,
      attempt.id,
    ),
  });
  return {
    ...(resultPayload as Record<string, unknown>),
    document: { artifactId: parent.id, versionId: version["id"], sha256 },
  };
}
