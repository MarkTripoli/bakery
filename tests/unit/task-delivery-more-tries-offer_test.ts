import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type NowCard,
  offersMoreTries,
} from "../../apps/web/src/pages/task-delivery/model.ts";

const limit: NowCard = {
  kind: "limit",
  tried: 3,
  allowed: 3,
  max: 8,
  room: 5,
  blocking: 1,
  merged: false,
};

test("a limit card that lets this person give more tries offers them", () => {
  assertEquals(offersMoreTries(limit, true, "idle"), true);
  assertEquals(offersMoreTries(limit, true, "working"), true);
  assertEquals(offersMoreTries(limit, true, "error"), true);
});

test("no offer when the person may not give tries or no room is left", () => {
  assertEquals(offersMoreTries(limit, false, "idle"), false);
  assertEquals(offersMoreTries({ ...limit, room: 0 }, true, "idle"), false);
});

test("a declined or expired offer stops hiding the new run", () => {
  assertEquals(offersMoreTries(limit, true, "forbidden"), false);
  assertEquals(offersMoreTries(limit, true, "notStopped"), false);
});

test("cards other than a tries stop offer nothing", () => {
  assertEquals(offersMoreTries({ kind: "paused" }, true, "idle"), false);
  assertEquals(offersMoreTries({ kind: "checking" }, true, "idle"), false);
});
