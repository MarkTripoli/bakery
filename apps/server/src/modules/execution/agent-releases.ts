import {
  ACP_REGISTRY_AGENT_LIMIT,
  ACP_REGISTRY_URL,
  type AcpRegistryAgent,
  acpRegistryAgents,
  AGENT_RELEASE_PACKAGES,
  isAcpAgentKey,
  readableAgentVersion,
} from "@bakery/contracts/coding-agents";
import { closePgDatabase, openPgDatabase } from "../../platform/database.ts";
import { queueAutomaticAgentUpdates } from "./agent-auto-update.ts";
import type { PgDatabase, PgTransactionClient } from "@bakery/persistence";

export const AGENT_RELEASE_TIMEOUT_MS = 10_000;

export type AgentRelease = Readonly<{ agentKey: string; version: string }>;

export type ReleaseFetch = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<Response>;

export function npmLatestUrl(packageName: string): string {
  return `https://registry.npmjs.org/${
    encodeURIComponent(packageName).replace(/^%40/, "@")
  }/latest`;
}

async function latestNpmVersion(
  packageName: string,
  fetcher: ReleaseFetch,
): Promise<string | null> {
  const response = await fetcher(npmLatestUrl(packageName), {
    signal: AbortSignal.timeout(AGENT_RELEASE_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const body: unknown = await response.json();
  const version = typeof body === "object" && body !== null &&
      "version" in body && typeof body.version === "string"
    ? body.version
    : null;
  return readableAgentVersion(version);
}

export async function latestAgentReleases(
  fetcher: ReleaseFetch = fetch,
): Promise<AgentRelease[]> {
  const found = await Promise.all(
    Object.entries(AGENT_RELEASE_PACKAGES).map(
      async ([agentKey, packageName]) => {
        const version = await latestNpmVersion(packageName, fetcher).catch(
          () => null,
        );
        return version === null ? null : { agentKey, version };
      },
    ),
  );
  return found.filter((release): release is AgentRelease => release !== null);
}

export async function recordAgentReleases(
  database: PgDatabase,
  releases: readonly AgentRelease[],
  checkedAt: Date,
): Promise<void> {
  for (const release of releases) {
    await database.query(
      `insert into bakery.coding_agent_releases
         (agent_key, latest_version, checked_at)
       values ($1, $2, $3)
       on conflict (agent_key) do update
         set latest_version = excluded.latest_version,
             checked_at = excluded.checked_at`,
      [release.agentKey, release.version, checkedAt],
    );
  }
}

export async function latestAcpRegistryAgents(
  fetcher: ReleaseFetch = fetch,
): Promise<AcpRegistryAgent[] | null> {
  try {
    const response = await fetcher(ACP_REGISTRY_URL, {
      signal: AbortSignal.timeout(AGENT_RELEASE_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    return acpRegistryAgents(await response.json());
  } catch {
    return null;
  }
}

export async function recordAcpRegistryAgents(
  database: PgDatabase,
  agents: readonly AcpRegistryAgent[],
  checkedAt: Date,
): Promise<void> {
  await database.query(
    `delete from bakery.acp_registry_agents
      where not (agent_key = any($1::text[]))`,
    [agents.map((agent) => agent.agentKey)],
  );
  for (const agent of agents) {
    await database.query(
      `insert into bakery.acp_registry_agents
         (agent_key, display_name, program, launch_args, checked_at)
       values ($1, $2, $3, $4::jsonb, $5)
       on conflict (agent_key) do update
         set display_name = excluded.display_name,
             program = excluded.program,
             launch_args = excluded.launch_args,
             checked_at = excluded.checked_at`,
      [
        agent.agentKey,
        agent.displayName,
        agent.program,
        JSON.stringify(agent.launchArgs),
        checkedAt,
      ],
    );
  }
}

export async function readAcpRegistryAgents(
  database: { query: PgTransactionClient["query"] },
): Promise<AcpRegistryAgent[]> {
  const rows = await database.query<{
    agent_key: string;
    display_name: string;
    program: string;
    launch_args: string[];
  }>(
    `select agent_key, display_name, program, launch_args
       from bakery.acp_registry_agents
      order by agent_key
      limit $1`,
    [ACP_REGISTRY_AGENT_LIMIT],
  );
  return rows.rows.flatMap((row) =>
    isAcpAgentKey(row.agent_key)
      ? [{
        agentKey: row.agent_key,
        displayName: row.display_name,
        program: row.program,
        launchArgs: row.launch_args,
      }]
      : []
  );
}

export async function runAgentReleasesTask(
  ownerDatabaseUrl: string,
  fetcher: ReleaseFetch = fetch,
): Promise<
  {
    checked: number;
    recorded: number;
    registryAgents: number | null;
    autoUpdates: number;
  }
> {
  const [releases, registry] = await Promise.all([
    latestAgentReleases(fetcher),
    latestAcpRegistryAgents(fetcher),
  ]);
  const database = openPgDatabase(ownerDatabaseUrl, 1);
  try {
    const checkedAt = new Date();
    await recordAgentReleases(database, releases, checkedAt);
    if (registry !== null) {
      await recordAcpRegistryAgents(database, registry, checkedAt);
    }
    return {
      checked: Object.keys(AGENT_RELEASE_PACKAGES).length,
      recorded: releases.length,
      registryAgents: registry?.length ?? null,
      autoUpdates: await queueAutomaticAgentUpdates(database),
    };
  } finally {
    await closePgDatabase(database);
  }
}
