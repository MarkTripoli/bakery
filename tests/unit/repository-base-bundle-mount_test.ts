import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { readRuntimeConfig } from "../../packages/config/src/env.ts";
import { createApp } from "../../apps/server/src/app.ts";

test("the running app's base-bundle route has the connected repository source, so it reaches the worker check", async () => {
  let databaseReads = 0;
  const noDatabase = () => {
    databaseReads += 1;
    return Promise.reject(new Error("no database in this test"));
  };
  const app = createApp({
    config: readRuntimeConfig({
      BAKERY_APP_DATABASE_URL: "postgres://app@127.0.0.1:5432/bakery",
      BETTER_AUTH_SECRET: "e".repeat(32),
    }, "server"),
    database: {} as never,
    pgDatabase: { query: noDatabase, connect: noDatabase } as never,
    auth: {
      api: { getSession: () => Promise.resolve(null) },
      handler: () => new Response(null, { status: 404 }),
    } as never,
    authPersistence: {} as never,
    installationSettings: { current: noDatabase } as never,
  });
  const response = await app.fetch(
    new Request(
      "http://localhost:8000/v1/job-attempts/3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f/repository-base-bundle",
      {
        headers: {
          authorization: "Bearer worker-token",
          "X-Worker-Lease-Token": "lease",
          "X-Worker-Fence": "7",
          "X-Worker-Session-Id": "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
          "X-Worker-Session-Generation": "3",
        },
      },
    ),
  );
  const body = await response.text();
  assertEquals(body.includes("source_unreadable"), false, body);
  assertEquals(
    databaseReads > 0,
    true,
    "the route went on to the worker check",
  );
});
