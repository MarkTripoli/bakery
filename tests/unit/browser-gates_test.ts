import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { spawnSync } from "node:child_process";

test("browser selection, core reporter and workflow coverage contract", () => {
  const result = spawnSync("node", [
    "--test",
    "tests/unit/browser-gates.node.mjs",
    "tests/unit/browser-workflow.node.mjs",
    "tests/unit/browser-ordering.node.mjs",
  ], { encoding: "utf8" });
  assertEquals(
    result.status,
    0,
    result.stdout +
      result.stderr,
  );
});
