import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { relativeTime } from "../../apps/web/src/pages/files/relative-time.ts";

const now = Date.parse("2026-01-10T12:00:00.000Z");

test("a recent time reads as a short relative phrase", () => {
  assertEquals(
    relativeTime("2026-01-10T10:00:00.000Z", "en-US", now, "UTC"),
    "2 hr. ago",
  );
  assertEquals(
    relativeTime("2026-01-10T11:59:50.000Z", "en-US", now, "UTC"),
    "this minute",
  );
});

test("a time more than a week old reads as its date", () => {
  assertEquals(
    relativeTime("2026-01-01T10:00:00.000Z", "en-US", now, "UTC"),
    "Jan 1, 2026",
  );
});
