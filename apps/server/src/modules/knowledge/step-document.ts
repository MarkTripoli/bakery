import type { PgTransactionClient } from "@bakery/persistence";
import { StandardError } from "@bakery/contracts/http";
import type { WorkflowOutputSlot } from "@bakery/contracts/workflow-compiler";
import { resolveArtifactKindBinding } from "../artifact-kinds/publication-gate.ts";
import { normalizeEntryName } from "./storage-tree.ts";

export type StepDocumentArtifact = Readonly<{
  id: string;
  revision: number;
  version: number;
  current_version_id: string | null;
}>;

type Publication = Readonly<{
  organizationId: string;
  taskId: string;
  runStepId: string;
  slot: WorkflowOutputSlot;
}>;

type Standing = Readonly<{
  step_made: boolean;
  kind_key: string | null;
}>;

function kindLabel(kind: string): string {
  const words = kind.replace(/^bakery-/, "").replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function documentNames(
  slot: WorkflowOutputSlot,
  runStepId: string,
): readonly string[] {
  return [
    `${slot.name}.md`,
    ...(slot.kind === undefined
      ? []
      : [`${slot.name} (${kindLabel(slot.kind)}).md`]),
    `${slot.name} (${runStepId}).md`,
  ];
}

async function claimName(
  transaction: PgTransactionClient,
  input: Publication,
  name: string,
): Promise<Readonly<{ artifact: StepDocumentArtifact; created: boolean }>> {
  const key = [input.organizationId, input.taskId, name];
  const inserted = await transaction.query<StepDocumentArtifact>(
    `insert into bakery.artifacts (organization_id, task_id, artifact_type, name)
       values ($1, $2, 'other', $3)
       on conflict (organization_id, task_id, artifact_type, name) do nothing
       returning id, revision, version, current_version_id`,
    key,
  );
  const made = inserted.rows[0];
  if (made) return { artifact: made, created: true };
  const found = await transaction.query<StepDocumentArtifact>(
    `select id, revision, version, current_version_id
       from bakery.artifacts
      where organization_id = $1 and task_id = $2 and artifact_type = 'other'
        and name = $3
        for update`,
    key,
  );
  const artifact = found.rows[0];
  if (!artifact) throw new StandardError({ code: "INTERNAL" });
  return { artifact, created: false };
}

async function standingOf(
  transaction: PgTransactionClient,
  organizationId: string,
  artifactId: string,
): Promise<Standing> {
  const found = await transaction.query<Standing>(
    `select first.run_step_id is not null as step_made,
            kind.key as kind_key
       from bakery.artifacts artifact
       left join lateral (
         select version.run_step_id
           from bakery.artifact_versions version
          where version.organization_id = artifact.organization_id
            and version.artifact_id = artifact.id
          order by version.revision
          limit 1
       ) as first on true
       left join bakery.artifact_kind_versions kind_version
         on kind_version.organization_id = artifact.organization_id
        and kind_version.id = artifact.kind_version_id
       left join bakery.artifact_kinds kind
         on kind.organization_id = kind_version.organization_id
        and kind.id = kind_version.kind_id
      where artifact.organization_id = $1 and artifact.id = $2`,
    [organizationId, artifactId],
  );
  const standing = found.rows[0];
  if (!standing) throw new StandardError({ code: "INTERNAL" });
  return standing;
}

async function heldByAnother(
  transaction: PgTransactionClient,
  input: Publication,
  name: string,
): Promise<boolean> {
  const found = await transaction.query<{ held: boolean }>(
    `select exists (
       select 1
         from bakery.storage_entries folder
         join bakery.storage_entries entry
           on entry.organization_id = folder.organization_id
          and entry.parent_id = folder.id
        where folder.organization_id = $1
          and folder.system_key = 'task:' || $2::text
          and entry.name_key = $3
          and not exists (
            select 1 from bakery.artifacts own
             where own.organization_id = entry.organization_id
               and own.id = entry.artifact_id
               and own.artifact_type = 'other'
               and own.name = $4
          )
     ) as held`,
    [
      input.organizationId,
      input.taskId,
      normalizeEntryName(name).nameKey,
      name,
    ],
  );
  return found.rows[0]?.held === true;
}

export async function stepDocumentArtifact(
  transaction: PgTransactionClient,
  input: Publication,
): Promise<StepDocumentArtifact> {
  const binding = await resolveArtifactKindBinding(transaction, {
    organizationId: input.organizationId,
    artifactType: input.slot.kind ?? "other",
    boundKindVersionId: null,
  });
  const kindKey = binding?.kindKey ?? null;
  for (const name of documentNames(input.slot, input.runStepId)) {
    if (await heldByAnother(transaction, input, name)) continue;
    const { artifact, created } = await claimName(transaction, input, name);
    if (created) return artifact;
    const standing = await standingOf(
      transaction,
      input.organizationId,
      artifact.id,
    );
    if (standing.step_made && standing.kind_key === kindKey) return artifact;
  }
  throw new StandardError({ code: "PRECONDITION_FAILED" });
}

export async function unchangedStepVersion(
  transaction: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    runStepId: string;
    currentVersionId: string;
    sha256: string;
    mediaType: string;
  }>,
): Promise<Record<string, unknown> | undefined> {
  const found = await transaction.query<
    { response: Record<string, unknown> }
  >(
    `select replay.response
       from bakery.artifact_versions version
       join bakery.jobs job
         on job.organization_id = version.organization_id
        and job.run_step_id = version.run_step_id
       join bakery.job_attempts attempt
         on attempt.organization_id = job.organization_id
        and attempt.job_id = job.id
       join bakery.artifact_publication_replays replay
         on replay.organization_id = attempt.organization_id
        and replay.attempt_id = attempt.id
        and replay.response ->> 'id' = version.id::text
      where version.organization_id = $1 and version.id = $2
        and version.run_step_id = $3 and version.sha256 = $4
        and version.media_type = $5
      limit 1`,
    [
      input.organizationId,
      input.currentVersionId,
      input.runStepId,
      input.sha256,
      input.mediaType,
    ],
  );
  return found.rows[0]?.response;
}
