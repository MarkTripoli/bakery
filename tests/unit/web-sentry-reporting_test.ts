import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { spawnSync } from "node:child_process";

test("browser data-layer failures reach Sentry named, private and deduplicated", () => {
  const result = spawnSync("node", [
    "--test",
    "tests/unit/web-sentry-reporting.node.mjs",
  ], { encoding: "utf8" });
  assertEquals(
    result.status,
    0,
    result.stdout +
      result.stderr,
  );
});
