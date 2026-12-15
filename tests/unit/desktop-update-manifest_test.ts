import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import { ActionRegistry } from "../../packages/contracts/src/action-registry.ts";
import { createApiRouter } from "../../packages/contracts/src/http.ts";
import {
  compareSemver,
  type DesktopUpdateFeed,
  readDesktopUpdateFeed,
} from "../../packages/config/src/desktop-update-feed.ts";
import { readRuntimeConfig } from "../../packages/config/src/env.ts";
import { desktopUpdatesGetAction } from "../../apps/server/src/modules/auth/transport/http/v1/desktop-update-handler.ts";
import { createApp } from "../../apps/server/src/app.ts";
import { signSessionCookie } from "../helpers/auth.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PRINCIPAL_ID = "00000000-0000-4000-8000-000000000077";

const release = {
  version: "1.4.0",
  pub_date: "2026-11-20T09:00:00Z",
  url: "https://releases.example.test/bakery_1.4.0_amd64.deb",
  signature: "untrusted comment: signature from minisign secret key\nRWQ=",
  notes: "Faster start.",
};
const feed: DesktopUpdateFeed = { "linux-x86_64": release };

function app(configured: DesktopUpdateFeed | undefined, signedIn = true) {
  const registry = new ActionRegistry();
  registry.register(desktopUpdatesGetAction(configured));
  return createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
    createContext: () =>
      signedIn
        ? {
          principal: {
            principalId: PRINCIPAL_ID,
            principalType: "human",
            displayName: "Ana",
          },
          transport: "http",
        } as never
        : {} as never,
  });
}

function ask(
  configured: DesktopUpdateFeed | undefined,
  query: string,
  signedIn = true,
) {
  return app(configured, signedIn).fetch(
    new Request(`http://server.test/v1/desktop/update?${query}`),
  );
}

test("a newer build for the caller's target is offered with 200", async () => {
  const response = await ask(
    feed,
    "target=linux&arch=x86_64&current_version=1.3.2",
  );
  assertEquals(response.status, 200);
  assertEquals(await response.json(), release);
});

test("the same version answers 204 with no body", async () => {
  const response = await ask(
    feed,
    "target=linux&arch=x86_64&current_version=1.4.0",
  );
  assertEquals(response.status, 204);
  assertEquals(await response.text(), "");
});

test("a newer app than the feed answers 204, never a downgrade", async () => {
  const response = await ask(
    feed,
    "target=linux&arch=x86_64&current_version=1.5.0",
  );
  assertEquals(response.status, 204);
  await response.body?.cancel();
});

test("a prerelease of the offered version is offered the release", async () => {
  const response = await ask(
    feed,
    "target=linux&arch=x86_64&current_version=1.4.0-beta.2",
  );
  assertEquals(response.status, 200);
  await response.body?.cancel();
});

test("a target or arch without a build answers 204", async () => {
  for (
    const query of [
      "target=darwin&arch=aarch64&current_version=1.0.0",
      "target=linux&arch=aarch64&current_version=1.0.0",
    ]
  ) {
    const response = await ask(feed, query);
    assertEquals(response.status, 204, query);
    await response.body?.cancel();
  }
});

test("an unknown platform or malformed version is refused", async () => {
  for (
    const query of [
      "target=solaris&arch=x86_64&current_version=1.0.0",
      "target=linux&arch=mips&current_version=1.0.0",
      "target=linux&arch=x86_64&current_version=1.0",
      "target=linux&arch=x86_64&current_version=v1.0.0",
      "target=linux&arch=x86_64",
    ]
  ) {
    const response = await ask(feed, query);
    const body = await response.json() as { code?: string };
    assertEquals(response.status, 400, query);
    assertEquals(body.code, "MALFORMED_REQUEST", query);
  }
});

test("a server without a feed answers 404", async () => {
  const response = await ask(
    undefined,
    "target=linux&arch=x86_64&current_version=1.0.0",
  );
  assertEquals(response.status, 404);
  assertEquals(
    (await response.json() as { code?: string }).code,
    "RESOURCE_NOT_FOUND",
  );
});

test("an anonymous caller is offered the same build", async () => {
  const response = await ask(
    feed,
    "target=linux&arch=x86_64&current_version=1.3.2",
    false,
  );
  assertEquals(response.status, 200);
  assertEquals(await response.json(), release);
});

test("semver precedence follows the specification", () => {
  const ordered = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
    "1.10.0",
    "2.0.0",
  ];
  for (let index = 1; index < ordered.length; index += 1) {
    assertEquals(compareSemver(ordered[index - 1], ordered[index]), -1);
    assertEquals(compareSemver(ordered[index], ordered[index - 1]), 1);
  }
  assertEquals(compareSemver("1.0.0+build.1", "1.0.0+build.2"), 0);
  assertThrows(() => compareSemver("1.0", "1.0.0"), Error, "SEMVER_INVALID");
});

