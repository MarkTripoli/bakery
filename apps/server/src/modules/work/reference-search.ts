import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import { StandardError } from "@bakery/contracts/http";
import type {
  CatalogPermissionKey,
  contractSchemas,
} from "@bakery/contracts/contracts";
import { decodeCursor, encodeCursor } from "../../platform/cursor.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import { scopeAllows } from "../auth/application/scopes.ts";
import { ELIGIBLE_MEMBER_SQL, memberHolds } from "../conversation/mentions.ts";
import type { TrackerIssueHit, TrackerReaders } from "./reference-reader.ts";
import { liveTrackerHits } from "./task-references.ts";
import {
  parseJiraReferenceKey,
  parseLinearReferenceKey,
} from "@bakery/contracts/references";
import { requireWorkTransaction } from "./work-transaction.ts";

type Query = z.output<typeof contractSchemas.ReferenceSearchQuery>;
type Item = z.output<typeof contractSchemas.ReferenceSearchItem>;
type Group = z.output<typeof contractSchemas.ReferenceSearchGroup>;
type Kind = Item["kind"];

const DEFAULT_LIMIT = 5;
const ORDERINGS: Readonly<Record<Kind, string>> = {
  issue: "createdAt:desc,id:desc",
  pull_request: "createdAt:desc,id:desc",
  repository: "position:asc,iteration:asc,id:asc",
  connection: "position:asc,id:asc",
  mcp_server: "position:asc,iteration:asc,id:asc",
  person: "position:asc,iteration:asc,id:asc",
};
const CURSOR_TIME = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const NIL_ID = "00000000-0000-8000-8000-000000000000";

export const REFERENCE_SEARCH_KINDS: readonly Kind[] = [
  "issue",
  "pull_request",
  "repository",
  "connection",
  "mcp_server",
  "person",
];

const READ_PERMISSION: Readonly<Record<Kind, CatalogPermissionKey>> = {
  issue: "externalTicket:read",
  pull_request: "pullRequest:read",
  repository: "repository:read",
  connection: "integrationConnection:read",
  mcp_server: "mcpConnection:read",
  person: "message:write",
};

const PROVIDER_CATALOG = [
  { provider: "github", name: "GitHub" },
  { provider: "linear", name: "Linear" },
  { provider: "jira", name: "Jira" },
  { provider: "slack", name: "Slack" },
] as const;

type Position = {
  createdAt?: string;
  position?: number;
  iteration?: number;
  id: string;
};

type Page = {
  items: Item[];
  next: Position | null;
};

type Scope = {
  transaction: PgTransactionClient;
  organizationId: string;
  principalId: string;
  text: string;
  pattern: string;
  limit: number;
  after: Position | null;
};

function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function pageOf<Row extends { id: string; cursor_created_at?: string }>(
  rows: readonly Row[],
  limit: number,
  toItem: (row: Row) => Item,
): Page {
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return {
    items: shown.map(toItem),
    next: rows.length > limit && last
      ? { createdAt: last.cursor_created_at, id: last.id }
      : null,
  };
}

type TicketRow = {
  id: string;
  key: string;
  state: string;
  href: string;
  title: string;
  provider: string;
  cursor_created_at: string;
};

