import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { Hono } from "hono";
import { problemResponse } from "../../packages/contracts/src/http.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import { registerSlackInstallation } from "../../apps/server/src/modules/integrations/slack-receipts.ts";
import type { SlackInstallation } from "../../apps/server/src/modules/integrations/slack-scope.ts";
import {
  mountSlackInteractionRoute,
  SLACK_INTERACTIONS_PATH,
} from "../../apps/server/src/modules/integrations/slack-intake-routes.ts";
import {
  sealInstallationSecret,
  writeInstallationSecretVersion,
} from "../../apps/server/src/modules/secrets/installation-secrets.ts";
import type { AuthVariables } from "../../apps/server/src/modules/auth/middleware.ts";
import { openInstallationFixture } from "../helpers/installation-settings.ts";
import {
  assertAccepted,
  openSlackThreadWorld,
  SLACK_THREAD_CHANNEL,
} from "../helpers/slack-thread-world.ts";
import { SLACK_COPY_DELIVERED_EVENT } from "../../apps/server/src/modules/integrations/slack-outbound.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { rm, writeFile } from "node:fs/promises";

const encoder = new TextEncoder();
const BASE_URL = "https://bakery.example.test";

async function sign(timestamp: string, body: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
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

type Workspace = SlackInstallation & { secret: string; secretId: string };

async function world(appCount = 2) {
  const directory = await makeTempDir({
    prefix: "bakery-slack-interactions-",
  });
  const keyFile = `${directory}/key`;
  await writeFile(keyFile, crypto.getRandomValues(new Uint8Array(32)), {
    mode: 0o600,
  });
  const fixture = await openInstallationFixture(true, {
    secretsKey: { file: keyFile, keyId: "slack-interactions-key-v1" },
  });
  const workspaces: Workspace[] = [];
  try {
    for (let index = 0; index < appCount; index++) {
      const secret = `app-${index}-secret`;
      const suffix = crypto.randomUUID().replaceAll("-", "").toUpperCase();
      const installation: SlackInstallation = {
        kind: "workspace",
        appId: `A${suffix.slice(0, 10)}`,
        teamId: `T${suffix.slice(10, 20)}`,
        botUserId: `U${suffix.slice(20, 30)}`,
        scopes: [],
      };
      const sealed = await sealInstallationSecret(
        fixture.config.secretsKey,
        null,
        secret,
      );
      const registered = await withPgTransaction(
        fixture.runtimePgDatabase,
        async (transaction) => {
          await writeInstallationSecretVersion(transaction, sealed, {
            name: `Slack ${installation.appId}`,
            provider: "slack",
            principalId: fixture.adminId,
          });
          return await registerSlackInstallation(transaction, {
            organizationId: fixture.organizationId,
            installation,
            signingSecretId: sealed.secretId,
          });
        },
      );
      assert(registered.ok);
      workspaces.push({ ...installation, secret, secretId: sealed.secretId });
    }
  } catch (error) {
    await fixture.finish();
    await rm(directory, { recursive: true });
    throw error;
  }
  const app = new Hono<{ Variables: AuthVariables }>();
  app.onError((error, context) =>
    problemResponse(context, error, { publicBaseUrl: BASE_URL })
  );
  mountSlackInteractionRoute(app, {
    database: fixture.runtimePgDatabase,
    secretsKey: fixture.config.secretsKey,
  });
  const post = async (body: string, secret: string) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await app.fetch(
      new Request(`${BASE_URL}${SLACK_INTERACTIONS_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": await sign(timestamp, body, secret),
        },
        body,
      }),
    );
    await response.body?.cancel();
    return response.status;
  };
  const receipts = async () =>
    (await fixture.pgDatabase.query<
      { app_id: string; installation_id: string }
    >(
      `select app_id, installation_id from bakery.slack_interaction_receipts
        where organization_id = $1`,
      [fixture.organizationId],
    )).rows;
  const installationOf = async (appId: string) =>
    (await fixture.pgDatabase.query<{ id: string }>(
      "select id from bakery.slack_installations where app_id = $1",
      [appId],
    )).rows[0]!.id;
  return {
    fixture,
    workspaces,
    one: workspaces[0]!,
    two: workspaces[1]!,
    post,
    receipts,
    installationOf,
    finish: async () => {
      try {
        await fixture.pgDatabase.query(
          "delete from bakery.slack_installations where app_id = any($1)",
          [workspaces.map((workspace) => workspace.appId)],
        );
        await fixture.pgDatabase.query(
          "update bakery.secrets set active_version_id = null where id = any($1)",
          [workspaces.map((workspace) => workspace.secretId)],
        );
        await fixture.pgDatabase.query(
          "delete from bakery.secret_versions where secret_id = any($1)",
          [workspaces.map((workspace) => workspace.secretId)],
        );
        await fixture.pgDatabase.query(
          "delete from bakery.secrets where id = any($1)",
          [workspaces.map((workspace) => workspace.secretId)],
        );
      } finally {
        try {
          await fixture.finish();
        } finally {
          await rm(directory, { recursive: true });
        }
      }
    },
  };
}

function press(workspace: SlackInstallation, actionTs: string): string {
  return new URLSearchParams({
    payload: JSON.stringify({
      type: "block_actions",
      api_app_id: workspace.appId,
      team: { id: workspace.teamId },
      user: { id: "U0PRESSER" },
      channel: { id: "D0PRESSES" },
      container: { message_ts: "1700000000.1" },
      actions: [{
        action_id: "approve",
        block_id: "request",
        type: "button",
        value: crypto.randomUUID(),
        action_ts: actionTs,
      }],
    }),
  }).toString();
}

test("an interaction signed by one Slack app cannot act for another app", async () => {
  const w = await world();
  try {
    assertEquals(await w.post(press(w.two, "1700000001.1"), w.one.secret), 401);
    assertEquals(await w.post(press(w.one, "1700000001.2"), w.two.secret), 401);
    assertEquals(await w.receipts(), []);
    assertEquals(await w.post(press(w.one, "1700000001.3"), w.one.secret), 200);
    assertEquals(await w.receipts(), [{
      app_id: w.one.appId,
      installation_id: await w.installationOf(w.one.appId),
    }]);
  } finally {
    await w.finish();
  }
});

test("an interaction signed with a secret no active installation holds is refused", async () => {
  const w = await world();
  try {
    assertEquals(await w.post("payload=%7Bnot-json", "unknown-secret"), 401);
    assertEquals(await w.post("not a form at all", "unknown-secret"), 401);
    assertEquals(await w.post("payload=%7Bnot-json", w.one.secret), 401);
    assertEquals(await w.receipts(), []);
  } finally {
    await w.finish();
  }
});

test("a disabled installation's secret no longer admits an interaction", async () => {
  const w = await world();
  try {
    await w.fixture.pgDatabase.query(
      "update bakery.slack_installations set status = 'disabled' where app_id = $1",
      [w.one.appId],
    );
    assertEquals(await w.post(press(w.one, "1700000002.1"), w.one.secret), 401);
    assertEquals(await w.receipts(), []);
  } finally {
    await w.finish();
  }
});

test("every active Slack app's press is admitted, however many apps are active", async () => {
  const w = await world(18);
  try {
    for (const [index, workspace] of w.workspaces.entries()) {
      assertEquals(
        await w.post(
          press(workspace, `1700000001.${index + 1}`),
          workspace.secret,
        ),
        200,
      );
    }
    assertEquals(
      new Set((await w.receipts()).map((receipt) => receipt.app_id)),
      new Set(w.workspaces.map((workspace) => workspace.appId)),
    );
  } finally {
    await w.finish();
  }
});

test("a press's expiring response URL is never kept by the receipt, its event or the outbox", async () => {
  const w = await world(1);
  const secretUrl =
    "https://hooks.slack.com/actions/T0SECRET/1234567890/SeCrEtReSpOnSeToKeN";
  try {
    const payload = JSON.parse(
      new URLSearchParams(press(w.one, "1700000009.1")).get("payload")!,
    );
    const body = new URLSearchParams({
      payload: JSON.stringify({ ...payload, response_url: secretUrl }),
    }).toString();
    assertEquals(await w.post(body, w.one.secret), 200);
    assertEquals((await w.receipts()).length, 1);
    const leaks = await w.fixture.pgDatabase.query<{ count: number }>(
      `select (
         (select count(*) from bakery.slack_interaction_receipts receipt
           where organization_id = $1 and receipt::text like $2)
       + (select count(*) from bakery.domain_events event
           where organization_id = $1 and event::text like $2)
       + (select count(*) from bakery.outbox item
           where organization_id = $1 and item::text like $2)
       )::int as count`,
      [w.fixture.organizationId, "%SeCrEtReSpOnSeToKeN%"],
    );
    assertEquals(leaks.rows[0]!.count, 0);
  } finally {
    await w.finish();
  }
});

test("a Slack copy goes only to its bound thread, and a post Slack places anywhere else is never recorded as delivered", async () => {
  const w = await openSlackThreadWorld();
  try {
    assertAccepted(
      await w.mention({
        eventId: `Ev${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
        ts: "1800000400.000400",
        text: "<@U0TESTBOT> who can see this?",
      }),
    );
    const [binding] = await w.binding();
    assert(binding !== undefined);
    w.mode.current = "misroute";
    await w.runTurn(binding.conversation_id, [
      { type: "reply", body: "Only this thread." },
    ]);
    const results = await w.sendDue();
    assertEquals(results.map((result) => result.kind), [
      "failed",
      "failed",
      "failed",
    ]);
    assert(
      w.posts().every((post) =>
        (post.body as { channel: string }).channel === SLACK_THREAD_CHANNEL
      ),
    );
    const rows = await w.outbound();
    assertEquals(
      rows.filter((row) => row.kind !== "progress_close").map((row) =>
        row.failure_code
      ),
      ["wrong_audience", "wrong_audience"],
    );
    assertEquals(w.updates(), []);
    assert(rows.every((row) => row.slack_ts === null));
    assertEquals(await w.copyEvents(SLACK_COPY_DELIVERED_EVENT), []);
  } finally {
    await w.finish();
  }
});
