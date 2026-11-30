import { assertEquals } from "@std/assert";
import { call } from "../helpers/installation-settings.ts";
import {
  changeConnection,
  connectOnce,
  fakeSlack,
  type FakeSlackChannel,
  open,
} from "../helpers/slack-connect.ts";
import { createFakeGitHubApp } from "../helpers/fake-github-app.ts";
import { executeDiscovery } from "../../apps/server/src/modules/integrations/discoveries.ts";
import { createInstallationTokenBroker } from "../../apps/server/src/modules/integrations/token-broker.ts";

type Opened = Awaited<ReturnType<typeof open>>;
type Slack = ReturnType<typeof fakeSlack>;

type Channel = {
  id: string;
  externalId: string;
  displayName: string;
  selected: boolean;
  available: boolean;
  capabilitySnapshot: { private: boolean; botMember: boolean };
};

const channel = (
  id: string,
  name: string,
  facts: Partial<FakeSlackChannel> = {},
): FakeSlackChannel => ({
  id,
  name,
  is_private: false,
  is_member: true,
  is_archived: false,
  ...facts,
});

const WORKSPACE_CHANNELS = [
  channel("C0RELEASES", "eng-releases"),
  channel("C0RUNS", "bakery-runs", { is_member: false }),
  channel("G0INCIDENT", "incident-room", { is_private: true }),
  channel("C0OLD", "old-launch", { is_archived: true }),
];

const headers = (o: Opened, extra: Record<string, string> = {}) => ({
  "Bakery-Organization-Id": o.fixture.organizationId,
  ...extra,
});

async function discover(o: Opened, slack: Slack, connectionId: string) {
  const response = await call(
    o.fixture,
    "POST",
    `/v1/integration-connections/${connectionId}/discoveries`,
    o.fixture.adminCookie,
    {
      body: {},
      headers: headers(o, { "Idempotency-Key": crypto.randomUUID() }),
    },
  );
  assertEquals(response.ok, true, await response.clone().text());
  const { discoveryId } = await response.json() as { discoveryId: string };
  const github = createFakeGitHubApp({});
  const result = await executeDiscovery(
    {
      database: o.fixture.runtimePgDatabase!,
      github: github.client,
      secretsKey: o.secretsKey,
      broker: createInstallationTokenBroker({
        github: github.client,
        secretsKey: o.secretsKey,
      }),
      oauth2Fetch: slack.fetch,
    },
    discoveryId,
    new AbortController().signal,
  );
  await o.fixture.pgDatabase.query(
    "update bakery.integration_discoveries set not_before = now() - interval '1 hour' where connection_id = $1",
    [connectionId],
  );
  return result;
}

async function page(o: Opened, connectionId: string, cursor?: string) {
  const query = new URLSearchParams({ kind: "channel", limit: "2" });
  if (cursor !== undefined) query.set("cursor", cursor);
  const response = await call(
    o.fixture,
    "GET",
    `/v1/integration-connections/${connectionId}/resources?${query}`,
    o.fixture.adminCookie,
    { headers: headers(o) },
  );
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as {
    items: Channel[];
    nextCursor: string | null;
  };
}