async function issues(scope: Scope): Promise<Page> {
  const result = await scope.transaction.query<TicketRow>(
    `select ticket.id, ticket.key, ticket.state, ticket.safe_url as href,
            ticket.snapshot->>'title' as title, source.provider,
            to_char(ticket.created_at at time zone 'UTC', ${CURSOR_TIME})
              as cursor_created_at
       from bakery.external_tickets as ticket
       join bakery.ticket_sources as source
         on source.organization_id = ticket.organization_id
        and source.id = ticket.ticket_source_id
      where ticket.organization_id = $1 and ticket.state = 'open'
        and source.provider in ('github', 'linear', 'jira', 'slack')
        and ($2::text = ''
          or ticket.snapshot->>'title' ilike $3 escape '\\'
          or ticket.key ilike $3 escape '\\'
          or ticket.number = $2::text)
        and ($4::timestamptz is null
          or (ticket.created_at, ticket.id) < ($4::timestamptz, $5::uuid))
      order by ticket.created_at desc, ticket.id desc
      limit $6`,
    [
      scope.organizationId,
      scope.text,
      scope.pattern,
      scope.after?.createdAt ?? null,
      scope.after?.id ?? null,
      scope.limit + 1,
    ],
  );
  return pageOf(result.rows, scope.limit, (row) => ({
    kind: "issue",
    type: row.provider === "github"
      ? "github.issue"
      : row.provider === "linear" && parseLinearReferenceKey(row.key) !== null
      ? "linear.issue"
      : row.provider === "jira" && parseJiraReferenceKey(row.key) !== null
      ? "jira.issue"
      : null,
    key: row.key,
    label: row.provider === "linear" || row.provider === "jira"
      ? `Issue ${row.key}`
      : `Issue #${row.key.slice(row.key.lastIndexOf("#") + 1)}`,
    title: row.title,
    state: row.state,
    provider: row.provider as Item["provider"],
    href: row.href,
    connected: true,
    id: null,
  }));
}

type PullRequestRow = {
  id: string;
  owner: string;
  name: string;
  provider_number: number;
  url: string;
  status: string;
  title: string;
  cursor_created_at: string;
};

async function pullRequests(scope: Scope): Promise<Page> {
  const result = await scope.transaction.query<PullRequestRow>(
    `select pr.id, repository.owner, repository.name, pr.provider_number,
            pr.url, pr.status, task.title,
            to_char(task.created_at at time zone 'UTC', ${CURSOR_TIME})
              as cursor_created_at
       from bakery.pull_requests as pr
       join bakery.repositories as repository
         on repository.organization_id = pr.organization_id
        and repository.id = pr.repository_id
       join bakery.tasks as task
         on task.organization_id = pr.organization_id and task.id = pr.task_id
      where pr.organization_id = $1 and pr.status = 'open'
        and ($2::text = ''
          or task.title ilike $3 escape '\\'
          or (repository.owner || '/' || repository.name) ilike $3 escape '\\'
          or pr.provider_number::text = $2::text)
        and ($4::timestamptz is null
          or (task.created_at, pr.id) < ($4::timestamptz, $5::uuid))
      order by task.created_at desc, pr.id desc
      limit $6`,
    [
      scope.organizationId,
      scope.text,
      scope.pattern,
      scope.after?.createdAt ?? null,
      scope.after?.id ?? null,
      scope.limit + 1,
    ],
  );
  return pageOf(result.rows, scope.limit, (row) => ({
    kind: "pull_request",
    type: "github.pull_request",
    key: `${row.owner}/${row.name}!${row.provider_number}`,
    label: `Pull request #${row.provider_number}`,
    title: row.title,
    state: row.status,
    provider: "github",
    href: row.url,
    connected: true,
    id: null,
  }));
}

function namedPage<Row extends { id: string }>(
  rows: readonly Row[],
  limit: number,
  toItem: (row: Row) => Item,
): Page {
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return {
    items: shown.map(toItem),
    next: rows.length > limit && last
      ? { position: 0, iteration: 0, id: last.id }
      : null,
  };
}

async function repositories(scope: Scope): Promise<Page> {
  const result = await scope.transaction.query<
    { id: string; owner: string; name: string }
  >(
    `select repository.id, repository.owner, repository.name
       from bakery.repositories as repository
      where repository.organization_id = $1 and repository.archived_at is null
        and ($2::text = ''
          or (repository.owner || '/' || repository.name) ilike $3 escape '\\')
        and ($4::uuid is null
          or (lower(repository.owner || '/' || repository.name), repository.id) > (
            select lower(after_row.owner || '/' || after_row.name), after_row.id
              from bakery.repositories as after_row
             where after_row.organization_id = $1 and after_row.id = $4::uuid))
      order by lower(repository.owner || '/' || repository.name), repository.id
      limit $5`,
    [
      scope.organizationId,
      scope.text,
      scope.pattern,
      scope.after?.id ?? null,
      scope.limit + 1,
    ],
  );
  return namedPage(result.rows, scope.limit, (row) => ({
    kind: "repository",
    type: "github.repository",
    key: `${row.owner}/${row.name}`,
    label: `${row.owner}/${row.name}`,
    title: null,
    state: null,
    provider: "github",
    href: `https://github.com/${row.owner}/${row.name}`,
    connected: true,
    id: null,
  }));
}

