import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError, unprocessable } from "@bakery/contracts/http";
import { IntegrationsImplementedAction as Action } from "@bakery/contracts/implemented-actions";
import { appendDomainEvent } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import { recordAuthAudit } from "../auth/application/audit.ts";
import { organizationActor } from "./auth-attempts.ts";
import { resourceColumns } from "./connections.ts";
import {
  checkDestinationUrl,
  isLocalReceiverOrigin,
  isPrivateAddress,
  type LocalReceiver,
  parseIpv4,
  parseIpv6,
} from "./destination-safety.ts";
import { connectionPath, requireExpectedVersion } from "./updates.ts";

type Resource = z.output<typeof contractSchemas.IntegrationResource>;
type DestinationCreate = z.output<
  typeof contractSchemas.IntegrationDestinationCreate
>;
type DestinationUpdate = z.output<
  typeof contractSchemas.IntegrationDestinationUpdate
>;

export const WEBHOOK_ENDPOINT_KIND = "webhook_endpoint";
const RESOURCES_CHANGED = "integration.resources_changed";
const UNIQUE_VIOLATION = "23505";

export type DestinationAddress = {
  readonly origin: string;
  readonly path: string;
  readonly url: string;
};

export function parseDestinationUrl(
  raw: string,
  local?: LocalReceiver,
): DestinationAddress {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw unprocessable(["url"], "Enter a full https:// address.");
  }
  if (/%(?![0-9a-fA-F]{2})/.test(raw)) {
    throw unprocessable(["url"], "The address has a broken % escape.");
  }
  if (/[{}]|%7[bd]/i.test(raw)) {
    throw unprocessable(
      ["url"],
      "The address must be fixed: no {placeholders} that change per event.",
    );
  }
  if (
    url.username !== "" || url.password !== "" || url.hash !== "" ||
    raw.includes("#")
  ) {
    throw unprocessable(
      ["url"],
      "The address cannot hold a user name, password or #fragment.",
    );
  }
  if (url.search !== "" || raw.includes("?")) {
    throw unprocessable(["url"], "The address cannot carry a query string.");
  }
  if (isLocalReceiverOrigin(url.origin, local)) {
    return { origin: url.origin, path: url.pathname, url: url.href };
  }
  const checked = checkDestinationUrl(url.origin, url.pathname);
  if (!checked.ok) {
    throw unprocessable(
      ["url"],
      checked.reason === "not_https"
        ? "Only https:// addresses can receive events."
        : "The address cannot hold a user name, password, #fragment or a port other than 443.",
    );
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literal = parseIpv4(host) !== null || parseIpv6(host) !== null;
  if (literal && isPrivateAddress(host)) {
    throw unprocessable(
      ["url"],
      "The address points at a private or local network.",
    );
  }
  return { origin: url.origin, path: url.pathname, url: url.href };
}

