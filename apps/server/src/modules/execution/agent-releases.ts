import {
  AGENT_RELEASE_PACKAGES,
  readableAgentVersion,
} from "@bakery/contracts/coding-agents";
import { closePgDatabase, openPgDatabase } from "../../platform/database.ts";
import { queueAutomaticAgentUpdates } from "./agent-auto-update.ts";
import type { PgDatabase } from "@bakery/persistence";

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

export async function runAgentReleasesTask(
  ownerDatabaseUrl: string,
  fetcher: ReleaseFetch = fetch,
): Promise<{ checked: number; recorded: number; autoUpdates: number }> {
  const releases = await latestAgentReleases(fetcher);
  const database = openPgDatabase(ownerDatabaseUrl, 1);
  try {
    await recordAgentReleases(database, releases, new Date());
    return {
      checked: Object.keys(AGENT_RELEASE_PACKAGES).length,
      recorded: releases.length,
      autoUpdates: await queueAutomaticAgentUpdates(database),
    };
  } finally {
    await closePgDatabase(database);
  }
}
