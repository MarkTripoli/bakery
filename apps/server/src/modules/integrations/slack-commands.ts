import { z } from "zod";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  slackLinkAccountReply,
  type SlackPressReply,
} from "../work/request-slack-press.ts";
import { findSlackIdentityLink } from "./slack-identity-links.ts";
import { isSlackAppId, isSlackTeamId, isSlackUserId } from "./slack-scope.ts";

export const SLACK_COMMAND_CHANNEL_NOT_TICKED =
  "Bakery is not set up for this channel. An organization administrator chooses its channels in Bakery, under Integrations.";
export const SLACK_COMMAND_TURNED_OFF =
  "Slack is turned off for this organization in Bakery.";
export const SLACK_COMMAND_NOT_LINKED =
  "Nothing was done. Your Slack account is not linked to a Bakery account, so Bakery cannot tell who is asking. Link your account, then run the command again.";

const SLACK_PROVIDER = "slack";
const CHANNEL_KIND = "channel";
const WORKING_STATUSES = ["enabled", "degraded"];

export const SlackCommandSchema = z.object({
  api_app_id: z.string().refine(isSlackAppId).describe(
    "The Slack app the command was sent to.",
  ),
  team_id: z.string().refine(isSlackTeamId).describe(
    "The Slack workspace the command was typed in.",
  ),
  channel_id: z.string().regex(/^[A-Z0-9]{2,32}$/).describe(
    "The conversation the command was typed in.",
  ),
  user_id: z.string().refine(isSlackUserId).describe(
    "The Slack user who typed the command.",
  ),
  command: z.string().min(2).max(64).describe(
    "The slash command's name, such as /bakery.",
  ),
  text: z.string().max(4_000).describe(
    "What the person typed after the command's name.",
  ),
}).describe("The part of a Slack slash-command request Bakery reads.");

export type SlackCommand = z.output<typeof SlackCommandSchema>;

export function readSlackCommand(
  raw: Uint8Array<ArrayBuffer>,
): SlackCommand | null {
  const form = new URLSearchParams(new TextDecoder().decode(raw));
  const parsed = SlackCommandSchema.safeParse(Object.fromEntries(form));
  return parsed.success ? parsed.data : null;
}

export type SlackCommandInstallation = Readonly<{
  organizationId: string;
  active: boolean;
}>;

export async function findSlackCommandInstallation(
  transaction: PgTransactionClient,
  command: SlackCommand,
): Promise<SlackCommandInstallation | null> {
  const found = await transaction.query<
    { organizationId: string; active: boolean }
  >(
    `select organization_id as "organizationId", status = 'active' as active
       from bakery.slack_installations
      where app_id = $1 and team_id = $2
      order by status = 'active' desc, updated_at desc, id
      limit 1`,
    [command.api_app_id, command.team_id],
  );
  return found.rows[0] ?? null;
}

export type SlackCommandOutcome =
  | "turned_off"
  | "channel_not_ticked"
  | "not_linked"
  | "accepted";

export async function decideSlackCommand(
  transaction: PgTransactionClient,
  installation: SlackCommandInstallation,
  command: SlackCommand,
): Promise<SlackCommandOutcome> {
  const { organizationId } = installation;
  const connection = (await transaction.query<
    { id: string; working: boolean; privateChannels: boolean }
  >(
    `select id, status = any($4::text[]) as working,
            coalesce((config->>'privateChannels')::boolean, false)
              as "privateChannels"
       from bakery.integration_connections
      where organization_id = $1 and provider = $2
        and external_account_id = $3 and archived_at is null
      order by (status = any($4::text[])) desc, created_at desc, id
      limit 1`,
    [organizationId, SLACK_PROVIDER, command.team_id, WORKING_STATUSES],
  )).rows[0];
  if (!installation.active || connection === undefined || !connection.working) {
    return "turned_off";
  }
  const ticked = await transaction.query(
    `select 1 from bakery.integration_resources
      where organization_id = $1 and connection_id = $2 and kind = $3
        and external_id = $4 and selected and available
        and archived_at is null
        and ($5 or not coalesce((capability_snapshot->>'private')::boolean,
          false))`,
    [
      organizationId,
      connection.id,
      CHANNEL_KIND,
      command.channel_id,
      connection.privateChannels,
    ],
  );
  if (ticked.rows.length === 0) return "channel_not_ticked";
  const link = await findSlackIdentityLink(transaction, {
    organizationId,
    appId: command.api_app_id,
    teamId: command.team_id,
    userId: command.user_id,
  });
  if (link === undefined || link.state !== "active" || !link.memberCurrent) {
    return "not_linked";
  }
  return "accepted";
}

export type SlackCommandAnswer = SlackPressReply & {
  readonly response_type: "ephemeral";
};

export function slackCommandAnswer(
  publicBaseUrl: string,
  organizationId: string,
  outcome: SlackCommandOutcome,
): SlackCommandAnswer | null {
  switch (outcome) {
    case "turned_off":
      return { response_type: "ephemeral", text: SLACK_COMMAND_TURNED_OFF };
    case "channel_not_ticked":
      return {
        response_type: "ephemeral",
        text: SLACK_COMMAND_CHANNEL_NOT_TICKED,
      };
    case "not_linked":
      return {
        response_type: "ephemeral",
        ...slackLinkAccountReply(
          publicBaseUrl,
          organizationId,
          SLACK_COMMAND_NOT_LINKED,
        ),
      };
    case "accepted":
      return null;
  }
}
