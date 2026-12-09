import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  nextOrder,
  orderChoice,
  orderFromChoice,
  orderInAddress,
  orderOf,
  relativeTime,
} from "../../apps/web/src/pages/files/folder-order.ts";

test("an address without a sort lists by name, A to Z", () => {
  assertEquals(orderOf({}), { sort: "name", direction: "asc" });
});

test("an address with an unknown sort or direction falls back to the default", () => {
  assertEquals(orderOf({ sort: "colour", dir: "sideways" }), {
    sort: "name",
    direction: "asc",
  });
});

test("a header click flips the direction of the sorted column", () => {
  assertEquals(nextOrder({ sort: "size", direction: "desc" }, "size"), {
    sort: "size",
    direction: "asc",
  });
});

test("a new column starts with its useful end: name A to Z, size and date newest or largest first", () => {
  const start = { sort: "name", direction: "asc" } as const;
  assertEquals(nextOrder(start, "size"), { sort: "size", direction: "desc" });
  assertEquals(nextOrder(start, "modified"), {
    sort: "modified",
    direction: "desc",
  });
  assertEquals(nextOrder({ sort: "size", direction: "desc" }, "name"), start);
});

test("the default order leaves the address bare", () => {
  assertEquals(orderInAddress({ sort: "name", direction: "asc" }), {});
  assertEquals(orderInAddress({ sort: "size", direction: "asc" }), {
    sort: "size",
    dir: "asc",
  });
});

test("a menu choice round trips to its order", () => {
  const order = { sort: "modified", direction: "asc" } as const;
  assertEquals(orderFromChoice(orderChoice(order)), order);
});

test("a time reads as a short relative phrase", () => {
  const now = Date.parse("2026-01-10T12:00:00.000Z");
  assertEquals(
    relativeTime("2026-01-10T10:00:00.000Z", "en-US", now),
    "2 hr. ago",
  );
  assertEquals(
    relativeTime("2026-01-10T11:59:50.000Z", "en-US", now),
    "this minute",
  );
});
