import type { PgTransactionClient } from "../../platform/database.ts";
import { type AnswerBody, describeAnswer } from "../conversation/questions.ts";
import { sha256Bytes } from "../knowledge/bytes.ts";
import { commitArtifactVersion } from "../knowledge/persistence.ts";
import {
  projectArtifactEntry,
  storageQueryOf,
} from "../knowledge/storage-tree.ts";

const RUN_DECISIONS_ARTIFACT_TYPE = "bakery-decisions";

const PEOPLE_DECISION_KINDS = [
  "approval",
  "rejection",
  "request_changes",
  "limit_change",
  "accept_with_reason",
  "steer",
] as const;

type Run = Readonly<{
  organizationId: string;
  runId: string;
  runSnapshot: unknown;
}>;

type RunDecisionsRef = Readonly<{
  artifactId: string;
  versionId: string;
  sha256: string;
}>;

type Recorded = Readonly<{
  id: string;
  decidedAt: Date | string;
  decision: Record<string, unknown>;
}>;

function readsRunRecord(node: unknown): boolean {
  if (node === null || typeof node !== "object") return false;
  const { kind, root } = node as { kind?: unknown; root?: unknown };
  return (kind === "ref" && root === "run") ||
    Object.values(node).some(readsRunRecord);
}

function present(
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null),
  );
}

async function ledgerDecisions(
  transaction: PgTransactionClient,
  run: Run,
): Promise<readonly Recorded[]> {
  const result = await transaction.query<{
    id: string;
    decided_at: Date | string;
    kind: string;
    step: string | null;
    question: string | null;
    text: string | null;
    reason: string | null;
    added_tries: number | null;
  }>(
    `select entry.id, entry.decided_at, entry.kind,
            coalesce(entry.detail ->> 'stepKey', asked.step_key) as step,
            asked.prompt as question,
            entry.text, entry.reason,
            (entry.detail ->> 'addedTries')::int as added_tries
       from bakery.decisions_ledger entry
       join bakery.principals person
         on person.id = entry.decided_by and person.principal_type = 'human'
       left join bakery.questions asked
         on asked.organization_id = entry.organization_id
        and entry.subject_kind = 'approval' and asked.id = entry.subject_id
      where entry.organization_id = $1 and entry.run_id = $2
        and entry.kind = any($3::text[])`,
    [run.organizationId, run.runId, PEOPLE_DECISION_KINDS],
  );
  return result.rows.map((row) => ({
    id: row.id,
    decidedAt: row.decided_at,
    decision: present({
      kind: row.kind,
      step: row.step,
      question: row.question,
      text: row.text,
      reason: row.reason,
      addedTries: row.added_tries,
    }),
  }));
}

async function answeredQuestions(
  transaction: PgTransactionClient,
  run: Run,
): Promise<readonly Recorded[]> {
  const result = await transaction.query<{
    id: string;
    answered_at: Date | string;
    prompt: string;
    options: Parameters<typeof describeAnswer>[0]["options"];
    answer: AnswerBody;
  }>(
    `select question.id, question.answered_at, question.prompt,
            question.options, question.answer
       from bakery.questions question
       join bakery.principals person
         on person.id = question.answered_by
        and person.principal_type = 'human'
      where question.organization_id = $1 and question.run_id = $2
        and question.kind = 'question' and question.status = 'answered'`,
    [run.organizationId, run.runId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    decidedAt: row.answered_at,
    decision: {
      kind: "answer",
      question: row.prompt,
      text: describeAnswer(row, row.answer),
    },
  }));
}

function nonBlankLines(text: string): string[] {
  return text.split("\n").filter((line) => line.trim() !== "");
}

export function briefEdit(
  pinned: string,
  current: string,
): Record<string, unknown> | null {
  const before = new Set(nonBlankLines(pinned));
  const after = new Set(nonBlankLines(current));
  const addedLines = nonBlankLines(current).filter((line) => !before.has(line));
  const removedLines = nonBlankLines(pinned).filter((line) => !after.has(line));
  if (addedLines.length === 0 && removedLines.length === 0) return null;
  return {
    kind: "brief_edit",
    text:
      "The task brief changed after this run started. Treat the added lines as part of the brief, and drop the removed ones.",
    addedLines,
    removedLines,
  };
}

function pinnedBriefDescription(snapshot: unknown): string | null {
  const description = (snapshot as {
    inputs?: { brief?: { description?: unknown } };
  } | null)?.inputs?.brief?.description;
  return typeof description === "string" ? description : null;
}