type ConnectionRow = { id: string; provider: string; label: string };

async function connections(scope: Scope): Promise<Page> {
  const result = await scope.transaction.query<ConnectionRow>(
    `select connection.id, connection.provider, connection.label
       from bakery.integration_connections as connection
      where connection.organization_id = $1 and connection.archived_at is null
        and connection.status = 'enabled'`,
    [scope.organizationId],
  );
  const wanted = scope.text.toLowerCase();
  const rows: Item[] = [];
  for (const { provider, name } of PROVIDER_CATALOG) {
    const own = result.rows.filter((row) => row.provider === provider);
    if (own.length === 0) {
      rows.push({
        kind: "connection",
        type: null,
        key: provider,
        label: name,
        title: name,
        state: "not_connected",
        provider,
        href: null,
        connected: false,
        id: null,
      });
      continue;
    }
    for (const row of own) {
      rows.push({
        kind: "connection",
        type: null,
        key: provider,
        label: name,
        title: row.label,
        state: "connected",
        provider,
        href: null,
        connected: true,
        id: row.id,
      });
    }
  }
  const matching = rows.filter((row) =>
    wanted === "" || `${row.label} ${row.title}`.toLowerCase().includes(wanted)
  );
  const start = scope.after?.position ?? 0;
  const end = start + scope.limit;
  return {
    items: matching.slice(start, end),
    next: matching.length > end ? { position: end, id: NIL_ID } : null,
  };
}

async function mcpServers(scope: Scope): Promise<Page> {
  const result = await scope.transaction.query<
    { id: string; name: string; slug: string; status: string }
  >(
    `select connection.id, connection.label as name, server.slug,
            connection.status
       from bakery.mcp_connections as connection
       join bakery.mcp_servers as server
         on server.organization_id = connection.organization_id
        and server.id = connection.server_id
      where connection.organization_id = $1 and connection.status = 'enabled'
        and (connection.owner_principal_id is null
          or connection.owner_principal_id = $6::uuid)
        and ($2::text = ''
          or connection.label ilike $3 escape '\\'
          or server.name ilike $3 escape '\\')
        and ($4::uuid is null
          or (lower(connection.label), connection.id) > (
            select lower(after_row.label), after_row.id
              from bakery.mcp_connections as after_row
             where after_row.organization_id = $1 and after_row.id = $4::uuid
               and (after_row.owner_principal_id is null
                 or after_row.owner_principal_id = $6::uuid)))
      order by lower(connection.label), connection.id
      limit $5`,
    [
      scope.organizationId,
      scope.text,
      scope.pattern,
      scope.after?.id ?? null,
      scope.limit + 1,
      scope.principalId,
    ],
  );
  return namedPage(result.rows, scope.limit, (row) => ({
    kind: "mcp_server",
    type: "mcp.connection",
    key: row.id,
    label: row.name,
    title: row.name,
    state: row.status,
    provider: "mcp",
    href: null,
    connected: true,
    id: row.id,
  }));
}

async function people(scope: Scope): Promise<Page> {
  const result = await scope.transaction.query<
    { id: string; name: string }
  >(
    `select principal.id, principal.display_name as name
     ${ELIGIBLE_MEMBER_SQL}
       and ($2::text = '' or principal.display_name ilike $3 escape '\\')
       and ($4::uuid is null or (lower(principal.display_name), principal.id) > (
         select lower(after_row.display_name), after_row.id
           from bakery.principals as after_row
           join bakery.organization_memberships as after_member
             on after_member.principal_id = after_row.id
            and after_member.organization_id = $1
          where after_row.id = $4::uuid))
     order by lower(principal.display_name), principal.id
     limit $5`,
    [
      scope.organizationId,
      scope.text,
      scope.pattern,
      scope.after?.id ?? null,
      scope.limit + 1,
    ],
  );
  return namedPage(result.rows, scope.limit, (row) => ({
    kind: "person",
    type: null,
    key: row.id,
    label: row.name,
    title: row.name,
    state: null,
    provider: "bakery",
    href: null,
    connected: true,
    id: row.id,
  }));
}

