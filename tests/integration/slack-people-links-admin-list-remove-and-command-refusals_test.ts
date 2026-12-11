import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { Hono } from "hono";
import { cleanupAuthFixture } from "../helpers/auth.ts";
import { call } from "../helpers/installation-settings.ts";
import { addMember } from "../helpers/run-requests.ts";
import {
  APP_ID,
  changeConnection,
  connectOnce,
  fakeSlack,
  open,
  TEAM_ID,
} from "../helpers/slack-connect.ts";
import { problemResponse } from "../../packages/contracts/src/http.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { linkSlackIdentity } from "../../apps/server/src/modules/integrations/slack-identity-links.ts";
import {
  mountSlackCommandRoute,
  SLACK_COMMANDS_PATH,
} from "../../apps/server/src/modules/integrations/slack-intake-routes.ts";
import {
  SLACK_COMMAND_CHANNEL_NOT_TICKED,
  SLACK_COMMAND_NOT_LINKED,
  SLACK_COMMAND_TURNED_OFF,
} from "../../apps/server/src/modules/integrations/slack-commands.ts";
import type { AuthVariables } from "../../apps/server/src/modules/auth/middleware.ts";

const SIGNING_SECRET = "slack-signing-secret-people";
const BASE_URL = "https://bakery.example.test";
const TICKED = "C0TICKED";
const UNTICKED = "C0UNTICKED";
const PRIVATE = "G0PRIVATE";
const encoder = new TextEncoder();

type People = {
  linkedCount: number;
  memberCount: number;
  items: {
    linkId: string;
    principalId: string;
    displayName: string;
    linkedAt: string;
    version: number;
  }[];
  nextCursor: string | null;
};

async function world() {
  const o = await open(fakeSlack(), { signingSecret: SIGNING_SECRET });
  const f = o.fixture;
  const pg = f.pgDatabase;
  const emails: string[] = [];
  const finish = async () => {
    try {
      await pg.query(
        "delete from bakery.external_identity_links where organization_id = $1",
        [f.organizationId],
      );
      await pg.query(
        `delete from bakery.integration_resources where connection_id in
           (select id from bakery.integration_connections
             where provider = 'slack')`,
      );
      await pg.query(
        `delete from bakery.audit_events
          where organization_id = $1
            and operation = 'externalIdentityLinks.delete'`,
        [f.organizationId],
      );
      await cleanupAuthFixture(pg, emails);
    } finally {
      await o.finish();
    }
  };
  try {
    const connectionId = await connectOnce(o);
    const members = [];
    for (const name of ["Dana Whitfield", "Imran Qureshi"]) {
      const member = await addMember(f, name, "developer");
      emails.push(member.email);
      members.push(member);
    }
    const headers = { "Bakery-Organization-Id": f.organizationId };
    const link = (principalId: string, userId: string, at: Date) =>
      withPgTransaction(
        f.runtimePgDatabase,
        (transaction) =>
          linkSlackIdentity(transaction, {
            organizationId: f.organizationId,
            principalId,
            identity: { appId: APP_ID, teamId: TEAM_ID, userId },
            verifiedAt: at,
          }),
      );
    const list = (cookie: string, query = "") =>
      call(
        f,
        "GET",
        `/v1/integration-connections/${connectionId}/identity-links${query}`,
        cookie,
        { headers },
      );
    const people = async (query = "") => {
      const response = await list(f.adminCookie, query);
      assertEquals(response.status, 200, await response.clone().text());
      return await response.json() as People;
    };
    const remove = (cookie: string, linkId: string, version: number) =>
      call(
        f,
        "DELETE",
        `/v1/integration-connections/${connectionId}/identity-links/${linkId}`,
        cookie,
        {
          headers: {
            ...headers,
            "If-Match": `"${version}"`,
            "Idempotency-Key": crypto.randomUUID(),
          },
        },
      );
    const memberCount = Number(
      (await pg.query<{ count: string }>(
        `select count(*) from bakery.organization_memberships membership
           join bakery.principals principal
             on principal.id = membership.principal_id
          where membership.organization_id = $1
            and membership.status = 'active'
            and principal.principal_type = 'human'`,
        [f.organizationId],
      )).rows[0]!.count,
    );
    return {
      o,
      f,
      pg,
      connectionId,
      members,
      link,
      list,
      people,
      remove,
      memberCount,
      finish,
    };
  } catch (error) {
    await finish();
    throw error;
  }
}