async function channels(o: Opened, connectionId: string) {
  const all: Channel[] = [];
  let cursor: string | undefined;
  do {
    const result = await page(o, connectionId, cursor);
    all.push(...result.items);
    cursor = result.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return new Map(all.map((item) => [item.externalId, item]));
}

async function version(o: Opened, connectionId: string) {
  const response = await call(
    o.fixture,
    "GET",
    `/v1/integration-connections/${connectionId}`,
    o.fixture.adminCookie,
    { headers: headers(o) },
  );
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as {
    version: number;
    status: string;
    config: Record<string, unknown>;
  };
}

function select(
  o: Opened,
  connectionId: string,
  resourceId: string,
  selected: boolean,
  ifMatch: number | null,
) {
  return call(
    o.fixture,
    "PATCH",
    `/v1/integration-connections/${connectionId}/resources/${resourceId}`,
    o.fixture.adminCookie,
    {
      body: { selected },
      headers: headers(o, {
        "Idempotency-Key": crypto.randomUUID(),
        ...(ifMatch === null ? {} : { "If-Match": `"${ifMatch}"` }),
      }),
    },
  );
}

function setPrivateChannels(
  o: Opened,
  connectionId: string,
  privateChannels: boolean,
  ifMatch: number,
) {
  return call(
    o.fixture,
    "PATCH",
    `/v1/integration-connections/${connectionId}`,
    o.fixture.adminCookie,
    {
      body: { settings: { privateChannels } },
      headers: headers(o, {
        "Idempotency-Key": crypto.randomUUID(),
        "If-Match": `"${ifMatch}"`,
      }),
    },
  );
}

async function reason(response: Response) {
  const body = await response.json() as { code: string; reason?: string };
  return [response.status, body.code, body.reason ?? null];
}

async function selectNow(
  o: Opened,
  connectionId: string,
  resourceId: string,
  selected: boolean,
) {
  const current = await version(o, connectionId);
  const response = await select(
    o,
    connectionId,
    resourceId,
    selected,
    current.version,
  );
  assertEquals(response.status, 200, await response.clone().text());
}

Deno.test("discovering a Slack connection lists its channels in keyset pages with their facts", async () => {
  const slack = fakeSlack();
  slack.answers.channels = WORKSPACE_CHANNELS;
  const o = await open(slack);
  try {
    const connectionId = await connectOnce(o);
    const result = await discover(o, slack, connectionId);
    assertEquals(result.kind === "finished" && result.status, "completed");
    const listCalls = slack.calls.filter((entry) =>
      entry.url === "https://slack.com/api/conversations.list"
    );
    assertEquals(listCalls.length, 2);
    assertEquals(
      new URLSearchParams(listCalls[0]!.body).get("types"),
      "public_channel,private_channel",
    );
    const unfiltered = await call(
      o.fixture,
      "GET",
      `/v1/integration-connections/${connectionId}/resources?limit=50`,
      o.fixture.adminCookie,
      { headers: headers(o) },
    );
    assertEquals(unfiltered.status, 200, await unfiltered.clone().text());
    const first = await page(o, connectionId);
    assertEquals(first.items.length, 2);
    assertEquals(typeof first.nextCursor, "string");
    const listed = await channels(o, connectionId);
    assertEquals(
      [...listed.values()].map((item) => [
        item.externalId,
        item.displayName,
        item.selected,
        item.available,
        item.capabilitySnapshot.private,
        item.capabilitySnapshot.botMember,
      ]).sort(),
      [
        ["C0OLD", "old-launch", false, false, false, true],
        ["C0RELEASES", "eng-releases", false, true, false, true],
        ["C0RUNS", "bakery-runs", false, true, false, false],
        ["G0INCIDENT", "incident-room", false, true, true, true],
      ],
    );
  } finally {
    await o.finish();
  }
});

Deno.test("an administrator ticks Slack channels under If-Match", async () => {
  const slack = fakeSlack();
  slack.answers.channels = WORKSPACE_CHANNELS;
  const o = await open(slack);
  try {
    const connectionId = await connectOnce(o);
    await discover(o, slack, connectionId);
    const listed = await channels(o, connectionId);
    const releases = listed.get("C0RELEASES")!.id;
    const before = await version(o, connectionId);

    assertEquals(
      await reason(await select(o, connectionId, releases, true, null)),
      [428, "PRECONDITION_REQUIRED", null],
    );
    assertEquals(
      await reason(
        await select(o, connectionId, releases, true, before.version + 5),
      ),
      [412, "PRECONDITION_FAILED", null],
    );
    assertEquals(
      (await channels(o, connectionId)).get("C0RELEASES")!.selected,
      false,
    );

    const ticked = await select(
      o,
      connectionId,
      releases,
      true,
      before.version,
    );
    assertEquals(ticked.status, 200, await ticked.clone().text());
    assertEquals((await ticked.json() as Channel).selected, true);
    assertEquals((await version(o, connectionId)).version, before.version + 1);

    const archived = listed.get("C0OLD")!.id;
    const current = await version(o, connectionId);
    assertEquals(
      await reason(
        await select(o, connectionId, archived, true, current.version),
      ),
      [409, "STATE_CONFLICT", "resource_unavailable"],
    );
  } finally {
    await o.finish();
  }
});

Deno.test("a private channel is refused until the private-channels switch is on, and the switch is audited", async () => {
  const slack = fakeSlack();
  slack.answers.channels = WORKSPACE_CHANNELS;
  const o = await open(slack);
  try {
    const connectionId = await connectOnce(o);
    await discover(o, slack, connectionId);
    const incident = (await channels(o, connectionId)).get("G0INCIDENT")!.id;
    const start = await version(o, connectionId);
    assertEquals(
      await reason(
        await select(o, connectionId, incident, true, start.version),
      ),
      [409, "STATE_CONFLICT", "private_channels_off"],
    );

    const switched = await setPrivateChannels(
      o,
      connectionId,
      true,
      start.version,
    );
    assertEquals(switched.status, 200, await switched.clone().text());
    const on = await switched.json() as {
      version: number;
      config: Record<string, unknown>;
    };
    assertEquals(on.config.privateChannels, true);
    assertEquals(on.version, start.version + 1);

    await selectNow(o, connectionId, incident, true);
    assertEquals(
      (await channels(o, connectionId)).get("G0INCIDENT")!.selected,
      true,
    );

    const off = await setPrivateChannels(
      o,
      connectionId,
      false,
      (await version(o, connectionId)).version,
    );
    assertEquals(off.status, 200, await off.clone().text());
    assertEquals(
      (await channels(o, connectionId)).get("G0INCIDENT")!.selected,
      true,
    );

    const audits = (await o.fixture.pgDatabase.query<{ details: string }>(
      `select details::text as details from bakery.audit_events
        where operation = 'integrationConnections.update' and resource_id = $1
        order by created_at, id`,
      [connectionId],
    )).rows.map((row) => JSON.parse(row.details).privateChannels);
    assertEquals(audits, [{ from: false, to: true }, {
      from: true,
      to: false,
    }]);

    assertEquals(
      await reason(
        await call(
          o.fixture,
          "PATCH",
          `/v1/integration-connections/${connectionId}`,
          o.fixture.adminCookie,
          {
            body: { settings: { privateChannels: "yes" } },
            headers: headers(o, {
              "Idempotency-Key": crypto.randomUUID(),
              "If-Match": `"${(await version(o, connectionId)).version}"`,
            }),
          },
        ),
      ),
      [422, "UNPROCESSABLE", null],
    );
  } finally {
    await o.finish();
  }
});

Deno.test("an enabled Slack connection keeps its last channel, and a vanished channel stays ticked but unavailable", async () => {
  const slack = fakeSlack();
  slack.answers.channels = WORKSPACE_CHANNELS;
  const o = await open(slack);
  try {
    const connectionId = await connectOnce(o);
    await discover(o, slack, connectionId);
    const listed = await channels(o, connectionId);
    const releases = listed.get("C0RELEASES")!.id;
    const runs = listed.get("C0RUNS")!.id;
    await selectNow(o, connectionId, releases, true);
    await selectNow(o, connectionId, runs, true);
    await changeConnection(o, connectionId, "on");

    await selectNow(o, connectionId, runs, false);
    const current = await version(o, connectionId);
    assertEquals(
      await reason(
        await select(o, connectionId, releases, false, current.version),
      ),
      [409, "STATE_CONFLICT", "no_selected_resource"],
    );

    slack.answers.channels = WORKSPACE_CHANNELS.filter((item) =>
      item.id !== "C0RELEASES"
    );
    const result = await discover(o, slack, connectionId);
    assertEquals(
      result.kind === "finished" && [result.status, result.unavailable],
      ["completed", 1],
    );
    const gone = (await channels(o, connectionId)).get("C0RELEASES")!;
    assertEquals([gone.selected, gone.available], [true, false]);
  } finally {
    await o.finish();
  }
});
