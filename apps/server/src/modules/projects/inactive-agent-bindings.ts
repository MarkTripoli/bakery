import { isAgentVersionSelector } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";

export type InactiveAgentBinding = {
  action: string;
  agentVersionId: string;
  agentId: string;
  activeVersionId: string | null;
};

type InactiveVersionRow = {
  agent_version_id: string;
  agent_id: string;
  active_version_id: string | null;
};

type PinnedBinding = { action: string; agentVersionId: string };

function pinnedBindings(config: unknown): PinnedBinding[] {
  const bindings = (config as { agentBindings?: unknown } | null)
    ?.agentBindings;
  return Object.entries(bindings ?? {})
    .flatMap(([action, agentVersionId]) =>
      isAgentVersionSelector(agentVersionId)
        ? [{ action, agentVersionId: agentVersionId.toLowerCase() }]
        : []
    )
    .sort((left, right) => left.action.localeCompare(right.action));
}

export async function withInactiveAgentBindings<
  Profile extends { config: unknown },
>(
  transaction: PgTransactionClient,
  organizationId: string,
  profiles: readonly Profile[],
): Promise<(Profile & { inactiveAgentBindings: InactiveAgentBinding[] })[]> {
  const pinned = profiles.map((profile) => ({
    profile,
    bindings: pinnedBindings(profile.config),
  }));
  const inactive = await inactiveVersions(
    transaction,
    organizationId,
    pinned.flatMap(({ bindings }) =>
      bindings.map((binding) => binding.agentVersionId)
    ),
  );
  return pinned.map(({ profile, bindings }) => ({
    ...profile,
    inactiveAgentBindings: bindings.flatMap((binding) => {
      const version = inactive.get(binding.agentVersionId);
      return version
        ? [{
          ...binding,
          agentId: version.agent_id,
          activeVersionId: version.active_version_id,
        }]
        : [];
    }),
  }));
}

async function inactiveVersions(
  transaction: PgTransactionClient,
  organizationId: string,
  versionIds: readonly string[],
): Promise<ReadonlyMap<string, InactiveVersionRow>> {
  if (versionIds.length === 0) return new Map();
  const result = await transaction.query<InactiveVersionRow>(
    `select version.id as agent_version_id, definition.id as agent_id,
        definition.active_version_id
       from bakery.agent_versions as version
       join bakery.agent_definitions as definition
         on definition.organization_id = version.organization_id
        and definition.id = version.agent_id
      where version.organization_id = $1
        and version.id = any($2::uuid[])
        and definition.active_version_id is distinct from version.id`,
    [organizationId, [...new Set(versionIds)]],
  );
  return new Map(result.rows.map((row) => [row.agent_version_id, row]));
}
