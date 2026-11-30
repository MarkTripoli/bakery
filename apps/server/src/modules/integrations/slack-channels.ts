import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import { appendDomainEvent } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import type { bearerRequestPort } from "./oauth2-connect.ts";

export const SLACK_PROVIDER = "slack";
export const CHANNEL_KIND = "channel";
export const MAX_CHANNEL_PAGES = 50;
const CHANNELS_PER_PAGE = 200;
const MAX_PAGE_BYTES = 2_000_000;

const RESOURCES_CHANGED = "integration.resources_changed";
const CONNECTION_UPDATED = "integrationConnections.updated";

const SIGN_IN_AGAIN = new Set([
  "invalid_auth",
  "token_revoked",
  "account_inactive",
  "token_expired",
  "not_authed",
  "missing_scope",
]);

const conversationsPage = z.object({
  ok: z.boolean().describe("False when Slack refused the request."),
  error: z.string().optional().describe("Slack's reason code for a refusal."),
  channels: z.array(
    z.object({
      id: z.string().regex(/^[CG][A-Z0-9]{2,31}$/).describe(
        "Slack's stable channel id.",
      ),
      name: z.string().min(1).max(200).describe(
        "The channel name without the leading #.",
      ),
      is_private: z.boolean().default(false).describe(
        "True for a private channel.",
      ),
      is_member: z.boolean().default(false).describe(
        "True when the Bakery bot is in the channel.",
      ),
      is_archived: z.boolean().default(false).describe(
        "True when the channel was archived in Slack.",
      ),
    }).describe("One channel as conversations.list reports it."),
  ).default([]).describe("The channels on this page."),
  response_metadata: z.object({
    next_cursor: z.string().optional().describe(
      "Cursor for the next page; empty on the last page.",
    ),
  }).optional().describe("Slack's paging metadata."),
}).describe("One page of Slack's conversations.list response.");

export type SlackChannel = Readonly<{
  id: string;
  name: string;
  isPrivate: boolean;
  botIsMember: boolean;
  archived: boolean;
}>;

export type ChannelScan =
  | { channels: ReadonlyMap<string, SlackChannel> }
  | { incomplete: "token_refused" | "scan_incomplete" | "scan_truncated" };

function pageBody(cursor: string): Uint8Array {
  const form = new URLSearchParams({
    types: "public_channel,private_channel",
    exclude_archived: "false",
    limit: String(CHANNELS_PER_PAGE),
  });
  if (cursor !== "") form.set("cursor", cursor);
  return new TextEncoder().encode(form.toString());
}

function readPage(body: Uint8Array) {
  try {
    return conversationsPage.safeParse(
      JSON.parse(new TextDecoder().decode(body)),
    );
  } catch {
    return null;
  }
}

export async function scanSlackChannels(
  port: ReturnType<typeof bearerRequestPort>,
): Promise<ChannelScan> {
  const channels = new Map<string, SlackChannel>();
  let cursor = "";
  for (let page = 0; page < MAX_CHANNEL_PAGES; page++) {
    let response;
    try {
      response = await port.send({
        method: "POST",
        path: "/conversations.list",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: pageBody(cursor),
        maxResponseBytes: MAX_PAGE_BYTES,
      });
    } catch {
      return { incomplete: "scan_incomplete" };
    }
    if (response.status !== 200) return { incomplete: "scan_incomplete" };
    const parsed = readPage(response.body);
    if (parsed === null || !parsed.success) {
      return { incomplete: "scan_incomplete" };
    }
    if (!parsed.data.ok) {
      return {
        incomplete: SIGN_IN_AGAIN.has(parsed.data.error ?? "")
          ? "token_refused"
          : "scan_incomplete",
      };
    }
    for (const channel of parsed.data.channels) {
      channels.set(channel.id, {
        id: channel.id,
        name: channel.name,
        isPrivate: channel.is_private,
        botIsMember: channel.is_member,
        archived: channel.is_archived,
      });
    }
    cursor = parsed.data.response_metadata?.next_cursor ?? "";
    if (cursor === "") return { channels };
  }
  return { incomplete: "scan_truncated" };
}

type ChannelRow = {
  id: string;
  externalId: string;
  displayName: string;
  available: boolean;
  isPrivate: boolean | null;
  botIsMember: boolean | null;
  generation: number;
};

export type ChannelTarget = Readonly<{
  organizationId: string;
  connectionId: string;
  installationId: string;
}>;

export async function applySlackChannels(
  transaction: PgTransactionClient,
  target: ChannelTarget,
  channels: ReadonlyMap<string, SlackChannel>,
): Promise<
  | { listed: number; added: number; unavailable: number; restored: number }
  | null
