import { spawnSync } from "node:child_process";
import { test } from "node:test";
import process from "node:process";
import { assertEquals } from "../helpers/assert.ts";

const child = new URL("./gateway-secret-child.ts", import.meta.url).pathname;

test("a child the worker starts after takeGatewayNonce never sees the gateway secret", () => {
  const secret = "g".repeat(43);
  const result = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", child],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "/usr/bin",
        BAKERY_WORKER_GATEWAY_NONCE: secret,
      },
    },
  );
  assertEquals(result.status, 0, result.stderr);
  assertEquals(JSON.parse(result.stdout.trim().split("\n").at(-1)!), {
    taken: secret,
    after: null,
    viaSpawnSync: "gone",
    viaExec: "gone",
    viaSpawn: "gone",
    inherited: "gone",
    explicit: "gone",
  });
});
