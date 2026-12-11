import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { createReferenceSearchHandler } from "../../apps/server/src/modules/work/reference-search.ts";
import { upsertExternalTicket } from "../../apps/server/src/modules/work/ticket-store.ts";
import {
  type TicketFixture,
  withTicketFixture,
} from "../helpers/ticket-admission/fixtures.ts";

const SECRET = "reference-search-cursor-secret-0123456789";
const DIGEST = "a".repeat(64);

type Search = {
  query?: string;
  kind?: string;
  cursor?: string;
  limit?: number;
};
type Item = {
  kind: string;
  type: string | null;
  key: string;
  label: string;
  title: string | null;
  state: string | null;
  provider: string;
  connected: boolean;
  id: string | null;
};
type Group = { kind: string; items: Item[]; nextCursor: string | null };

async function search(
  fx: TicketFixture,
  principalId: string,
  input: Search,
  override: { role?: string; tokenScopes?: string[] } = {},
): Promise<Group[]> {
  const authority = { ...await fx.actor(principalId), ...override };
  const answer = await fx.inTransaction((transaction) =>
    createReferenceSearchHandler(SECRET)(
      { transaction, authority } as unknown as ActionContext,
      input as never,
    )
  );
  return answer.groups as Group[];
}

function groupOf(groups: readonly Group[], kind: string): Group {
  const found = groups.find((group) => group.kind === kind);
  assert(found, `no ${kind} group`);
  return found;
}

async function observe(
  fx: TicketFixture,
  sourceId: string,
  number: number,
  title: string,
  state: "open" | "closed",
) {
  await fx.inTransaction((transaction) =>
    upsertExternalTicket(transaction, {
      organizationId: fx.organizationId,
      sourceId,
      externalTicketId: String(9000 + number),
      number,
      snapshot: {
        title,
        body: "Body",
        bodyTruncated: false,
        labels: [],
        state,
        stateReason: null,
        locked: false,
        container: {
          kind: "repository",
          externalId: fx.repositoryFullName,
          displayName: fx.repositoryFullName,
        },
        links: {
          parent: null,
          subIssuesTotal: 0,
          blockedBy: [],
          blockingTotal: 0,
        },
      },
      requirementsDigest: DIGEST,
      providerUpdateMarker: "2026-12-01T00:00:00Z",
      visibility: "private",
    })
  );
}

async function seedServer(
  fx: TicketFixture,
  label: string,
  owner: string | null,
): Promise<string> {
  const serverId = crypto.randomUUID();
  const connectionId = crypto.randomUUID();
  await fx.owner.query(
    `insert into bakery.mcp_servers (
       id, organization_id, slug, name, transport, source_revision, enabled
     ) values ($1, $2, $3, $4, 'http', 'rev', true)`,
    [serverId, fx.organizationId, `slug-${serverId}`, label],
  );
  await fx.owner.query(
    `insert into bakery.mcp_connections (
       id, organization_id, server_id, label, owner_principal_id
     ) values ($1, $2, $3, $4, $5)`,
    [connectionId, fx.organizationId, serverId, label, owner],
  );
  return connectionId;
}

test("the at menu lists open issues newest first and pages them by cursor", () =>
  withTicketFixture(async (fx) => {
    const sourceId = await fx.insertSource();
    await observe(fx, sourceId, 1, "Retry uploads", "open");
    await observe(fx, sourceId, 2, "Closed already", "closed");
    await observe(fx, sourceId, 3, "Coupon drops at checkout", "open");
    await observe(fx, sourceId, 4, "Uploads stall", "open");

    const menu = await search(fx, fx.adminId, { limit: 2 });
    const first = groupOf(menu, "issue");
    assertEquals(first.items.map((item) => item.label), [
      "Issue #4",
      "Issue #3",
    ]);
    assertEquals(first.items[0].key, `${fx.repositoryFullName}#4`);
    assertEquals(first.items[0].type, "github.issue");
    assertEquals(first.items[0].state, "open");
    assert(first.nextCursor);

    const next = groupOf(
      await search(fx, fx.adminId, {
        kind: "issue",
        cursor: first.nextCursor,
        limit: 2,
      }),
      "issue",
    );
    assertEquals(next.items.map((item) => item.label), ["Issue #1"]);
    assertEquals(next.nextCursor, null);

    const typed = groupOf(
      await search(fx, fx.adminId, { query: "upload" }),
      "issue",
    );
    assertEquals(typed.items.map((item) => item.label), [
      "Issue #4",
      "Issue #1",
    ]);
    const byNumber = groupOf(
      await search(fx, fx.adminId, { query: "#3" }),
      "issue",
    );
    assertEquals(byNumber.items.map((item) => item.label), ["Issue #3"]);
  }));

