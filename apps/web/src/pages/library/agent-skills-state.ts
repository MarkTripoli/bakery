import type {
  AgentVersionCreateInput,
  AgentVersionResponse,
  SkillResponse,
  SkillVersionResponse,
} from "../../api/client.ts";
import { configDigest } from "../projects/repository-state.ts";

export type SkillBindings = Readonly<Record<string, string>>;

export type SkillRowKind = "loading" | "current" | "behind" | "off" | "hidden";

export type SkillRow = {
  readonly bindingName: string;
  readonly versionId: string;
  readonly kind: SkillRowKind;
  readonly skill: SkillResponse | null;
  readonly version: SkillVersionResponse | null;
  readonly givenOutVersionId: string | null;
  readonly givenOutRevision: number | null;
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

export function bindingsOf(
  version: Pick<AgentVersionResponse, "config">,
): SkillBindings {
  const bindings: Record<string, string> = {};
  for (
    const [name, id] of Object.entries(
      record(record(version.config).skillBindings),
    )
  ) {
    if (typeof id === "string") bindings[name] = id;
  }
  return bindings;
}

export function skillRowOf(
  bindingName: string,
  versionId: string,
  read: {
    readonly version: SkillVersionResponse | null | undefined;
    readonly skill: SkillResponse | null | undefined;
    readonly failed: boolean;
  },
): SkillRow {
  const base = {
    bindingName,
    versionId,
    skill: read.skill ?? null,
    version: read.version ?? null,
    givenOutVersionId: null,
    givenOutRevision: null,
  };
  if (read.failed) return { ...base, kind: "hidden" };
  const { skill, version } = read;
  if (skill === undefined || skill === null) {
    return { ...base, kind: "loading" };
  }
  if (version === undefined || version === null) {
    return { ...base, kind: "loading" };
  }
  if (!skill.enabled) return { ...base, kind: "off" };
  const behind = skill.activeVersionId !== null &&
    skill.activeRevision !== null &&
    skill.activeVersionId !== version.id &&
    version.revision < skill.activeRevision;
  return behind
    ? {
      ...base,
      kind: "behind",
      givenOutVersionId: skill.activeVersionId,
      givenOutRevision: skill.activeRevision,
    }
    : { ...base, kind: "current" };
}

export function nextRevision(
  versions: readonly Pick<AgentVersionResponse, "revision">[],
): number {
  return versions.reduce((top, item) => Math.max(top, item.revision), 0) + 1;
}

export function withBinding(
  bindings: SkillBindings,
  name: string,
  versionId: string,
): SkillBindings {
  return { ...bindings, [name]: versionId };
}

export function rebindSkill(
  bindings: SkillBindings,
  fromVersionIds: readonly string[],
  toVersionId: string,
): SkillBindings {
  return Object.fromEntries(
    Object.entries(bindings).map((
      [name, id],
    ) => [name, fromVersionIds.includes(id) ? toVersionId : id]),
  );
}

export function withoutBinding(
  bindings: SkillBindings,
  name: string,
): SkillBindings {
  const rest = { ...bindings };
  delete rest[name];
  return rest;
}

export function freeBindingName(
  bindings: SkillBindings,
  slug: string,
): string {
  if (!(slug in bindings)) return slug;
  let count = 2;
  while (`${slug}-${count}` in bindings) count += 1;
  return `${slug}-${count}`;
}

export async function versionInputFor(
  base: Pick<AgentVersionResponse, "config">,
  revision: number,
  skillBindings: SkillBindings,
): Promise<AgentVersionCreateInput> {
  const source = record(base.config);
  const config: Record<string, unknown> = { harness: source.harness };
  for (const key of ["billing", "allowedCapabilities", "promptBindings"]) {
    if (source[key] !== undefined) config[key] = source[key];
  }
  if (Object.keys(skillBindings).length > 0) {
    config.skillBindings = skillBindings;
  }
  return {
    revision,
    config: config as AgentVersionCreateInput["config"],
    digest: await configDigest(config),
  };
}

export function offeredSkills(
  skills: readonly SkillResponse[],
  rows: readonly SkillRow[],
): SkillResponse[] {
  const used = new Set(
    rows.flatMap((row) => row.skill === null ? [] : [row.skill.id]),
  );
  return skills.filter((skill) =>
    skill.enabled && skill.scope !== "personal" &&
    skill.activeVersionId !== null && skill.activeRevision !== null &&
    !used.has(skill.id)
  );
}
