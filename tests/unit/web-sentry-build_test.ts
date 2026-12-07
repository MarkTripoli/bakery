import { assertEquals } from "@std/assert";
import { spawnSync } from "node:child_process";

Deno.test("web build separates browser reporting from declared source-map upload", () => {
  const result = spawnSync("node", [
    "--test",
    "tests/unit/web-sentry-build.node.mjs",
  ], { encoding: "utf8" });
  assertEquals(
    result.status,
    0,
    result.stdout +
      result.stderr,
  );
});