test("a cursor works only for the kind and text it was made for", () =>
  withTicketFixture(async (fx) => {
    const sourceId = await fx.insertSource();
    await observe(fx, sourceId, 1, "One", "open");
    await observe(fx, sourceId, 2, "Two", "open");
    const cursor = groupOf(
      await search(fx, fx.adminId, { kind: "issue", limit: 1 }),
      "issue",
    ).nextCursor;
    assert(cursor);
    await assertRejects(() =>
      search(fx, fx.adminId, { kind: "issue", query: "One", cursor })
    );
    await assertRejects(() =>
      search(fx, fx.adminId, { kind: "repository", cursor })
    );
    await assertRejects(() => search(fx, fx.adminId, { cursor }));
  }));

test("the at menu greys out providers that are not connected", () =>
  withTicketFixture(async (fx) => {
    const connections = groupOf(
      await search(fx, fx.adminId, {}),
      "connection",
    ).items;
    const byProvider = new Map(
      connections.map((item) => [item.provider, item]),
    );
    assertEquals(byProvider.get("github")?.connected, true);
    assertEquals(byProvider.get("github")?.id, fx.connectionId);
    for (const provider of ["linear", "jira", "slack"]) {
      assertEquals(byProvider.get(provider)?.connected, false, provider);
      assertEquals(byProvider.get(provider)?.id, null, provider);
    }
    const firstPage = groupOf(
      await search(fx, fx.adminId, { kind: "connection", limit: 2 }),
      "connection",
    );
    assertEquals(firstPage.items.length, 2);
    assert(firstPage.nextCursor);
    const secondPage = groupOf(
      await search(fx, fx.adminId, {
        kind: "connection",
        limit: 2,
        cursor: firstPage.nextCursor,
      }),
      "connection",
    );
    assertEquals(secondPage.items.length, 2);
    assertEquals(secondPage.nextCursor, null);
    const filtered = groupOf(
      await search(fx, fx.adminId, { query: "jir" }),
      "connection",
    ).items;
    assertEquals(filtered.map((item) => item.provider), ["jira"]);
  }));

test("the at menu lists repositories, people and only the tools a person may see", () =>
  withTicketFixture(async (fx) => {
    const shared = await seedServer(fx, "Shared docs", null);
    const mine = await seedServer(fx, "Admin notes", fx.adminId);
    const theirs = await seedServer(fx, "Developer notes", fx.developerId);

    const menu = await search(fx, fx.adminId, {});
    const tools = groupOf(menu, "mcp_server").items.map((item) => item.id);
    assert(tools.includes(shared));
    assert(tools.includes(mine));
    assert(!tools.includes(theirs));

    const repositories = groupOf(menu, "repository").items;
    assert(repositories.length >= 1);
    assertEquals(repositories[0].type, "github.repository");
    assertEquals(repositories[0].connected, true);

    const people = groupOf(menu, "person").items.map((item) => item.id);
    assert(people.includes(fx.adminId));
    assert(people.includes(fx.developerId!));
  }));

test("a guest is offered no group the role cannot read", () =>
  withTicketFixture(async (fx) => {
    const sourceId = await fx.insertSource();
    await observe(fx, sourceId, 1, "One", "open");
    const menu = await search(fx, fx.adminId, {}, { role: "guest" });
    assertEquals(menu.map((group) => group.kind), []);
    assertEquals(
      (await search(fx, fx.adminId, {}, { role: "admin" })).map((group) =>
        group.kind
      ),
      [
        "issue",
        "pull_request",
        "repository",
        "connection",
        "mcp_server",
        "person",
      ],
    );
  }));

test("a read-only token gets the read groups and never the people", () =>
  withTicketFixture(async (fx) => {
    const menu = await search(fx, fx.adminId, {}, {
      tokenScopes: ["bakery:read"],
    });
    assertEquals(menu.map((group) => group.kind), [
      "issue",
      "pull_request",
      "repository",
      "connection",
      "mcp_server",
    ]);
  }));

test("a cursor cannot be used by another person", () =>
  withTicketFixture(async (fx) => {
    const sourceId = await fx.insertSource();
    await observe(fx, sourceId, 1, "One", "open");
    await observe(fx, sourceId, 2, "Two", "open");
    const cursor = groupOf(
      await search(fx, fx.adminId, { kind: "issue", limit: 1 }),
      "issue",
    ).nextCursor;
    assert(cursor);
    await assertRejects(() =>
      search(fx, fx.developerId!, { kind: "issue", cursor })
    );
  }));

test("percent and underscore in the text match themselves only", () =>
  withTicketFixture(async (fx) => {
    const sourceId = await fx.insertSource();
    await observe(fx, sourceId, 1, "100% sure", "open");
    await observe(fx, sourceId, 2, "1000 sure", "open");
    await observe(fx, sourceId, 3, "a_b", "open");
    await observe(fx, sourceId, 4, "axb", "open");
    const titles = async (query: string) =>
      groupOf(await search(fx, fx.adminId, { query }), "issue").items.map(
        (item) => item.title,
      );
    assertEquals(await titles("100%"), ["100% sure"]);
    assertEquals(await titles("a_b"), ["a_b"]);
  }));