test("the feed file is validated when it is read", () => {
  const read = (text: string) => () => text;
  assertEquals(readDesktopUpdateFeed(undefined), undefined);
  assertEquals(readDesktopUpdateFeed("  "), undefined);
  assertEquals(
    readDesktopUpdateFeed("/feed.json", read(JSON.stringify(feed))),
    feed,
  );
  for (
    const bad of [
      "{not json",
      JSON.stringify({
        "linux-x86_64": { ...release, url: "http://insecure.test/b.deb" },
      }),
      JSON.stringify({ "linux-mips": release }),
      JSON.stringify({ "linux-x86_64": { ...release, version: "1.4" } }),
      JSON.stringify({ "linux-x86_64": { ...release, extra: true } }),
    ]
  ) {
    assertThrows(
      () => readDesktopUpdateFeed("/feed.json", read(bad)),
      Error,
      "DESKTOP_UPDATE_FEED_INVALID",
    );
  }
});

test("RuntimeConfig carries the feed and refuses a bad one at start-up", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tmp-"));
  try {
    const good = `${directory}/good.json`;
    const bad = `${directory}/bad.json`;
    await writeFile(good, JSON.stringify(feed));
    await writeFile(
      bad,
      JSON.stringify({ "linux-x86_64": { ...release, url: "http://x.test" } }),
    );
    const base = {
      BETTER_AUTH_SECRET: "x".repeat(32),
      DATABASE_URL: "postgres://bakery@localhost/bakery",
    };
    const configured = readRuntimeConfig({
      ...base,
      BAKERY_DESKTOP_UPDATE_FEED_FILE: good,
    }, "server");
    assertEquals(configured.desktopUpdateFeed, feed);
    assertEquals(
      configured.invalidConfig.includes("BAKERY_DESKTOP_UPDATE_FEED_FILE"),
      false,
    );
    const refused = readRuntimeConfig({
      ...base,
      BAKERY_DESKTOP_UPDATE_FEED_FILE: bad,
    }, "server");
    assertEquals(refused.desktopUpdateFeed, undefined);
    assertEquals(
      refused.invalidConfig.includes("BAKERY_DESKTOP_UPDATE_FEED_FILE"),
      true,
    );
    assertEquals(
      readRuntimeConfig(base, "server").desktopUpdateFeed,
      undefined,
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("the running app serves the feed to anyone, and only the feed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tmp-"));
  try {
    const feedFile = `${directory}/feed.json`;
    await writeFile(feedFile, JSON.stringify(feed));
    const secret = "d".repeat(32);
    const token = "desktop-update-session";
    const expiresAt = new Date(Date.now() + 60_000);
    let databaseReads = 0;
    const noDatabase = () => {
      databaseReads += 1;
      return Promise.reject(new Error("no database in this test"));
    };
    const runningApp = (env: Record<string, string>) =>
      createApp({
        config: readRuntimeConfig({
          BAKERY_APP_DATABASE_URL: "postgres://app@127.0.0.1:5432/bakery",
          BETTER_AUTH_SECRET: secret,
          ...env,
        }, "server"),
        database: {} as never,
        pgDatabase: { query: noDatabase, connect: noDatabase } as never,
        auth: {
          api: {
            getSession: ({ headers }: { headers: Headers }) =>
              Promise.resolve(
                headers.has("cookie")
                  ? {
                    session: { expiresAt },
                    user: {
                      id: "u-77",
                      name: "Ana",
                      email: "ana@example.test",
                    },
                  }
                  : null,
              ),
          },
          handler: () => new Response(null, { status: 404 }),
        } as never,
        authPersistence: {
          findSessionState: () =>
            Promise.resolve({
              id: token,
              expiresAt,
              twoFactorEnabled: false,
              factorVerifiedAt: null,
            }),
          loadEnabledPrincipal: () =>
            Promise.resolve({
              principalId: PRINCIPAL_ID,
              principalType: "human",
              displayName: "Ana",
            }),
        } as never,
        installationSettings: { current: noDatabase } as never,
      });
    const url =
      "http://localhost:8000/v1/desktop/update?target=linux&arch=x86_64&current_version=1.3.2";
    const callers: Record<string, HeadersInit> = {
      "signed out": {},
      "signed in": { cookie: await signSessionCookie(token, secret) },
      "revoked desktop token": { authorization: "Bearer bkd_revoked" },
    };
    const manifestFields = ["notes", "pub_date", "signature", "url", "version"];

    const configured = runningApp({
      BAKERY_DESKTOP_UPDATE_FEED_FILE: feedFile,
    });
    for (const [caller, headers] of Object.entries(callers)) {
      const response = await configured.fetch(new Request(url, { headers }));
      assertEquals(response.status, 200, caller);
      assertEquals(response.headers.get("set-cookie"), null, caller);
      const body = await response.json() as Record<string, unknown>;
      assertEquals(body, release, caller);
      assertEquals(
        Object.keys(body).filter((key) => !manifestFields.includes(key)),
        [],
        caller,
      );
    }

    const unconfigured = await runningApp({}).fetch(new Request(url));
    assertEquals(unconfigured.status, 404);
    await unconfigured.body?.cancel();
    assertEquals(databaseReads, 0, "the answer comes from the feed alone");
  } finally {
    await rm(directory, { recursive: true });
  }
});
