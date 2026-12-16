import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  readDraftIsolationLauncher,
  readRuntimeConfig,
} from "../../packages/config/src/env.ts";
import {
  draftIsolationOptionsFor,
  sharedWorkerLimiterFor,
} from "../../apps/server/src/modules/knowledge/draft-isolation.ts";
import { readFile } from "node:fs/promises";

// The server's draft isolation launcher comes from RuntimeConfig, read once
// with the rest of the environment; the app never reads the environment
// itself, so a production app run with a scoped --allow-env starts (#306).
const server = {
  BAKERY_APP_DATABASE_URL: "postgres://app@127.0.0.1:5432/bakery",
  BETTER_AUTH_SECRET: "s".repeat(32),
};

test("the server config carries the draft isolation launcher", () => {
  assertEquals(
    readRuntimeConfig(server, "server").draftIsolationLauncher,
    "systemd",
  );
  assertEquals(
    readRuntimeConfig(
      { ...server, BAKERY_DRAFT_ISOLATION: "process" },
      "server",
    ).draftIsolationLauncher,
    "process",
  );
});

test("an unknown launcher fails start-up instead of falling back", () => {
  assertThrows(
    () =>
      readRuntimeConfig(
        { ...server, BAKERY_DRAFT_ISOLATION: "docker" },
        "server",
      ),
    Error,
    "DRAFT_ISOLATION_CONFIG_INVALID",
  );
});

test("a worker config has no draft isolation launcher", () => {
  assertEquals(
    readRuntimeConfig({ BAKERY_DRAFT_ISOLATION: "process" }, "worker")
      .draftIsolationLauncher,
    undefined,
  );
});

test("the app's isolation takes its launcher from the config, systemd when unset", () => {
  assertEquals(
    draftIsolationOptionsFor(
      readRuntimeConfig(
        { ...server, BAKERY_DRAFT_ISOLATION: "process" },
        "server",
      ),
    ),
    { launcher: "process" },
  );
  assertEquals(
    draftIsolationOptionsFor(readRuntimeConfig(server, "server")),
    { launcher: "systemd" },
  );
  // A config without the field (a test or tool config) never falls back to
  // the weaker process launcher.
  assertEquals(draftIsolationOptionsFor({}), { launcher: "systemd" });
});

test("createApp builds its one isolation from the config, through draftIsolationOptionsFor", async () => {
  // The behaviour of the process launcher can't be observed portably here
  // (its fixed path exists only in the container), so this rail pins the
  // hand-off itself: one isolation, built from the app's config. Ignoring
  // the config, or reading the environment again, breaks this line.
  const source = await readFile(
    new URL("../../apps/server/src/app.ts", import.meta.url),
    "utf8",
  );
  const calls = (source.match(/createDraftIsolation\([^;]*\);/g) ?? []).map(
    (call) => call.replace(/\s+/g, "").replace(/,\)/g, ")"),
  );
  assertEquals(calls, [
    "createDraftIsolation(draftIsolationOptionsFor(options.config));",
  ]);
  assertEquals(/Deno\.env|process\.env/.test(source), false);
});

test("one configured worker pool size is one limiter, and another size is another (#322)", () => {
  // The limiter holds the live slot count, so a fresh instance per call would
  // be a second pool in the same process.
  const two = sharedWorkerLimiterFor(2);
  assertEquals(sharedWorkerLimiterFor(2), two);
  const three = sharedWorkerLimiterFor(3);
  assert(three !== two, "a different size must be a different bound");

  // And the isolation options carry that shared instance, not a new one.
  const first = draftIsolationOptionsFor({
    draftIsolationLauncher: "process",
    draftWorkerPoolSize: 2,
  });
  const second = draftIsolationOptionsFor({
    draftIsolationLauncher: "process",
    draftWorkerPoolSize: 2,
  });
  assertEquals(first.workerLimiter, two);
  assertEquals(second.workerLimiter, two);
  // No configured size keeps the module's own shared pool.
  const unconfigured = draftIsolationOptionsFor({
    draftIsolationLauncher: "process",
  });
  assertEquals(unconfigured.workerLimiter, undefined);
});

test("the launcher reader has no whole-environment default (#315)", () => {
  assertEquals(readDraftIsolationLauncher.length, 1);
});

test("the draft routes take their isolation from the caller, with no systemd fallback (#315)", async () => {
  const source = await readFile(
    new URL(
      "../../apps/server/src/modules/knowledge/draft-resource-routes.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assertEquals(/\bisolation\?\s*:/.test(source), false);
  assertEquals(source.includes("createDraftIsolation("), false);
});