const SEARCHES: Readonly<Record<Kind, (scope: Scope) => Promise<Page>>> = {
  issue: issues,
  pull_request: pullRequests,
  repository: repositories,
  connection: connections,
  mcp_server: mcpServers,
  person: people,
};

export function createReferenceSearchHandler(
  secret: string,
  trackers?: TrackerReaders,
) {
  return async (
    context: ActionContext,
    input: Query,
  ): Promise<{ groups: Group[] }> => {
    const { transaction, actor, organizationId, principalId } =
      requireWorkTransaction(context);
    if (input.cursor !== undefined && input.kind === undefined) {
      throw new StandardError({ code: "INVALID_CURSOR" });
    }
    const text = (input.query ?? "").trim();
    const holder = {
      role: actor.role ?? null,
      customRoleId: actor.customRole?.id ?? null,
      customPermissions: actor.customRole
        ? [...actor.customRole.permissions]
        : [],
    };
    if (actor.accessScope !== undefined) return { groups: [] };
    const readable = (input.kind ? [input.kind] : REFERENCE_SEARCH_KINDS)
      .filter((kind) =>
        memberHolds(holder, [READ_PERMISSION[kind]]) &&
        (actor.tokenScopes === undefined ||
          scopeAllows(READ_PERMISSION[kind], actor.tokenScopes))
      );
    const groups: Group[] = [];
    for (const kind of readable) {
      const binding = {
        action: "references.search",
        principalId,
        organizationId,
        ordering: ORDERINGS[kind],
        filters: JSON.stringify({ kind, text }),
        schemaVersion: 1,
      };
      const after = input.kind
        ? await decodeCursor(secret, input.cursor, binding)
        : null;
      const limit = input.limit ?? DEFAULT_LIMIT;
      const liveLimit = Math.floor(limit / 2);
      let live: readonly TrackerIssueHit[] = [];
      if (
        kind === "issue" && after === null && input.cursor === undefined &&
        liveLimit > 0 && trackers !== undefined &&
        memberHolds(holder, [READ_PERMISSION.connection]) &&
        (actor.tokenScopes === undefined ||
          scopeAllows(READ_PERMISSION.connection, actor.tokenScopes))
      ) {
        const handles = [];
        for (const reader of [trackers.linear, trackers.jira]) {
          const located = await reader.locate(transaction, {
            organizationId,
            principalId,
          });
          if (located.kind === "readable") handles.push(located.handle);
        }
        if (handles.length > 0) {
          const share = Math.ceil(liveLimit / handles.length);
          const lists = liveTrackerHits(
            context,
            handles.map((handle) => ({ handle, text, limit: share })),
          );
          live = Array.from(
            { length: share },
            (_, row) => lists.flatMap((list) => list[row] ?? []),
          ).flat().slice(0, liveLimit);
        }
      }
      const page = await SEARCHES[kind]({
        transaction,
        organizationId,
        principalId,
        text,
        pattern: likePattern(text),
        limit: limit - live.length,
        after,
      });
      const liveKeys = new Set(live.map((hit) => `${hit.type} ${hit.key}`));
      const liveItems: Item[] = live.map((hit) => ({
        kind: "issue",
        type: hit.type,
        key: hit.key,
        label: `Issue ${hit.key}`,
        title: hit.title,
        state: hit.state,
        provider: hit.type === "jira.issue" ? "jira" : "linear",
        href: hit.href,
        connected: true,
        id: null,
      }));
      groups.push({
        kind,
        items: [
          ...liveItems,
          ...page.items.filter((item) =>
            !liveKeys.has(`${item.type} ${item.key}`)
          ),
        ],
        nextCursor: page.next
          ? await encodeCursor(secret, binding, page.next)
          : null,
      });
    }
    return { groups };
  };
}