async function briefEdits(
  transaction: PgTransactionClient,
  run: Run,
): Promise<readonly Recorded[]> {
  const pinned = pinnedBriefDescription(run.runSnapshot);
  if (pinned === null) return [];
  const task = (await transaction.query<{
    description: string;
    updated_at: Date | string;
  }>(
    `select task.description, task.updated_at
       from bakery.workflow_runs run
       join bakery.tasks task
         on task.organization_id = run.organization_id and task.id = run.task_id
      where run.organization_id = $1 and run.id = $2`,
    [run.organizationId, run.runId],
  )).rows[0];
  const edit = task === undefined ? null : briefEdit(pinned, task.description);
  return edit === null ? [] : [{
    id: `brief-${run.runId}`,
    decidedAt: task!.updated_at,
    decision: edit,
  }];
}

async function renderDecisions(
  transaction: PgTransactionClient,
  run: Run,
): Promise<{ content: Uint8Array; count: number }> {
  const recorded = [
    ...await ledgerDecisions(transaction, run),
    ...await answeredQuestions(transaction, run),
    ...await briefEdits(transaction, run),
  ].map((entry) => ({
    ...entry,
    decidedAt: new Date(entry.decidedAt).toISOString(),
  })).sort((left, right) =>
    left.decidedAt.localeCompare(right.decidedAt) ||
    left.id.localeCompare(right.id)
  );
  const decisions = recorded.map(({ decidedAt, decision }) => ({
    decidedAt,
    ...decision,
  }));
  return {
    content: new TextEncoder().encode(
      `${JSON.stringify({ decisions }, null, 2)}\n`,
    ),
    count: decisions.length,
  };
}

async function publishDecisions(
  transaction: PgTransactionClient,
  run: Run,
): Promise<RunDecisionsRef> {
  const { organizationId, runId } = run;
  const { content, count } = await renderDecisions(transaction, run);
  const sha256 = await sha256Bytes(content);
  const scope = (await transaction.query<{
    task_id: string;
    application_id: string;
    repository_id: string | null;
    conversation_id: string | null;
    requested_by: string;
  }>(
    `select task.id as task_id, task.application_id, task.repository_id,
            task.conversation_id, run.requested_by
       from bakery.workflow_runs run
       join bakery.tasks task
         on task.organization_id = run.organization_id and task.id = run.task_id
      where run.organization_id = $1 and run.id = $2`,
    [organizationId, runId],
  )).rows[0]!;
  const parent = (await transaction.query<{
    id: string;
    revision: number;
    version: number;
    current_version_id: string | null;
    current_sha256: string | null;
  }>(
    `insert into bakery.artifacts as artifact
       (organization_id, task_id, artifact_type, name)
     values ($1, $2, $3, $4)
     on conflict (organization_id, task_id, artifact_type, name)
       do update set revision = artifact.revision
     returning id, revision, version, current_version_id,
       (select current.sha256 from bakery.artifact_versions current
         where current.organization_id = artifact.organization_id
           and current.id = artifact.current_version_id) as current_sha256`,
    [
      organizationId,
      scope.task_id,
      RUN_DECISIONS_ARTIFACT_TYPE,
      `decisions-${runId}.json`,
    ],
  )).rows[0]!;
  if (parent.current_sha256 === sha256) {
    return {
      artifactId: parent.id,
      versionId: parent.current_version_id!,
      sha256,
    };
  }
  await projectArtifactEntry(storageQueryOf(transaction), {
    organizationId,
    artifactId: parent.id,
  });
  const version = await commitArtifactVersion(transaction, {
    scope: {
      organizationId,
      taskId: scope.task_id,
      applicationId: scope.application_id,
      repositoryId: scope.repository_id,
      conversationId: scope.conversation_id,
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
      runStepId: null,
      authorId: scope.requested_by,
      subjectHeadSha: null,
      subjectBaseSha: null,
      stepKey: null,
      metadata: { source: "run.decisions", immutable: true, count },
      content,
      sha256,
      mediaType: "application/json",
    },
    promotion: { kind: "engine" },
  });
  return { artifactId: parent.id, versionId: String(version.id), sha256 };
}

export async function readRunRecord(
  transaction: PgTransactionClient,
  run: Run,
): Promise<{ run?: { decisions: RunDecisionsRef } }> {
  const snapshot = run.runSnapshot as { runtime?: { document?: unknown } };
  return readsRunRecord(snapshot.runtime?.document)
    ? { run: { decisions: await publishDecisions(transaction, run) } }
    : {};
}