async function requireLiveConnection(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string,
  lock: "for share" | "for update" = "for share",
): Promise<{ installationId: string }> {
  const result = await transaction.query<{ installation_id: string }>(
    `select installation_id from bakery.integration_connections
      where organization_id = $1 and id = $2 and archived_at is null
        and status <> 'revoked'
      ${lock}`,
    [organizationId, connectionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return { installationId: row.installation_id };
}

async function currentSecretVersion(
  transaction: PgTransactionClient,
  organizationId: string,
  secretId: string,
): Promise<string> {
  const result = await transaction.query<{ id: string }>(
    `select version.id
       from bakery.secrets as secret
       join bakery.secret_versions as version
         on version.id = secret.active_version_id
      where secret.organization_id = $1 and secret.id = $2
        and secret.provider = 'signing'
        and secret.revoked_at is null
        and (secret.expires_at is null or secret.expires_at > now())
        and (version.expires_at is null or version.expires_at > now())`,
    [organizationId, secretId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw unprocessable(
      ["secretId"],
      "Choose a signing secret in this organization that has a current value.",
    );
  }
  return id;
}

async function readDestination(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string,
  destinationId: string,
): Promise<Resource> {
  const result = await transaction.query<Resource>(
    `select ${resourceColumns}
       from bakery.integration_resources as resource
       join bakery.integration_destinations as destination
         on destination.organization_id = resource.organization_id
        and destination.id = resource.id
      where resource.organization_id = $1 and resource.connection_id = $2
        and resource.id = $3 and resource.kind = $4`,
    [organizationId, connectionId, destinationId, WEBHOOK_ENDPOINT_KIND],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return contractSchemas.IntegrationResource.parse(row);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION;
}

export async function createDestination(
  context: ActionContext,
  input: DestinationCreate,
  local?: LocalReceiver,
): Promise<Resource> {
  const { context: value, actor } = organizationActor(context);
  const connectionId = connectionPath(value);
  const { transaction } = value;
  const address = parseDestinationUrl(input.url, local);
  const { installationId } = await requireLiveConnection(
    transaction,
    actor.organizationId,
    connectionId,
    "for update",
  );
  const live = await transaction.query(
    `select 1 from bakery.integration_resources
      where organization_id = $1 and connection_id = $2 and kind = $3
        and safe_url = $4 and archived_at is null`,
    [actor.organizationId, connectionId, WEBHOOK_ENDPOINT_KIND, address.url],
  );
  if (live.rows.length > 0) {
    throw new StandardError({ code: "STATE_CONFLICT" });
  }
  const secretVersionId = await currentSecretVersion(
    transaction,
    actor.organizationId,
    input.secretId,
  );
  const id = crypto.randomUUID();
  const enabled = input.enabled ?? true;
  await transaction.query(
    `insert into bakery.integration_resources (
       id, organization_id, connection_id, installation_id, kind, external_id,
       display_name, safe_url, selected, available, enabled,
       last_discovery_generation, secret_id
     ) values ($1::uuid, $2, $3, $4, $5, $1::text, $7, $6, false, true, $8, 0, $9)`,
    [
      id,
      actor.organizationId,
      connectionId,
      installationId,
      WEBHOOK_ENDPOINT_KIND,
      address.url,
      input.displayName,
      enabled,
      input.secretId,
    ],
  ).catch((error: unknown) => {
    throw isUniqueViolation(error)
      ? new StandardError({ code: "STATE_CONFLICT" })
      : error;
  });
  await transaction.query(
    `insert into bakery.integration_destinations (
       id, organization_id, connection_id, installation_id, kind, origin, path,
       secret_version_id, recovery_identity, status, health,
       acknowledgement_state, created_at, updated_at, version
     ) values ($1::uuid, $2, $3, $4, 'https', $5, $6, $7, $1::text, $8, 'unknown',
       'pending', now(), now(), 1)`,
    [
      id,
      actor.organizationId,
      connectionId,
      installationId,
      address.origin,
      address.path,
      secretVersionId,
      enabled ? "active" : "disabled",
    ],
  );
  const created = await readDestination(
    transaction,
    actor.organizationId,
    connectionId,
    id,
  );
  await recordAuthAudit(transaction, value, {
    organizationId: actor.organizationId,
    principalId: actor.subject.principalId,
    operation: Action.IntegrationDestinationsCreate,
    resourceType: "integration_resource",
    resourceId: id,
    details: { connectionId, origin: address.origin, enabled },
  });
  await appendDomainEvent(transaction, {
    organizationId: actor.organizationId,
    eventType: RESOURCES_CHANGED,
    aggregateId: id,
    aggregateVersion: created.version,
    payload: { resourceId: id, resourceVersion: created.version },
    traceId: value.traceId,
  });
  return created;
}

function destinationPath(context: ActionContext): string {
  const parsed = contractSchemas.IdPath.safeParse({
    id: context.params.destinationId,
  });
  if (!parsed.success) throw new StandardError({ code: "MALFORMED_REQUEST" });
  return parsed.data.id;
}

function destinationStatus(enabled: boolean, archived: boolean): string {
  if (archived) return "tombstoned";
  return enabled ? "active" : "disabled";
}

export async function updateDestination(
  context: ActionContext,
  input: DestinationUpdate,
): Promise<Resource> {
  const { context: value, actor } = organizationActor(context);
  const connectionId = connectionPath(value);
  const destinationId = destinationPath(value);
  const expectedVersion = requireExpectedVersion(value);
  const { transaction } = value;
  if (
    input.displayName === undefined && input.enabled === undefined &&
    input.archived === undefined
  ) {
    throw unprocessable(["displayName"], "Change at least one field.");
  }
  await requireLiveConnection(transaction, actor.organizationId, connectionId);
  const current = await transaction.query<
    { enabled: boolean; archived: boolean; version: number }
  >(
    `select resource.enabled, resource.archived_at is not null as archived,
            resource.version
       from bakery.integration_resources as resource
      where resource.organization_id = $1 and resource.connection_id = $2
        and resource.id = $3 and resource.kind = $4
      for update`,
    [actor.organizationId, connectionId, destinationId, WEBHOOK_ENDPOINT_KIND],
  );
  const row = current.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (row.version !== expectedVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  if (row.archived) throw new StandardError({ code: "STATE_CONFLICT" });
  const enabled = input.enabled ?? row.enabled;
  const archived = input.archived ?? false;
  await transaction.query(
    `update bakery.integration_resources
        set display_name = coalesce($4, display_name),
            enabled = $5,
            archived_at = case when $6 then now() else null end,
            version = version + 1, updated_at = now()
      where organization_id = $1 and connection_id = $2 and id = $3`,
    [
      actor.organizationId,
      connectionId,
      destinationId,
      input.displayName ?? null,
      enabled,
      archived,
    ],
  );
  await transaction.query(
    `update bakery.integration_destinations
        set status = $3,
            tombstoned_at = case when $4 then now() else tombstoned_at end,
            version = version + 1, updated_at = now()
      where organization_id = $1 and id = $2`,
    [
      actor.organizationId,
      destinationId,
      destinationStatus(enabled, archived),
      archived,
    ],
  );
  const updated = await readDestination(
    transaction,
    actor.organizationId,
    connectionId,
    destinationId,
  );
  await recordAuthAudit(transaction, value, {
    organizationId: actor.organizationId,
    principalId: actor.subject.principalId,
    operation: Action.IntegrationDestinationsUpdate,
    resourceType: "integration_resource",
    resourceId: destinationId,
    details: { connectionId, enabled, archived },
  });
  await appendDomainEvent(transaction, {
    organizationId: actor.organizationId,
    eventType: RESOURCES_CHANGED,
    aggregateId: destinationId,
    aggregateVersion: updated.version,
    payload: { resourceId: destinationId, resourceVersion: updated.version },
    traceId: value.traceId,
  });
  return updated;
}
