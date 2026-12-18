import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  composeFailureMessage,
  lostPortRace,
} from "../helpers/skill-s3-fixture.ts";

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

test("a published port another stack took first is a race to retry", () => {
  const error = new Error(composeFailureMessage(
    1,
    "listen tcp4 127.0.0.1:37122: bind: address already in use",
  ));
  assertEquals(lostPortRace(error), true);
});

test("any other compose failure is not retried", () => {
  assertEquals(
    lostPortRace(new Error(composeFailureMessage(1, "pool overlaps"))),
    false,
  );
  assertEquals(lostPortRace(new Error("address already in use")), false);
  assertEquals(lostPortRace("address already in use"), false);
});
