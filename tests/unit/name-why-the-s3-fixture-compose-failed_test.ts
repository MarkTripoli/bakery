import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { composeFailureMessage } from "../helpers/skill-s3-fixture.ts";

test("a failed compose names its exit code and what it printed", () => {
  assertEquals(
    composeFailureMessage(1, "network test-access: pool overlaps\n"),
    "S3_FIXTURE_COMPOSE_FAILED_1: network test-access: pool overlaps",
  );
});

test("a failed compose that printed nothing keeps the bare code", () => {
  assertEquals(
    composeFailureMessage(125, "  \n"),
    "S3_FIXTURE_COMPOSE_FAILED_125",
  );
});

test("a long compose error keeps its last two thousand characters", () => {
  const message = composeFailureMessage(1, `${"a".repeat(3000)}end`);
  assertEquals(message.length, "S3_FIXTURE_COMPOSE_FAILED_1: ".length + 2000);
  assertEquals(message.endsWith("end"), true);
});
