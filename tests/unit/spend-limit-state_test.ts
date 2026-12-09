import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { spendLimitState } from "../../apps/web/src/pages/spend-limit-state.ts";

test("a spend setting that has not loaded yet is pending and shows no dollar field", () => {
  assertEquals(
    spendLimitState({ data: undefined, isError: false }),
    { limited: false, pending: true },
  );
});

test("a spend setting that failed to load shows the dollar field and is not pending", () => {
  assertEquals(
    spendLimitState({ data: undefined, isError: true }),
    { limited: true, pending: false },
  );
});

test("a loaded spend setting follows enforceLimits", () => {
  assertEquals(
    spendLimitState({ data: { enforceLimits: true }, isError: false }),
    { limited: true, pending: false },
  );
  assertEquals(
    spendLimitState({ data: { enforceLimits: false }, isError: false }),
    { limited: false, pending: false },
  );
});

test("a stale setting stays in force while a refetch fails", () => {
  assertEquals(
    spendLimitState({ data: { enforceLimits: false }, isError: true }),
    { limited: false, pending: false },
  );
});
