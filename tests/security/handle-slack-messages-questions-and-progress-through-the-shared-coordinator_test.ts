import { assert, assertEquals } from "@std/assert";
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
  const directory = await Deno.makeTempDir({
    prefix: "bakery-slack-interactions-",
  });
  const keyFile = `${directory}/key`;
  await Deno.writeFile(keyFile, crypto.getRandomValues(new Uint8Array(32)), {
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
    await Deno.remove(directory, { recursive: true });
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
          await Deno.remove(directory, { recursive: true });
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

Deno.test("an interaction signed by one Slack app cannot act for another app", async () => {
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

Deno.test("an interaction signed with a secret no active installation holds is refused", async () => {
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

Deno.test("a disabled installation's secret no longer admits an interaction", async () => {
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

Deno.test("every active Slack app's press is admitted, however many apps are active", async () => {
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
