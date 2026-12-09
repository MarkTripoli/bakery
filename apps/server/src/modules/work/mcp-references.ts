import { StandardError } from "@bakery/contracts/http";
import { parseMcpReferenceKey } from "@bakery/contracts/references";
import type { PgTransactionClient } from "../../platform/database.ts";
import { authorize } from "../auth/application/authorize.ts";
import type { OrganizationActor } from "../auth/application/authority.ts";

export type McpAnswer =
  | Readonly<{
    status: "read" | "unavailable";
    connectionId: string;
    label: string;
    personal: boolean;
    ownedByViewer: boolean;
  }>
  | Readonly<{ status: "no_access" | "not_found" }>;

export type McpViewer = Readonly<{
  organizationId: string;
  principalId: string;
  actor: OrganizationActor;
}>;

function mayReadConnections(actor: OrganizationActor): boolean {
  try {
    authorize(actor, "mcpConnection:read");
    return true;
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
    return false;
  }
}

export async function findMcpConnections(
  transaction: PgTransactionClient,
  viewer: McpViewer,
  keys: readonly string[],
): Promise<(key: string) => McpAnswer> {
  if (!mayReadConnections(viewer.actor)) return () => ({ status: "no_access" });
  const ids = keys.map((key) => parseMcpReferenceKey(key)!.connectionId);
  const found = ids.length === 0 ? [] : (await transaction.query<{
    id: string;
    label: string;
    enabled: boolean;
    owner_principal_id: string | null;
  }>(
    `select connection.id, connection.label,
            connection.status = 'enabled' as enabled,
            connection.owner_principal_id
       from bakery.mcp_connections connection
      where connection.organization_id = $1 and connection.id = any($2::uuid[])
        and (connection.owner_principal_id is null
          or connection.owner_principal_id = $3::uuid)`,
    [viewer.organizationId, ids, viewer.principalId],
  )).rows;
  const byId = new Map(found.map((row) => [row.id, row]));
  return (key) => {
    const { connectionId } = parseMcpReferenceKey(key)!;
    const row = byId.get(connectionId);
    if (row === undefined) return { status: "not_found" };
    return {
      status: row.enabled ? "read" : "unavailable",
      connectionId,
      label: row.label,
      personal: row.owner_principal_id !== null,
      ownedByViewer: row.owner_principal_id === viewer.principalId,
    };
  };
}

export async function liveConnectionLabels(
  transaction: PgTransactionClient,
  organizationId: string,
  keys: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (keys.length === 0) return new Map();
  const ids = keys.map((key) => parseMcpReferenceKey(key)!.connectionId);
  const found = await transaction.query<{ id: string; label: string }>(
    `select id, label from bakery.mcp_connections
      where organization_id = $1 and id = any($2::uuid[])
        and status = 'enabled'`,
    [organizationId, ids],
  );
  return new Map(found.rows.map((row) => [row.id, row.label]));
}
