import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  deliveryRange,
  formatDay,
  parseDay,
} from "../../apps/web/src/screens/delivery/delivery-window.ts";

test("a date that exists is read as the start of that day", () => {
  const parsed = parseDay("2026-02-28");
  assertEquals(parsed === null ? null : formatDay(parsed), "2026-02-28");
  const leap = parseDay("2028-02-29");
  assertEquals(leap === null ? null : formatDay(leap), "2028-02-29");
});

test("a date that does not exist is refused, not rolled into the next month", () => {
  assertEquals(parseDay("2026-02-31"), null);
  assertEquals(parseDay("2026-02-29"), null);
  assertEquals(parseDay("2026-13-01"), null);
  assertEquals(parseDay("2026-04-31"), null);
  assertEquals(parseDay("not a date"), null);
  assertEquals(parseDay(undefined), null);
});

const NOW = new Date("2026-11-29T12:00:00");
const problemOf = (from?: string, to?: string) =>
  deliveryRange("custom", NOW, { from, to }).problem;

test("a custom period names each date that is missing or unreadable", () => {
  assertEquals(problemOf("", "2026-11-10"), "missingFrom");
  assertEquals(problemOf("notadate", "2026-11-10"), "missingFrom");
  assertEquals(problemOf("2026-11-10", undefined), "missingTo");
  assertEquals(problemOf("2026-11-10", "2026-02-31"), "missingTo");
  assertEquals(problemOf(), "missingBoth");
  assertEquals(deliveryRange("custom", NOW).window, null);
});

test("a custom period compares the picked days, so one day is fine", () => {
  assertEquals(problemOf("2026-11-29", "2026-11-28"), "reversed");
  assertEquals(problemOf("2026-11-20", "2026-11-10"), "reversed");
  assertEquals(problemOf("2026-11-29", "2026-11-29"), null);
  assertEquals(problemOf("2025-01-01", "2026-11-29"), "tooLong");
});

test("a preset period never has a problem", () => {
  for (const period of ["last7", "last30", "thisMonth"] as const) {
    assertEquals(deliveryRange(period, NOW).problem, null);
  }
});