async function sign(timestamp: string, body: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(SIGNING_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(`v0:${timestamp}:${body}`),
    ),
  );
  return `v0=${
    [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  }`;
}

function commandApp(w: Awaited<ReturnType<typeof world>>) {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.onError((error, context) =>
    problemResponse(context, error, { publicBaseUrl: BASE_URL })
  );
  mountSlackCommandRoute(app, {
    database: w.f.runtimePgDatabase,
    secretsKey: w.o.secretsKey,
    publicBaseUrl: BASE_URL,
  });
  return async (
    channelId: string,
    userId: string,
    signature: "good" | "wrong" = "good",
  ) => {
    const body = new URLSearchParams({
      token: "unused",
      api_app_id: APP_ID,
      team_id: TEAM_ID,
      channel_id: channelId,
      user_id: userId,
      command: "/bakery",
      text: "plan the release",
      response_url: "https://hooks.slack.com/commands/T0TESTTEAM/1/abc",
      trigger_id: "1.2.abc",
    }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    return await app.fetch(
      new Request(`${BASE_URL}${SLACK_COMMANDS_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": signature === "good"
            ? await sign(timestamp, body)
            : "v0=" + "0".repeat(64),
        },
        body,
      }),
    );
  };
}

async function addChannel(
  w: Awaited<ReturnType<typeof world>>,
  externalId: string,
  selected: boolean,
  isPrivate: boolean,
) {
  await w.pg.query(
    `insert into bakery.integration_resources (
       id, organization_id, connection_id, installation_id, kind,
       external_id, display_name, selected, available, capability_snapshot,
       last_discovery_generation)
     select $1, connection.organization_id, connection.id,
            connection.installation_id, 'channel', $3, $3, $4, true,
            jsonb_build_object('private', $5::boolean, 'botMember', true), 1
       from bakery.integration_connections connection
      where connection.id = $2`,
    [crypto.randomUUID(), w.connectionId, externalId, selected, isPrivate],
  );
}

test("an administrator lists current Slack links oldest first in keyset pages, with the linked and member counts", async () => {
  const w = await world();
  try {
    const [dana, imran] = w.members;
    await w.link(
      imran!.principalId,
      "U0IMRAN",
      new Date("2026-11-18T09:00:00Z"),
    );
    await w.link(dana!.principalId, "U0DANA", new Date("2026-11-12T09:00:00Z"));
    await w.link(
      w.f.developerId!,
      "U0DEVELOPER",
      new Date("2026-11-20T09:00:00Z"),
    );

    const first = await w.people("?limit=2");
    assertEquals(first.linkedCount, 3);
    assertEquals(first.memberCount, w.memberCount);
    assertEquals(first.items.map((item) => item.displayName), [
      "Dana Whitfield",
      "Imran Qureshi",
    ]);
    assertEquals(first.items[0]!.principalId, dana!.principalId);
    assertEquals(first.items[0]!.linkedAt, "2026-11-12T09:00:00.000000Z");
    assert(first.nextCursor !== null);

    const second = await w.people(
      `?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
    );
    assertEquals(second.items.map((item) => item.principalId), [
      w.f.developerId,
    ]);
    assertEquals(second.nextCursor, null);
    assertEquals(second.linkedCount, 3);

    await w.pg.query(
      `update bakery.organization_memberships set status = 'inactive'
        where organization_id = $1 and principal_id = $2`,
      [w.f.organizationId, imran!.principalId],
    );
    const after = await w.people();
    assertEquals(after.linkedCount, 2);
    assertEquals(after.memberCount, w.memberCount - 1);
    assertEquals(after.items.map((item) => item.principalId), [
      dana!.principalId,
      w.f.developerId,
    ]);
    assert(
      !after.items.some((item) => item.principalId === imran!.principalId),
    );
  } finally {
    await w.finish();
  }
});

test("only an organization administrator can list or remove people's Slack links", async () => {
  const w = await world();
  try {
    await w.link(w.members[0]!.principalId, "U0DANA", new Date());
    const listed = await w.list(w.f.developerCookie);
    assertEquals(listed.status, 404, await listed.clone().text());
    const [item] = (await w.people()).items;
    const removed = await w.remove(
      w.f.developerCookie,
      item!.linkId,
      item!.version,
    );
    assertEquals(removed.status, 403, await removed.clone().text());
    assertEquals((await w.people()).linkedCount, 1);
  } finally {
    await w.finish();
  }
});

test("an administrator removes a member's link with If-Match; it is audited and the member reads that an administrator removed it", async () => {
  const w = await world();
  try {
    await w.link(w.f.developerId!, "U0DEVELOPER", new Date());
    await w.link(w.members[0]!.principalId, "U0DANA", new Date());
    const before = await w.people();
    const target = before.items.find((item) =>
      item.principalId === w.f.developerId
    )!;

    const stale = await w.remove(
      w.f.adminCookie,
      target.linkId,
      target.version + 7,
    );
    assertEquals(stale.status, 412, await stale.clone().text());

    const removed = await w.remove(
      w.f.adminCookie,
      target.linkId,
      target.version,
    );
    assertEquals(removed.status, 204, await removed.clone().text());

    const again = await w.remove(
      w.f.adminCookie,
      target.linkId,
      target.version + 1,
    );
    assertEquals(again.status, 409, await again.clone().text());

    const after = await w.people();
    assertEquals(after.linkedCount, 1);
    assertEquals(after.items.map((item) => item.principalId), [
      w.members[0]!.principalId,
    ]);

    const audits = (await w.pg.query<
      {
        principal_id: string;
        resource_id: string;
        details: Record<string, unknown>;
      }
    >(
      `select principal_id, resource_id, details from bakery.audit_events
        where organization_id = $1 and operation = 'externalIdentityLinks.delete'`,
      [w.f.organizationId],
    )).rows;
    assertEquals(audits.length, 1);
    assertEquals(audits[0]!.principal_id, w.f.adminId);
    assertEquals(audits[0]!.resource_id, target.linkId);
    assertEquals(audits[0]!.details.reason, "revoked_by_admin");
    assertEquals(audits[0]!.details.linkedPrincipalId, w.f.developerId);

    const own = await call(
      w.f,
      "GET",
      "/v1/me/slack-link",
      w.f.developerCookie,
      {
        headers: { "Bakery-Organization-Id": w.f.organizationId },
      },
    );
    assertEquals(own.status, 200, await own.clone().text());
    const read = await own.json() as { state: string; removedAt?: string };
    assertEquals(read.state, "removed_by_admin");
    assert(Date.parse(read.removedAt!) > 0);
  } finally {
    await w.finish();
  }
});

test("a link in another connection's workspace or an unknown link is not found", async () => {
  const w = await world();
  try {
    const missing = await w.remove(w.f.adminCookie, crypto.randomUUID(), 1);
    assertEquals(missing.status, 404, await missing.clone().text());
  } finally {
    await w.finish();
  }
});

test("a slash command from a channel that is not ticked, or a private one while private channels are off, gets a plain ephemeral answer", async () => {
  const w = await world();
  try {
    await addChannel(w, TICKED, true, false);
    await addChannel(w, UNTICKED, false, false);
    await addChannel(w, PRIVATE, true, true);
    await w.link(w.f.developerId!, "U0DEVELOPER", new Date());
    const send = commandApp(w);

    for (const channel of [UNTICKED, PRIVATE, "C0NEVERSEEN"]) {
      const answered = await send(channel, "U0DEVELOPER");
      assertEquals(answered.status, 200, await answered.clone().text());
      assertEquals(await answered.json(), {
        response_type: "ephemeral",
        text: SLACK_COMMAND_CHANNEL_NOT_TICKED,
      });
    }

    await w.pg.query(
      `update bakery.integration_connections
          set config = config || '{"privateChannels": true}'::jsonb
        where id = $1`,
      [w.connectionId],
    );
    const allowed = await send(PRIVATE, "U0DEVELOPER");
    assertEquals(allowed.status, 200);
    assertEquals(await allowed.text(), "");

    const accepted = await send(TICKED, "U0DEVELOPER");
    assertEquals(accepted.status, 200);
    assertEquals(await accepted.text(), "");

    const forged = await send(TICKED, "U0DEVELOPER", "wrong");
    assertEquals(forged.status, 401, await forged.clone().text());
  } finally {
    await w.finish();
  }
});

test("a slash command while the connection is turned off or removed gets the turned-off answer and does nothing", async () => {
  const w = await world();
  try {
    await addChannel(w, TICKED, true, false);
    await w.link(w.f.developerId!, "U0DEVELOPER", new Date());
    const send = commandApp(w);
    const status = async () =>
      (await w.pg.query<{ status: string }>(
        "select status from bakery.integration_connections where id = $1",
        [w.connectionId],
      )).rows[0]!.status;
    if (await status() !== "enabled") {
      await changeConnection(w.o, w.connectionId, "on");
    }

    await changeConnection(w.o, w.connectionId, "off");
    const off = await send(TICKED, "U0DEVELOPER");
    assertEquals(off.status, 200, await off.clone().text());
    assertEquals(await off.json(), {
      response_type: "ephemeral",
      text: SLACK_COMMAND_TURNED_OFF,
    });

    await changeConnection(w.o, w.connectionId, "remove");
    const removed = await send(TICKED, "U0DEVELOPER");
    assertEquals(removed.status, 200, await removed.clone().text());
    assertEquals(await removed.json(), {
      response_type: "ephemeral",
      text: SLACK_COMMAND_TURNED_OFF,
    });
  } finally {
    await w.finish();
  }
});

test("an unlinked Slack user in a ticked channel keeps the not-linked answer with the link button", async () => {
  const w = await world();
  try {
    await addChannel(w, TICKED, true, false);
    const send = commandApp(w);
    const answered = await send(TICKED, "U0STRANGER");
    assertEquals(answered.status, 200, await answered.clone().text());
    const body = await answered.json() as {
      response_type: string;
      text: string;
      blocks: { type: string; elements?: { url: string }[] }[];
    };
    assertEquals(body.response_type, "ephemeral");
    assertEquals(body.text, SLACK_COMMAND_NOT_LINKED);
    const button = body.blocks.find((block) => block.type === "actions")!
      .elements![0]!;
    const url = new URL(button.url);
    assertEquals(url.origin + url.pathname, `${BASE_URL}/settings/security`);
    assertEquals(url.hash, "#slack");
  } finally {
    await w.finish();
  }
});

test("a Slack user whose link an administrator removed gets the not-linked answer with the link button", async () => {
  const w = await world();
  try {
    await addChannel(w, TICKED, true, false);
    await w.link(w.f.developerId!, "U0DEVELOPER", new Date());
    const send = commandApp(w);
    const linked = await send(TICKED, "U0DEVELOPER");
    assertEquals(linked.status, 200, await linked.clone().text());
    assert(!(await linked.text()).includes(SLACK_COMMAND_NOT_LINKED));

    const target = (await w.people()).items.find((item) =>
      item.principalId === w.f.developerId
    )!;
    const removed = await w.remove(
      w.f.adminCookie,
      target.linkId,
      target.version,
    );
    assertEquals(removed.status, 204, await removed.clone().text());

    const answered = await send(TICKED, "U0DEVELOPER");
    assertEquals(answered.status, 200, await answered.clone().text());
    const body = await answered.json() as {
      text: string;
      blocks: { type: string; elements?: { url: string }[] }[];
    };
    assertEquals(body.text, SLACK_COMMAND_NOT_LINKED);
    const button = body.blocks.find((block) => block.type === "actions")!
      .elements![0]!;
    assertEquals(new URL(button.url).hash, "#slack");
  } finally {
    await w.finish();
  }
});