> {
  const installation = (await transaction.query<{ status: string }>(
    `select status from bakery.integration_installations
      where id = $1 for update`,
    [target.installationId],
  )).rows[0];
  const connection = (await transaction.query<
    { status: string; installationId: string }
  >(
    `select status, installation_id as "installationId"
       from bakery.integration_connections
      where organization_id = $1 and id = $2 and archived_at is null
        and provider = $3
      for update`,
    [target.organizationId, target.connectionId, SLACK_PROVIDER],
  )).rows[0];
  if (
    installation?.status !== "enabled" || connection === undefined ||
    (connection.status !== "pending" && connection.status !== "enabled") ||
    connection.installationId !== target.installationId
  ) return null;
  const rows = (await transaction.query<ChannelRow>(
    `select id, external_id as "externalId", display_name as "displayName",
       available,
       (capability_snapshot->>'private')::boolean as "isPrivate",
       (capability_snapshot->>'botMember')::boolean as "botIsMember",
       last_discovery_generation as generation
       from bakery.integration_resources
      where organization_id = $1 and connection_id = $2 and kind = $3
        and archived_at is null
      order by id
      for update`,
    [target.organizationId, target.connectionId, CHANNEL_KIND],
  )).rows;
  const generation = Math.max(0, ...rows.map((row) => row.generation)) + 1;
  const traceId = crypto.randomUUID();
  const known = new Map(rows.map((row) => [row.externalId, row]));
  const changed: { id: string; version: number }[] = [];
  let added = 0;
  let unavailable = 0;
  let restored = 0;
  for (const channel of channels.values()) {
    const row = known.get(channel.id);
    const available = !channel.archived;
    if (
      row !== undefined && row.displayName === channel.name &&
      row.available === available && row.isPrivate === channel.isPrivate &&
      row.botIsMember === channel.botIsMember
    ) continue;
    const written = await transaction.query<{ id: string; version: number }>(
      `insert into bakery.integration_resources (
         id, organization_id, connection_id, installation_id, kind,
         external_id, display_name, selected, available, capability_snapshot,
         last_discovery_generation
       ) values ($1, $2, $3, $4, $5, $6, $7, false, $8,
         jsonb_build_object('private', $9::boolean, 'botMember', $10::boolean),
         $11)
       on conflict (connection_id, kind, external_id) do update
         set display_name = excluded.display_name,
             available = excluded.available,
             capability_snapshot = bakery.integration_resources.capability_snapshot
               || excluded.capability_snapshot,
             last_discovery_generation = excluded.last_discovery_generation,
             updated_at = now(),
             version = bakery.integration_resources.version + 1
       returning id, version`,
      [
        crypto.randomUUID(),
        target.organizationId,
        target.connectionId,
        target.installationId,
        CHANNEL_KIND,
        channel.id,
        channel.name,
        available,
        channel.isPrivate,
        channel.botIsMember,
        generation,
      ],
    );
    changed.push(written.rows[0]!);
    if (row === undefined) added += 1;
    else if (row.available && !available) unavailable += 1;
    else if (!row.available && available) restored += 1;
  }
  for (const row of rows) {
    if (channels.has(row.externalId) || !row.available) continue;
    const written = await transaction.query<{ id: string; version: number }>(
      `update bakery.integration_resources
          set available = false, last_discovery_generation = $3,
              version = version + 1, updated_at = now()
        where organization_id = $1 and id = $2
        returning id, version`,
      [target.organizationId, row.id, generation],
    );
    changed.push(written.rows[0]!);
    unavailable += 1;
  }
  for (const resource of changed) {
    await appendDomainEvent(transaction, {
      organizationId: target.organizationId,
      eventType: RESOURCES_CHANGED,
      aggregateId: resource.id,
      aggregateVersion: resource.version,
      payload: { resourceId: resource.id, resourceVersion: resource.version },
      traceId,
    });
  }
  if (unavailable + restored > 0) {
    const bumped = await transaction.query<{ version: number }>(
      `update bakery.integration_connections
          set version = version + 1, updated_at = now()
        where organization_id = $1 and id = $2
        returning version`,
      [target.organizationId, target.connectionId],
    );
    const version = bumped.rows[0]?.version;
    if (version === undefined) throw new StandardError({ code: "INTERNAL" });
    await appendDomainEvent(transaction, {
      organizationId: target.organizationId,
      eventType: CONNECTION_UPDATED,
      aggregateId: target.connectionId,
      aggregateVersion: version,
      payload: { resourceId: target.connectionId, resourceVersion: version },
      traceId,
    });
  }
  return { listed: channels.size, added, unavailable, restored };
}
