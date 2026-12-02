import type { PgTransactionClient } from "../../platform/database.ts";
import {
  authorityVerdict,
  RouteOutcomeCode,
} from "../integrations/fact-reads.ts";
import type { SourceLiveness } from "./ticket-readiness.ts";

export function authorityFlags(
  verdict: ReturnType<typeof authorityVerdict>,
): Omit<SourceLiveness, "enabled"> {
  return {
    connectionEnabled: verdict !== RouteOutcomeCode.ConnectionNotEnabled &&
      verdict !== RouteOutcomeCode.ConnectionChanged,
    installationEnabled: verdict !== RouteOutcomeCode.InstallationUnavailable &&
      verdict !== RouteOutcomeCode.InstallationPending &&
      verdict !== RouteOutcomeCode.InstallationSuspended &&
      verdict !== RouteOutcomeCode.InstallationRevoked,
    resourceSelected: verdict !== RouteOutcomeCode.UnselectedRepository,
  };
}

type Row = {
  id: string;
  enabled: boolean;
  resource_id: string;
  installation_id: string | null;
  connection_status: string | null;
  installation_status: string | null;
  selected: boolean | null;
  available: boolean | null;
};

function livenessOf(row: Row): SourceLiveness {
  const verdict = authorityVerdict(
    {
      purpose: "fact_refresh",
      installationId: row.installation_id ?? "",
      resourceId: row.resource_id,
      eventKind: "issues",
    },
    {
      connection: row.connection_status === null ? null : {
        status: row.connection_status,
        installationId: row.installation_id ?? "",
      },
      installation: row.installation_status === null
        ? null
        : { status: row.installation_status },
      resource: row.selected === null || row.available === null
        ? null
        : { selected: row.selected, available: row.available },
      tracked: true,
    },
  );
  return { enabled: row.enabled, ...authorityFlags(verdict) };
}

export async function readSourceLiveness(
  transaction: PgTransactionClient,
  organizationId: string,
  sourceIds: readonly string[],
): Promise<ReadonlyMap<string, SourceLiveness>> {
  const result = await transaction.query<Row>(
    `select source.id, source.enabled,
            source.integration_resource_id as resource_id,
            connection.installation_id,
            connection.status as connection_status,
            installation.status as installation_status,
            resource.selected, resource.available
       from bakery.ticket_sources as source
       left join bakery.integration_connections as connection
         on connection.organization_id = source.organization_id
        and connection.id = source.integration_connection_id
        and connection.archived_at is null
       left join bakery.integration_installations as installation
         on installation.id = connection.installation_id
       left join bakery.integration_resources as resource
         on resource.organization_id = source.organization_id
        and resource.connection_id = source.integration_connection_id
        and resource.id = source.integration_resource_id
        and resource.kind = 'repository' and resource.archived_at is null
      where source.organization_id = $1 and source.id = any($2::uuid[])`,
    [organizationId, [...new Set(sourceIds)]],
  );
  return new Map(result.rows.map((row) => [row.id, livenessOf(row)]));
}
