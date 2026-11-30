import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import { contractSchemas, OrganizationRole } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import { IntegrationsImplementedAction as Action } from "@bakery/contracts/implemented-actions";
import { appendDomainEvent } from "@bakery/persistence";
import { decodeCursor } from "../../platform/cursor.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import { recordAuthAudit } from "../auth/application/audit.ts";
import { roleSatisfies } from "../auth/application/authority.ts";
import { organizationActor } from "./auth-attempts.ts";
import { DEFAULT_LIMIT, keysetPage, listBinding } from "./connections.ts";
import {
  revokeSlackIdentityLink,
  SLACK_LINK_PROVIDER,
} from "./slack-identity-links.ts";
import { connectionPath, requireExpectedVersion } from "./updates.ts";

type People = z.output<typeof contractSchemas.IdentityLinkedPeople>;
type CursorQuery = z.output<typeof contractSchemas.CursorQuery>;

const TIMESTAMP = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const OLDEST_LINK_FIRST = "linkedAt:asc,id:asc";
const IDENTITY_LINK_CHANGED = "integration.identity_link_changed";

const currentLinks = `from bakery.external_identity_links as link
  join bakery.organization_memberships as membership
    on membership.organization_id = link.organization_id
   and membership.principal_id = link.principal_id
   and membership.status = 'active'
  join bakery.principals as principal on principal.id = link.principal_id
 where link.organization_id = $1 and link.provider = $2
   and link.identity_scope = $3 and link.state = 'active'`;

async function slackWorkspace(
  transaction: PgTransactionClient,
  organizationId: string,
  connectionId: string,
): Promise<string> {
  const found = await transaction.query<{ teamId: string | null }>(
    `select external_account_id as "teamId"
       from bakery.integration_connections
      where organization_id = $1 and id = $2 and provider = $3
        and archived_at is null`,
    [organizationId, connectionId, SLACK_LINK_PROVIDER],
  );
  const teamId = found.rows[0]?.teamId;
  if (teamId === undefined || teamId === null) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return teamId;
}

type PersonRow = {
  id: string;
  principalId: string;
  displayName: string;
  linkedAt: string;
  version: number;
  cursorCreatedAt: string;
};

export function createLinkedPeopleListHandler(cursorSecret: string) {
  return async function listLinkedPeople(
    context: ActionContext,
    input: CursorQuery,
  ): Promise<People> {
    const { context: value, actor } = organizationActor(context);
    const connectionId = connectionPath(value);
    const binding = {
      ...await listBinding(Action.ExternalIdentityLinksList, actor, {
        connectionId,
      }),
      ordering: OLDEST_LINK_FIRST,
    };
    const position = await decodeCursor(cursorSecret, input.cursor, binding);
    const { transaction } = value;
    const teamId = await slackWorkspace(
      transaction,
      actor.organizationId,
      connectionId,
    );
    const scope = [actor.organizationId, SLACK_LINK_PROVIDER, teamId];
    const rows = await transaction.query<PersonRow>(
      `select link.id, link.principal_id as "principalId",
              principal.display_name as "displayName",
              to_char(link.verified_at at time zone 'UTC', ${TIMESTAMP})
                as "linkedAt",
              link.version,
              to_char(link.verified_at at time zone 'UTC', ${TIMESTAMP})
                as "cursorCreatedAt"
         ${currentLinks}
          and ($4::timestamptz is null
            or (link.verified_at, link.id) > ($4, $5::uuid))
        order by link.verified_at, link.id
        limit $6`,
      [
        ...scope,
        position?.createdAt ?? null,
        position?.id ?? null,
        (input.limit ?? DEFAULT_LIMIT) + 1,
      ],
    );
    const counts = await transaction.query<
      { linkedCount: number; memberCount: number }
    >(
      `select (select count(*)::int ${currentLinks}) as "linkedCount",
              (select count(*)::int
                 from bakery.organization_memberships as member
                 join bakery.principals as person on person.id = member.principal_id
                where member.organization_id = $1 and member.status = 'active'
                  and person.principal_type = 'human') as "memberCount"`,
      scope,
    );
    const page = await keysetPage(
      cursorSecret,
      binding,
      input.limit,
      rows.rows,
    );
    return contractSchemas.IdentityLinkedPeople.parse({
      linkedCount: counts.rows[0]!.linkedCount,
      memberCount: counts.rows[0]!.memberCount,
      items: page.rows.map((row) => ({
        linkId: row.id,
        principalId: row.principalId,
        displayName: row.displayName,
        linkedAt: row.linkedAt,
        version: row.version,
      })),
      nextCursor: page.nextCursor,
    });
  };
}

function linkPath(context: ActionContext): string {
  const parsed = contractSchemas.IdPath.safeParse({
    id: context.params.linkId,
  });
  if (!parsed.success) throw new StandardError({ code: "MALFORMED_REQUEST" });
  return parsed.data.id;
}

export async function removeLinkedPerson(
  context: ActionContext,
): Promise<null> {
  const { context: value, actor } = organizationActor(context);
  const connectionId = connectionPath(value);
  const linkId = linkPath(value);
  const expectedVersion = requireExpectedVersion(value);
  const { transaction } = value;
  const teamId = await slackWorkspace(
    transaction,
    actor.organizationId,
    connectionId,
  );
  const current = await transaction.query<
    { principalId: string; state: string; version: number }
  >(
    `select principal_id as "principalId", state, version
       from bakery.external_identity_links
      where organization_id = $1 and id = $2 and provider = $3
        and identity_scope = $4
      for update`,
    [actor.organizationId, linkId, SLACK_LINK_PROVIDER, teamId],
  );
  const row = current.rows[0];
  const administrator = actor.role !== undefined &&
    roleSatisfies(actor.role, OrganizationRole.Admin);
  const ownLink = row?.principalId === actor.subject.principalId;
  if (row === undefined || (!administrator && !ownLink)) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const reason = administrator && !ownLink
    ? "revoked_by_admin"
    : "unlinked_by_member";
  if (row.version !== expectedVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  if (row.state !== "active") {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "link_revoked" },
    });
  }
  const revoked = await revokeSlackIdentityLink(transaction, {
    organizationId: actor.organizationId,
    linkId,
    revokedBy: actor.subject.principalId,
    reason,
    at: new Date(),
  });
  if (!revoked.ok) throw new StandardError({ code: "INTERNAL" });
  await recordAuthAudit(transaction, value, {
    organizationId: actor.organizationId,
    principalId: actor.subject.principalId,
    operation: Action.ExternalIdentityLinksDelete,
    resourceType: "external_identity_link",
    resourceId: linkId,
    details: {
      provider: SLACK_LINK_PROVIDER,
      connectionId,
      linkedPrincipalId: row.principalId,
      reason,
      version: revoked.link.version,
    },
  });
  await appendDomainEvent(transaction, {
    organizationId: actor.organizationId,
    eventType: IDENTITY_LINK_CHANGED,
    aggregateId: linkId,
    aggregateVersion: revoked.link.version,
    payload: { resourceId: linkId, resourceVersion: revoked.link.version },
    traceId: value.traceId,
  });
  return null;
}
