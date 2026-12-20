import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  DEFAULT_TRACE_RETENTION_DAYS,
  readRuntimeConfig,
  readTraceRetentionDays,
} from "../../packages/config/src/env.ts";

test("the trace retention setting defaults when unset or blank", () => {
  assertEquals(readTraceRetentionDays({}), DEFAULT_TRACE_RETENTION_DAYS);
  assertEquals(
    readTraceRetentionDays({ BAKERY_TRACE_RETENTION_DAYS: "  " }),
    DEFAULT_TRACE_RETENTION_DAYS,
  );
});

test("the trace retention setting reads a whole number of days", () => {
  assertEquals(
    readTraceRetentionDays({ BAKERY_TRACE_RETENTION_DAYS: "14" }),
    14,
  );
});

test("the trace retention setting refuses bad values", () => {
  for (const value of ["0", "-3", "1.5", "week", "99999"]) {
    assertThrows(() =>
      readTraceRetentionDays({ BAKERY_TRACE_RETENTION_DAYS: value })
    );
  }
});

test("runtime config reports a bad retention value as invalid and defaults otherwise", () => {
  const bad = readRuntimeConfig({
    BAKERY_ENV: "test",
    BAKERY_TRACE_RETENTION_DAYS: "nope",
  });
  assertEquals(bad.invalidConfig.includes("BAKERY_TRACE_RETENTION_DAYS"), true);
  const good = readRuntimeConfig({ BAKERY_ENV: "test" });
  assertEquals(good.traceRetentionDays, DEFAULT_TRACE_RETENTION_DAYS);
});
