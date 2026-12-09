import { StandardError } from "@bakery/contracts/http";
import { parseSkillReferenceKey } from "@bakery/contracts/references";
import {
  stepSkillsOf,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import type {
  StepSkillPin,
  TaskSkillPin,
} from "@bakery/persistence/repository-admission";
import type { PgTransactionClient } from "../../platform/database.ts";
import { authorize } from "../auth/application/authorize.ts";
import type { OrganizationActor } from "../auth/application/authority.ts";
import { SKILL_VISIBLE_TO } from "../catalog/skill-scope-guard.ts";
import { collectStepSkills } from "../catalog/skill-use-grants.ts";

export type SkillAnswer =
  | Readonly<{
    status: "read" | "unavailable";
    skillId: string;
    versionId: string;
    digest: string;
    name: string;
    revision: number;
    shared: boolean;
  }>
  | Readonly<{ status: "no_access" | "not_found" }>;

export type LoadableSkill = Extract<SkillAnswer, { digest: string }>;

export type SkillViewer = Readonly<{
  organizationId: string;
  principalId: string;
  actor: OrganizationActor;
}>;

function mayReadSkills(actor: OrganizationActor): boolean {
  try {
    authorize(actor, "skill:read");
    return true;
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
    return false;
  }
}

export async function findSkills(
  transaction: PgTransactionClient,
  viewer: SkillViewer,
  keys: readonly string[],
): Promise<(key: string) => SkillAnswer> {
  if (!mayReadSkills(viewer.actor)) return () => ({ status: "no_access" });
  const versionIds = keys.map((key) => parseSkillReferenceKey(key)!.versionId);
  const found = versionIds.length === 0 ? [] : (await transaction.query<{
    skill_id: string;
    version_id: string;
    digest: string;
    revision: number;
    name: string;
    usable: boolean;
    shared: boolean;
  }>(
    `select skill.id as skill_id, version.id as version_id, version.digest,
            version.revision, skill.name,
            skill.scope <> 'personal' as shared,
            (version.status = 'published' and skill.enabled
              and coalesce(source.enabled, false)) as usable
       from bakery.skill_versions version
       join bakery.skills skill
         on skill.organization_id = version.organization_id
        and skill.id = version.skill_id
       left join bakery.skill_sources source
         on source.organization_id = skill.organization_id
        and source.id = skill.source_id
      where version.organization_id = $1 and version.id = any($2::uuid[])
        and ${SKILL_VISIBLE_TO("$3")}`,
    [viewer.organizationId, versionIds, viewer.principalId],
  )).rows;
  const byVersion = new Map(found.map((row) => [row.version_id, row]));
  return (key) => {
    const { skillId, versionId } = parseSkillReferenceKey(key)!;
    const row = byVersion.get(versionId);
    if (row === undefined || row.skill_id !== skillId) {
      return { status: "not_found" };
    }
    return {
      status: row.usable ? "read" : "unavailable",
      skillId,
      versionId,
      digest: row.digest,
      name: row.name,
      revision: Number(row.revision),
      shared: row.shared,
    };
  };
}

export async function stepSkillSnapshot(
  transaction: PgTransactionClient,
  organizationId: string,
  document: WorkflowSemanticDocument,
  authored: readonly unknown[],
): Promise<Readonly<Record<string, readonly StepSkillPin[]>>> {
  const wanted = stepSkillsOf(document);
  const checkedVersionIds = new Set(
    authored.flatMap((definition) =>
      collectStepSkills(definition).map((ref) => ref.versionId)
    ),
  );
  const versionIds = [...new Set([...wanted.values()].flat())];
  if (versionIds.length === 0) return {};
  const found = await transaction.query<{
    version_id: string;
    digest: string;
    personal: boolean;
    usable: boolean;
  }>(
    `select version.id as version_id, version.digest,
            skill.scope = 'personal' as personal,
            (version.status = 'published' and skill.enabled
              and coalesce(source.enabled, false)) as usable
       from bakery.skill_versions version
       join bakery.skills skill
         on skill.organization_id = version.organization_id
        and skill.id = version.skill_id
       left join bakery.skill_sources source
         on source.organization_id = skill.organization_id
        and source.id = skill.source_id
      where version.organization_id = $1 and version.id = any($2::uuid[])`,
    [organizationId, versionIds],
  );
  const byVersion = new Map(found.rows.map((row) => [row.version_id, row]));
  return Object.fromEntries([...wanted].map(([step, ids]) => [
    step,
    ids.map((versionId) => {
      const row = byVersion.get(versionId);
      if (row === undefined || !row.usable) {
        throw new StandardError({
          code: "STATE_CONFLICT",
          params: {
            reason: "step_skill_unavailable",
            step,
            skillVersionId: versionId,
          },
        });
      }
      if (row.personal && !checkedVersionIds.has(versionId)) {
        throw new StandardError({
          code: "STATE_CONFLICT",
          params: {
            reason: "step_skill_stopped",
            step,
            skillVersionId: versionId,
          },
        });
      }
      return { versionId, digest: row.digest };
    }),
  ]));
}

export async function taskSkillPins(
  transaction: PgTransactionClient,
  organizationId: string,
  skills: readonly LoadableSkill[],
  agentVersionIds: readonly string[],
): Promise<readonly TaskSkillPin[]> {
  if (skills.length === 0) return [];
  const versions = await transaction.query<{ id: string; skill_id: string }>(
    `select id, skill_id from bakery.skill_versions
      where organization_id = $1 and skill_id = any($2::uuid[])
        and id = any($3::uuid[])
      order by id`,
    [organizationId, skills.map((skill) => skill.skillId), agentVersionIds],
  );
  return skills.map(({ skillId, versionId, digest }) => ({
    versionId,
    digest,
    replaces: versions.rows.filter((row) =>
      row.skill_id === skillId && row.id !== versionId
    ).map((row) => row.id),
  }));
}
