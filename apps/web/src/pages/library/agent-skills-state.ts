import type {
  AgentVersionCreateInput,
  AgentVersionResponse,
} from "../../api/client.ts";
import { configDigest } from "../projects/repository-state.ts";

export type SkillBindings = Readonly<Record<string, string>>;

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

export function nextRevision(
  versions: readonly Pick<AgentVersionResponse, "revision">[],
): number {
  return versions.reduce((top, item) => Math.max(top, item.revision), 0) + 1;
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
